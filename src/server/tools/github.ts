/**
 * Asks GitHub's releases API which release is newest, and downloads a
 * release's files, over HTTPS from github.com and its download hosts only.
 */
import { Option, Schema } from "effect";

import type { Arch, Updater } from "./specs.ts";

/** The most a checksum file may hold. */
export const MAX_CHECKSUM_BYTES = 1024 * 1024;

/** The most a release's download may hold. */
export const MAX_ASSET_BYTES = 250 * 1024 * 1024;

/** The most an API answer may hold: a page of releases with their assets is far less. */
const MAX_API_BYTES = 8 * 1024 * 1024;

/** How many redirects a request may follow. */
const MAX_REDIRECTS = 5;

/** How many recent releases are looked through for the newest matching tag. */
const RECENT_RELEASES = 30;

/**
 * A problem with a check or an update, in plain words for the Tools page.
 * Its message never quotes a header or a body.
 */
export class UpdateProblem extends Error {
  override readonly name = "UpdateProblem";

  /** @param status - GitHub's answer, when it was one that refused. */
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

/** Where requests go, and which hosts a download may come from. */
export interface GitHubOptions {
  /** The API's origin, such as `https://api.github.com`. */
  readonly api: string;
  /** Whether a release's file may be fetched from `url`: HTTPS on github.com. */
  readonly isDownload: (url: URL) => boolean;
  /** Whether a download may be redirected to `url`: HTTPS on a `*.githubusercontent.com` host. */
  readonly isRedirect: (url: URL) => boolean;
  /** How long an API call or a checksum file may take. */
  readonly apiTimeoutMs: number;
  /** How long a download may take. */
  readonly downloadTimeoutMs: number;
}

/** Whether `url` is HTTPS on its default port. */
const plainHttps = (url: URL): boolean => url.protocol === "https:" && url.port === "";

/** GitHub itself. Tests point the same code at a loopback server instead. */
export const GITHUB: GitHubOptions = {
  api: "https://api.github.com",
  isDownload: (url) => plainHttps(url) && url.hostname === "github.com",
  isRedirect: (url) => plainHttps(url) && url.hostname.endsWith(".githubusercontent.com"),
  apiTimeoutMs: 30_000,
  downloadTimeoutMs: 30 * 60_000,
};

/** One file of a release, as the releases API lists it. */
const Asset = Schema.Struct({
  name: Schema.String,
  size: Schema.Finite,
  browser_download_url: Schema.String,
  /** `sha256:<hex>`, for assets uploaded since GitHub started computing it. */
  digest: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** A release, as the releases API answers. Other fields are ignored. */
const Release = Schema.Struct({
  tag_name: Schema.String,
  published_at: Schema.NullOr(Schema.String),
  draft: Schema.optionalKey(Schema.Boolean),
  assets: Schema.Array(Asset),
});

type Release = typeof Release.Type;
type Asset = typeof Asset.Type;

const decodeRelease = Schema.decodeUnknownOption(Release);
const decodeReleases = Schema.decodeUnknownOption(Schema.Array(Release));

/** A file of a release to fetch. */
export interface ReleaseFile {
  readonly name: string;
  readonly url: string;
}

/** How the found release's download is checked. */
export type ExpectedSum =
  | { readonly kind: "digest"; readonly sha256: string }
  | { readonly kind: "file"; readonly file: ReleaseFile };

/** The newest release of a program, as found on GitHub. */
export interface FoundRelease {
  readonly tag: string;
  readonly publishedAt: string;
  /** The version the Tools page names; see {@link Updater.versionOf}. */
  readonly version: string;
  readonly asset: ReleaseFile & { readonly size: number };
  readonly checksum: ExpectedSum;
}

/** The reader of a response body, or a problem when there is none. */
const bodyOf = (response: Response): ReadableStreamDefaultReader<Uint8Array> => {
  if (response.body === null) throw new UpdateProblem("GitHub answered with nothing.");
  return response.body.getReader();
};

/** Reads a body into memory, refusing one larger than `max` bytes. */
const readCapped = async (response: Response, max: number, what: string): Promise<Uint8Array> => {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (declared > max) throw new UpdateProblem(`${what} is larger than Hoard accepts.`);
  const reader = bodyOf(response);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new UpdateProblem(`${what} is larger than Hoard accepts.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
};

/** Words for a failed fetch, from its error: a timeout, or what the network said. */
const unreachable = (error: unknown): UpdateProblem => {
  if (error instanceof UpdateProblem) return error;
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new UpdateProblem("GitHub did not answer in time.");
  }
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string"
      ? ` (${error.code})`
      : "";
  return new UpdateProblem(`Could not reach GitHub${code}.`);
};

/** The redirect's target, resolved against the request's address; `null` when it is not one. */
const redirectOf = (response: Response, from: URL): URL | null => {
  if (![301, 302, 303, 307, 308].includes(response.status)) return null;
  const location = response.headers.get("location");
  if (location === null) throw new UpdateProblem("GitHub redirected without saying where.");
  const next = URL.parse(location, from);
  if (next === null) throw new UpdateProblem("GitHub redirected to an address that is not valid.");
  return next;
};

/** Why GitHub refused, in plain words, from its status and rate-limit headers. */
const refusal = (response: Response): UpdateProblem => {
  if (
    (response.status === 403 || response.status === 429) &&
    response.headers.get("x-ratelimit-remaining") === "0"
  ) {
    const reset = Number(response.headers.get("x-ratelimit-reset") ?? Number.NaN);
    const at = Number.isFinite(reset) ? ` after ${new Date(reset * 1000).toISOString()}` : " later";
    return new UpdateProblem(
      `GitHub's limit of 60 checks an hour for this address was reached. Try again${at}.`,
    );
  }
  return new UpdateProblem(`GitHub answered ${response.status}.`, response.status);
};

/** The GitHub client that checks for and downloads updates. */
export class GitHub {
  constructor(private readonly options: GitHubOptions = GITHUB) {}

  /**
   * One API call. A redirect is followed only on the API's own origin, as for a
   * renamed repository. The answer must be JSON of at most 8 MiB.
   */
  private async api(path: string): Promise<unknown> {
    const origin = new URL(this.options.api);
    let url = new URL(path, origin);
    const signal = AbortSignal.timeout(this.options.apiTimeoutMs);
    try {
      for (let hops = 0; ; hops += 1) {
        const response = await fetch(url, {
          redirect: "manual",
          signal,
          headers: {
            accept: "application/vnd.github+json",
            "user-agent": "Hoard",
            "x-github-api-version": "2022-11-28",
          },
        });
        const next = redirectOf(response, url);
        if (next !== null) {
          await response.body?.cancel();
          if (next.origin !== origin.origin || hops >= MAX_REDIRECTS) {
            throw new UpdateProblem("GitHub's API redirected somewhere Hoard does not go.");
          }
          url = next;
          continue;
        }
        if (response.status !== 200) {
          await response.body?.cancel();
          throw refusal(response);
        }
        const bytes = await readCapped(response, MAX_API_BYTES, "GitHub's answer");
        try {
          return JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          throw new UpdateProblem("GitHub's answer was not JSON.");
        }
      }
    } catch (error) {
      throw unreachable(error);
    }
  }

  /**
   * A release file's response, after redirects: the file must be on a
   * download host ({@link GitHubOptions.isDownload}), and each redirect must
   * lead to a redirect host ({@link GitHubOptions.isRedirect}).
   */
  private async open(file: ReleaseFile, timeoutMs: number): Promise<Response> {
    let url = new URL(file.url);
    if (!this.options.isDownload(url)) {
      throw new UpdateProblem(`${file.name} is not offered from github.com over HTTPS.`);
    }
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      for (let hops = 0; ; hops += 1) {
        const response = await fetch(url, {
          redirect: "manual",
          signal,
          headers: { "user-agent": "Hoard" },
        });
        const next = redirectOf(response, url);
        if (next === null) {
          if (response.status === 200) return response;
          await response.body?.cancel();
          throw refusal(response);
        }
        await response.body?.cancel();
        if (!this.options.isRedirect(next) || hops >= MAX_REDIRECTS) {
          throw new UpdateProblem(
            `The download of ${file.name} was redirected to ${next.host}, which is not GitHub's.`,
          );
        }
        url = next;
      }
    } catch (error) {
      throw unreachable(error);
    }
  }

  /** A release's small text file, such as its checksum file, of at most 1 MiB. */
  async text(file: ReleaseFile): Promise<string> {
    const response = await this.open(file, this.options.apiTimeoutMs);
    try {
      const bytes = await readCapped(response, MAX_CHECKSUM_BYTES, file.name);
      return new TextDecoder().decode(bytes);
    } catch (error) {
      throw unreachable(error);
    }
  }

  /**
   * Streams a release's file into `path`, hashing it as it comes, and returns
   * its SHA-256 in hex. Refuses more than `max` bytes, by `Content-Length` or
   * as they arrive. A partial file stays for the caller to delete.
   */
  async download(file: ReleaseFile, path: string, max: number = MAX_ASSET_BYTES): Promise<string> {
    const response = await this.open(file, this.options.downloadTimeoutMs);
    const declared = Number(response.headers.get("content-length") ?? Number.NaN);
    if (declared > max) {
      await response.body?.cancel();
      throw new UpdateProblem(`${file.name} is larger than Hoard accepts.`);
    }
    const hasher = new Bun.CryptoHasher("sha256");
    const sink = Bun.file(path).writer();
    let size = 0;
    try {
      const reader = bodyOf(response);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel();
          throw new UpdateProblem(`${file.name} is larger than Hoard accepts.`);
        }
        hasher.update(value);
        await sink.write(value);
      }
    } catch (error) {
      throw unreachable(error);
    } finally {
      await sink.end();
    }
    return hasher.digest("hex");
  }

  /**
   * The newest release of a program: its tag checked by pattern, its one asset
   * for `arch` picked by exact name, at most 250 MiB, and how to check it.
   */
  async newest(updater: Updater, arch: Arch): Promise<FoundRelease> {
    const release =
      updater.pick === "latest"
        ? await this.latest(updater.repo)
        : await this.newestTagged(updater.repo, updater.tag);
    const tag = release.tag_name;
    if (!updater.tag.test(tag)) {
      throw new UpdateProblem(`The newest release of ${updater.repo} has an unexpected tag.`);
    }
    if (release.published_at === null || !Number.isFinite(Date.parse(release.published_at))) {
      throw new UpdateProblem(`The newest release of ${updater.repo} has no publish time.`);
    }
    const pattern = updater.asset(arch);
    const matching = release.assets.filter((asset) => pattern.test(asset.name));
    const [asset] = matching;
    if (asset === undefined || matching.length > 1) {
      throw new UpdateProblem(
        `The newest release of ${updater.repo} has ${matching.length === 0 ? "no" : "more than one"} build for this machine.`,
      );
    }
    if (asset.size > MAX_ASSET_BYTES) {
      throw new UpdateProblem(`${asset.name} is larger than Hoard accepts.`);
    }
    const build = pattern.exec(asset.name)?.[1];
    return {
      tag,
      publishedAt: release.published_at,
      version: updater.versionOf(tag, build),
      asset: { ...fileOf(asset, tag), size: asset.size },
      checksum: expectedSum(updater, release, asset, tag),
    };
  }

  /** The repository's latest release. */
  private async latest(repo: string): Promise<Release> {
    const answer = await this.api(`/repos/${repo}/releases/latest`);
    const release = decodeRelease(answer);
    if (Option.isNone(release)) throw new UpdateProblem("GitHub's answer was not a release.");
    return release.value;
  }

  /** The newest published release among the recent ones whose tag matches `tag`. */
  private async newestTagged(repo: string, tag: RegExp): Promise<Release> {
    const answer = await this.api(`/repos/${repo}/releases?per_page=${RECENT_RELEASES}`);
    const releases = decodeReleases(answer);
    if (Option.isNone(releases)) throw new UpdateProblem("GitHub's answer was not a release list.");
    const candidates = releases.value.filter(
      (release) =>
        release.draft !== true &&
        tag.test(release.tag_name) &&
        release.published_at !== null &&
        Number.isFinite(Date.parse(release.published_at)),
    );
    const newest = candidates.reduce<Release | null>(
      (best, release) =>
        best === null ||
        Date.parse(release.published_at ?? "") > Date.parse(best.published_at ?? "")
          ? release
          : best,
      null,
    );
    if (newest === null) throw new UpdateProblem(`${repo} has no recent release to update to.`);
    return newest;
  }
}

/**
 * An asset as a file to fetch. Its address must be the release's own download
 * address, so a listing cannot send Hoard to another release or repository's files.
 */
const fileOf = (asset: Asset, tag: string): ReleaseFile => {
  const url = URL.parse(asset.browser_download_url);
  const expected = `/releases/download/${tag}/${asset.name}`;
  if (url === null || !decodeURIComponent(url.pathname).endsWith(expected)) {
    throw new UpdateProblem(`GitHub listed ${asset.name} at an unexpected address.`);
  }
  return { name: asset.name, url: url.href };
};

/** How the release's download is checked, from the updater's checksum source. */
const expectedSum = (
  updater: Updater,
  release: Release,
  asset: Asset,
  tag: string,
): ExpectedSum => {
  if (updater.checksum.kind === "digest") {
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1];
    if (sha256 === undefined) throw new UpdateProblem(`GitHub gave no SHA-256 for ${asset.name}.`);
    return { kind: "digest", sha256 };
  }
  const name = updater.checksum.name(asset.name);
  const file = release.assets.find((candidate) => candidate.name === name);
  if (file === undefined) throw new UpdateProblem(`The release has no ${name}.`);
  if (file.size > MAX_CHECKSUM_BYTES)
    throw new UpdateProblem(`${name} is larger than Hoard accepts.`);
  return { kind: "file", file: fileOf(file, tag) };
};

/**
 * The SHA-256 a checksum file gives `asset`: the line `<hex>  <name>` (or
 * `<hex> *<name>`) that names it, or the file's only hash when it names
 * nothing. `null` when it has none for it.
 */
export const sumFor = (text: string, asset: string): string | null => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  for (const line of lines) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (match?.[2] === asset) return match[1]?.toLowerCase() ?? null;
  }
  const [only] = lines;
  return lines.length === 1 && only !== undefined && /^[0-9a-fA-F]{64}$/.test(only)
    ? only.toLowerCase()
    : null;
};
