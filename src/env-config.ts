import { accessSync, constants, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** Reads a positive whole number, or fails naming the variable. */
const positiveInteger = (name: string, fallback: number, max: number): number => {
  const value = Bun.env[name] || String(fallback);
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max}, got "${value}"`);
  }
  return number;
};

/**
 * Whether a regular file is there, through links, and may be run; a broken
 * link, a folder or a file without the execute bit is not.
 */
const runnable = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Typed access to environment variables. */
class EnvConfig {
  /** Address the server binds to. */
  get SERVER_HOST(): string {
    return Bun.env["SERVER_HOST"] || "127.0.0.1";
  }

  /** Port the server listens on. */
  get SERVER_PORT(): number {
    return positiveInteger("SERVER_PORT", 3000, 65535);
  }

  /**
   * Secret that encrypts stored cookies, at least 32 characters; `undefined`
   * when unset, so the server keeps one in `secret.key` beside the database.
   */
  get HOARD_SECRET(): string | undefined {
    const secret = Bun.env["HOARD_SECRET"];
    if (secret === undefined || secret === "") return undefined;
    if (secret.length < 32) {
      throw new Error("HOARD_SECRET must be at least 32 characters, or unset");
    }
    return secret;
  }

  /** Folder downloads are saved in. */
  get DOWNLOAD_DIR(): string {
    return resolve(Bun.env["DOWNLOAD_DIR"] || "data/downloads");
  }

  /** SQLite database file. */
  get DATABASE_PATH(): string {
    return resolve(Bun.env["DATABASE_PATH"] || "data/hoard.db");
  }

  /** Where the Docker image keeps Hoard's own copies of its programs. */
  get TOOLS_IMAGE_DIR(): string {
    return resolve(Bun.env["TOOLS_IMAGE_DIR"] || "/opt/hoard/tools");
  }

  /**
   * The aria2c program, and who chose it: `ARIA2C_PATH` when set; else the
   * image's copy by its fixed path; else `aria2c` on the `PATH`, which is not
   * called the image's, as anything could be first on the `PATH`.
   */
  get ARIA2C(): { readonly path: string; readonly source: "env" | "image" | "path" } {
    const chosen = Bun.env["ARIA2C_PATH"];
    if (chosen) return { path: chosen, source: "env" };
    const image = join(this.TOOLS_IMAGE_DIR, "aria2", "aria2c");
    return runnable(image) ? { path: image, source: "image" } : { path: "aria2c", source: "path" };
  }

  /** The aria2c program to run; see {@link ARIA2C}. */
  get ARIA2C_PATH(): string {
    return this.ARIA2C.path;
  }

  /** Hosts downloads may use although they resolve to private addresses. */
  get ALLOWED_HOSTS(): ReadonlyArray<string> {
    return (Bun.env["ALLOWED_HOSTS"] ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
  }

  /** Downloads running at the same time. */
  get MAX_CONCURRENT(): number {
    return positiveInteger("MAX_CONCURRENT", 3, 16);
  }
}

/** Shared configuration instance. */
export const envConfig = new EnvConfig();
