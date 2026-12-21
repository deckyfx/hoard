import nodeCrypto from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The file the key is kept in, inside the data folder. */
export const SETUP_KEY_FILE = "setup-key";

/** What a key is made of: 24 random bytes, URL-safe, so it can ride in a link's fragment. */
const newKey = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");

/** A digest of `text`, so a comparison shows neither its content nor its length in its timing. */
const digest = (text: string): Buffer => nodeCrypto.createHash("sha256").update(text).digest();

/**
 * The setup key: until the first admin exists, the one thing between the
 * network and that account.
 *
 * Whoever reaches a server with no admin could otherwise make themselves its
 * admin. So every start issues a fresh key, prints it where only the person who
 * started the server looks (its log), and writes it to `<folder>/setup-key`,
 * readable by the owner alone, for when the log has rotated. `POST /api/setup`
 * must carry it. A previous run's key never works: the key lives in this
 * process, and its file is replaced at every start while setup is pending.
 */
export class SetupKey {
  private key: string | null = null;

  /**
   * @param folder - The data folder, the one holding the database. `null`
   * keeps the key in memory only, for tests.
   */
  constructor(private readonly folder: string | null) {}

  /** Where the key file lives; `null` when the key is kept in memory only. */
  get path(): string | null {
    return this.folder === null ? null : join(this.folder, SETUP_KEY_FILE);
  }

  /**
   * Makes a new key, replacing any earlier one in memory and on disk, and
   * returns it. The file is removed first and then created exclusively with
   * mode 0600, so it never inherits an older file's mode or follows a link.
   */
  issue(): string {
    const key = newKey();
    const path = this.path;
    if (path !== null && this.folder !== null) {
      mkdirSync(this.folder, { recursive: true });
      rmSync(path, { force: true });
      writeFileSync(path, `${key}\n`, { mode: 0o600, flag: "wx" });
      // The umask only narrows the mode above; this makes sure of it either way.
      chmodSync(path, 0o600);
    }
    this.key = key;
    return key;
  }

  /** Whether `given` is the key, compared in constant time. No key issued never matches. */
  matches(given: string): boolean {
    const key = this.key;
    // Both sides are hashed either way, so a missing key costs the same time.
    const same = nodeCrypto.timingSafeEqual(digest(given), digest(key ?? ""));
    return key !== null && same;
  }

  /**
   * Setup is over: forgets the key and removes its file, whoever wrote it. A
   * file that cannot be removed is reported, never thrown: the account it
   * guarded exists by now, and the key is no use, as no later start issues one.
   *
   * @returns Whether the file is gone.
   */
  retire(): boolean {
    this.key = null;
    const path = this.path;
    if (path === null) return true;
    try {
      if (existsSync(path)) rmSync(path, { force: true });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Settles the key at a start: with an admin, forgets any key and removes a
 * leftover file; without one, issues a fresh key.
 *
 * @param adminExists - Whether the database holds an admin.
 * @returns What to print as a warning, or `null` when there is nothing to say.
 * The text holds the key, so it goes to the log once and nowhere else.
 */
export const settleSetupKey = (setup: SetupKey, adminExists: boolean): string | null => {
  if (adminExists) {
    if (!setup.retire()) {
      return `Could not remove ${setup.path ?? SETUP_KEY_FILE}. It holds no working key; delete it yourself.`;
    }
    return null;
  }
  const key = setup.issue();
  return [
    "Hoard has no admin yet. Open /setup on this server's address in a browser and paste this setup key:",
    `  ${key}`,
    `  or open /setup#key=${key}`,
    ...(setup.path === null
      ? []
      : [`The key is also in ${setup.path}, readable by its owner only.`]),
    "Until setup is finished, anyone who can reach this server and has the key can make the admin.",
  ].join("\n");
};
