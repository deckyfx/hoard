/**
 * The plugins on disk, one folder each under the plugins folder:
 * `<id>/package.json`, `<id>/plugin.js` and `<id>/install.json`, which says
 * where it came from. `.previous/<id>` holds the version before it, `.new-…`
 * one that is being installed, and `.swap-<id>` the version in use while it
 * changes places with the one before it or makes room for a new one.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { Option, Schema } from "effect";

import { type InstalledPlugin, PluginId, type PluginPackage, SOURCE } from "../../domain/Plugin.ts";
import { readPackage } from "./release.ts";

/** What `install.json` holds. */
const InstallRecord = Schema.Struct({
  /** `null` for a folder that was copied in by hand. */
  source: Schema.NullOr(Schema.String.check(Schema.isPattern(SOURCE))),
  tag: Schema.NullOr(Schema.String),
  /** Of `plugin.js`, as it was downloaded. */
  sha256: Schema.NullOr(Schema.String),
  installedAt: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
});

/** Decoded form of {@link InstallRecord}. */
export type InstallRecord = typeof InstallRecord.Type;

/** One plugin as its folder has it. */
export interface StoredPlugin {
  readonly found: PluginPackage;
  readonly record: InstallRecord;
}

const PREVIOUS = ".previous";
const NEW = ".new-";
const SWAP = ".swap-";
const RECORD = "install.json";

const isId = Schema.is(PluginId);
const decodeRecord = Schema.decodeUnknownOption(InstallRecord);

/** A folder without a record was copied in by hand, and is used. */
const COPIED: InstallRecord = {
  source: null,
  tag: null,
  sha256: null,
  installedAt: null,
  enabled: true,
};

/** Reads one plugin's folder, or fails with what is wrong with it. */
const read = (folder: string): StoredPlugin => {
  const found = readPackage(readFileSync(join(folder, "package.json"), "utf8"));
  if (!existsSync(join(folder, "plugin.js"))) throw new Error("There is no plugin.js in it.");
  const path = join(folder, RECORD);
  if (!existsSync(path)) return { found, record: COPIED };
  const record = decodeRecord(JSON.parse(readFileSync(path, "utf8")));
  return {
    found,
    record: Option.getOrThrowWith(record, () => new Error("Its install.json cannot be read.")),
  };
};

/** Replaces the record in a plugin's folder. */
const writeRecord = (folder: string, record: InstallRecord): void => {
  const path = join(folder, RECORD);
  writeFileSync(`${path}.new`, JSON.stringify(record, null, 2));
  renameSync(`${path}.new`, path);
};

/** A change refused until an earlier one is finished; its message is for the administrator. */
export class UnfinishedChange extends Error {}

/** The plugins folder. What it says is what is on disk; every change is a rename. */
export class PluginFolder {
  constructor(private readonly root: string) {}

  private at(id: string): string {
    return join(this.root, id);
  }

  private before(id: string): string {
    return join(this.root, PREVIOUS, id);
  }

  /** Where a plugin's program is. */
  script(id: string): string {
    return join(this.at(id), "plugin.js");
  }

  /**
   * Every plugin that can be used, after tidying what a stopped install left.
   * One that cannot be read is left alone and named in the log.
   */
  load(): ReadonlyArray<StoredPlugin> {
    if (!existsSync(this.root)) return [];
    this.tidy();
    let names: ReadonlyArray<string> = [];
    // Hoard starts without its plugins rather than not at all.
    attempt("The plugins folder cannot be read", () => (names = readdirSync(this.root)));
    return names.flatMap((name) => {
      if (name.startsWith(".")) return [];
      try {
        const plugin = read(join(this.root, name));
        if (plugin.found.hoard.id !== name) throw new Error("Its id is not its folder's name.");
        return [plugin];
      } catch (error) {
        console.warn(
          `The plugin in ${join(this.root, name)} is not used: ${error instanceof Error ? error.message : "it cannot be read"}`,
        );
        return [];
      }
    });
  }

  /** Finishes or undoes what a stopped change left, each on its own: one failure stops no other. */
  private tidy(): void {
    let names: ReadonlyArray<string> = [];
    attempt("The plugins folder cannot be read", () => (names = readdirSync(this.root)));
    for (const name of names) {
      if (name.startsWith(NEW)) this.drop(join(this.root, name));
    }
    // Hoard was stopped while two versions changed places.
    for (const name of names) {
      if (!name.startsWith(SWAP)) continue;
      const [id, aside] = [name.slice(SWAP.length), join(this.root, name)];
      attempt(`The interrupted change of ${id} could not be finished`, () => {
        if (!existsSync(this.at(id))) return renameSync(aside, this.at(id));
        this.keep(aside, id);
      });
    }
    // Hoard was stopped between putting the old version aside and the new one in place.
    let kept: ReadonlyArray<string> = [];
    const previous = join(this.root, PREVIOUS);
    if (existsSync(previous)) {
      attempt("The earlier versions cannot be read", () => (kept = readdirSync(previous)));
    }
    for (const id of kept) {
      if (isId(id) && !existsSync(this.at(id))) {
        attempt(`${id} could not be put back`, () => renameSync(this.before(id), this.at(id)));
      }
    }
  }

  /**
   * Makes `folder` the version to go back to. The one there is moved away, not
   * deleted, until the other is in its place, so a failure leaves it as it was.
   */
  private keep(folder: string, id: string): void {
    mkdirSync(join(this.root, PREVIOUS), { recursive: true, mode: 0o700 });
    const old = join(this.root, `${NEW}old-${crypto.randomUUID()}`);
    const had = existsSync(this.before(id));
    if (had) renameSync(this.before(id), old);
    try {
      renameSync(folder, this.before(id));
    } catch (error) {
      if (had) renameSync(old, this.before(id));
      throw error;
    }
    this.drop(old);
  }

  /** Where a version is set aside; one still there is not to be lost to another change. */
  private freeAside(id: string): string {
    const aside = join(this.root, `${SWAP}${id}`);
    if (existsSync(aside)) {
      throw new UnfinishedChange(
        "An earlier change of this plugin was not finished; restart Hoard, and see its log if this stays",
      );
    }
    return aside;
  }

  /** The version before the installed one; `null` when there is none that works. */
  previous(id: string): StoredPlugin | null {
    try {
      return read(this.before(id));
    } catch {
      return null;
    }
  }

  /** An empty folder to install into; {@link place} or {@link drop} ends it. */
  stage(): string {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    return mkdtempSync(join(this.root, NEW));
  }

  /** Never fails: what stays is removed at the next start, and the outcome is the caller's. */
  drop(staged: string): void {
    attempt(`${staged} could not be removed`, () =>
      rmSync(staged, { recursive: true, force: true }),
    );
  }

  /** Puts a staged plugin in place. The version there becomes the previous one. */
  place(staged: string, { found, record }: StoredPlugin): void {
    const { id } = found.hoard;
    writeFileSync(join(staged, RECORD), JSON.stringify(record, null, 2));
    if (!existsSync(this.at(id))) return renameSync(staged, this.at(id));
    // The version before stays until the new one is in place.
    const aside = this.freeAside(id);
    renameSync(this.at(id), aside);
    try {
      renameSync(staged, this.at(id));
    } catch (error) {
      renameSync(aside, this.at(id));
      throw error;
    }
    try {
      this.keep(aside, id);
    } catch (error) {
      // The update fails as a whole, so what runs stays what Hoard says is installed.
      renameSync(this.at(id), staged);
      renameSync(aside, this.at(id));
      throw error;
    }
  }

  /**
   * Swaps the installed version with the previous one, whose record becomes
   * `record`. When it fails, the installed version is still in place.
   */
  swap(id: string, record: InstallRecord): void {
    const [at, before, aside] = [this.at(id), this.before(id), this.freeAside(id)];
    // First, so a stop halfway cannot turn on what was turned off.
    writeRecord(before, record);
    renameSync(at, aside);
    try {
      renameSync(before, at);
    } catch (error) {
      renameSync(aside, at);
      throw error;
    }
    try {
      renameSync(aside, before);
    } catch (error) {
      renameSync(at, before);
      renameSync(aside, at);
      throw error;
    }
  }

  /** Stores a changed record. */
  write(id: string, record: InstallRecord): void {
    writeRecord(this.at(id), record);
  }

  /** Deletes a plugin and the version before it. */
  remove(id: string): void {
    // The others first: alone, one would be put back at the next start.
    rmSync(join(this.root, `${SWAP}${id}`), { recursive: true, force: true });
    rmSync(this.before(id), { recursive: true, force: true });
    rmSync(this.at(id), { recursive: true, force: true });
  }
}

/** Runs one step of tidying, and says so when it fails. */
const attempt = (what: string, step: () => unknown): void => {
  try {
    step();
  } catch (error) {
    console.warn(`${what}: ${error instanceof Error ? error.message : "unknown"}`);
  }
};

/** A plugin as clients see it. */
export const shownPlugin = (
  { found, record }: StoredPlugin,
  previous: StoredPlugin | null,
): InstalledPlugin => ({
  id: found.hoard.id,
  name: found.hoard.name,
  version: found.version,
  description: found.description ?? null,
  match: found.hoard.match,
  source: record.source,
  installedAt: record.installedAt,
  enabled: record.enabled,
  previousVersion: previous?.found.version ?? null,
});
