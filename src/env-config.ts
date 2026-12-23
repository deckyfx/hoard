import { resolve } from "node:path";

/** Reads a positive whole number, or fails naming the variable. */
const positiveInteger = (name: string, fallback: number, max: number): number => {
  const value = Bun.env[name] || String(fallback);
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max}, got "${value}"`);
  }
  return number;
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

  /** The aria2c program. */
  get ARIA2C_PATH(): string {
    return Bun.env["ARIA2C_PATH"] || "aria2c";
  }

  /**
   * Whether `ARIA2C_PATH` is set. Unset, aria2c is Hoard's own: the image's,
   * found on the `PATH`; the Tools page says which.
   */
  get ARIA2C_PATH_SET(): boolean {
    return Boolean(Bun.env["ARIA2C_PATH"]);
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
