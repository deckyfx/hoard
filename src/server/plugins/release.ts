/** Reads plugins and the market from GitHub, over the same checked downloads as the Tools page. */
import { Option, Schema } from "effect";

import {
  MarketFile,
  type MarketPlugin,
  PLUGIN_LIMITS,
  PluginPackage,
  SOURCE,
  TAG,
} from "../../domain/Plugin.ts";
import { GITHUB, GitHub, type GitHubOptions, UpdateProblem } from "../tools/github.ts";

/** Where plugins and the market come from. Tests use a loopback server. */
export interface PluginHosts {
  readonly github: GitHubOptions;
  /** Repositories are under it: `https://github.com`. */
  readonly origin: string;
  /** The market's file. */
  readonly market: string;
}

/** GitHub itself. */
export const PLUGIN_HOSTS: PluginHosts = {
  github: {
    ...GITHUB,
    // `releases/latest/download/…` goes to the release's own address first.
    isRedirect: (url) => GITHUB.isDownload(url) || GITHUB.isRedirect(url),
    apiTimeoutMs: 15_000,
    downloadTimeoutMs: 60_000,
  },
  origin: "https://github.com",
  market: "https://raw.githubusercontent.com/hoard-server/hoard/main/market/plugins.json",
};

/** The repository or release is not a plugin Hoard takes. */
export class NotAPlugin extends Error {
  override readonly name = "NotAPlugin";
}

/** A repository, and the release an address named, if any. */
export interface PluginAddress {
  readonly source: string;
  readonly tag: string | null;
}

/**
 * Reads what a person pasted: a repository's page, one of its releases' pages,
 * or `owner/name`. `null` for anything else. The address is only read, never fetched.
 */
export const readAddress = (text: string): PluginAddress | null => {
  const trimmed = text.trim();
  if (SOURCE.test(trimmed)) return { source: trimmed.replace(/\.git$/, ""), tag: null };
  const url = URL.parse(/^(?:www\.)?github\.com\//i.test(trimmed) ? `https://${trimmed}` : trimmed);
  if (url === null || !/^https?:$/.test(url.protocol)) return null;
  if (!/^(?:www\.)?github\.com$/.test(url.hostname) || url.port !== "") return null;
  const [owner = "", name = "", ...rest] = url.pathname.split("/").filter(Boolean);
  const source = `${owner}/${name.replace(/\.git$/, "")}`;
  if (!SOURCE.test(source)) return null;
  const path = rest.join("/");
  if (path === "" || path === "releases" || path === "releases/latest")
    return { source, tag: null };
  const [, tag = ""] = /^releases\/tag\/([^/]+)$/.exec(path) ?? [];
  return TAG.test(tag) ? { source, tag } : null;
};

const decodePackage = Schema.decodeUnknownOption(PluginPackage);
const decodeMarket = Schema.decodeUnknownOption(MarketFile);

/** A plugin's `package.json`, from its text. */
export const readPackage = (text: string): PluginPackage => {
  if (Buffer.byteLength(text) > PLUGIN_LIMITS.packageBytes) {
    throw new NotAPlugin("The plugin's package.json is larger than Hoard accepts.");
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new NotAPlugin("The plugin's package.json is not valid JSON.");
  }
  if (typeof json === "object" && json !== null && !("hoard" in json)) {
    throw new NotAPlugin("This is not a Hoard plugin: its package.json has no hoard section.");
  }
  return Option.getOrThrowWith(
    decodePackage(json),
    () => new NotAPlugin("The plugin's package.json is not one this version of Hoard understands."),
  );
};

/**
 * Stands for what a person is shown of a release before it is installed: an
 * owner can replace a release's files and keep its tag.
 */
export const digestOf = ({ version, description, hoard }: PluginPackage): string =>
  new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([hoard.id, hoard.name, version, description ?? null, hoard.match]))
    .digest("hex");

/** Fetches releases of plugins. */
export class PluginReleases {
  private readonly github: GitHub;

  constructor(private readonly hosts: PluginHosts = PLUGIN_HOSTS) {
    this.github = new GitHub(hosts.github);
  }

  private file(source: string, release: string, name: string) {
    return { name, url: `${this.hosts.origin}/${source}/releases/${release}/${name}` };
  }

  private async readRelease(source: string, release: string): Promise<PluginPackage> {
    try {
      return readPackage(await this.github.text(this.file(source, release, "package.json")));
    } catch (error) {
      throw error instanceof UpdateProblem && error.status === 404
        ? new NotAPlugin(
            "No plugin found there: the repository has no such release with a package.json.",
          )
        : error;
    }
  }

  /** What a tag's release says it is. The tag must be its version's. */
  async at(source: string, tag: string): Promise<PluginPackage> {
    const found = await this.readRelease(source, `download/${encodeURIComponent(tag)}`);
    if (`v${found.version}` !== tag) {
      throw new NotAPlugin(`Release ${tag} holds version ${found.version}, so it is not used.`);
    }
    return found;
  }

  /** The newest release's tag and what it is. */
  async newest(source: string): Promise<{ readonly tag: string; readonly found: PluginPackage }> {
    const tag = `v${(await this.readRelease(source, "latest/download")).version}`;
    // Read again from its own address, which is what an install takes.
    return { tag, found: await this.at(source, tag) };
  }

  /** Downloads a release's `plugin.js` to `path` and returns its SHA-256. */
  async script(source: string, tag: string, path: string): Promise<string> {
    const file = this.file(source, `download/${encodeURIComponent(tag)}`, "plugin.js");
    return this.github.download(file, path, PLUGIN_LIMITS.scriptBytes);
  }

  /** The curated list as it is now. */
  async market(): Promise<ReadonlyArray<MarketPlugin>> {
    const url = this.hosts.market;
    const github = new GitHub({ ...this.hosts.github, isDownload: ({ href }) => href === url });
    const text = await github.text({ name: "The plugin market", url });
    return Option.getOrThrow(decodeMarket(JSON.parse(text))).plugins;
  }
}
