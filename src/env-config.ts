import { dirname, join, resolve } from "node:path";

import type { ToolId } from "./domain/Tools.ts";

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

  /**
   * The paths the operator set for each program, or `undefined` where unset:
   * `ARIA2C_PATH`, `YTDLP_PATH`, `FFMPEG_PATH` (the ffmpeg program, or the
   * folder that holds ffmpeg and ffprobe, directly or in `bin/`), `QJS_PATH`
   * and `DENO_PATH`. Unset, a program is Hoard's own: an update in
   * {@link TOOLS_DIR}, else the image's under {@link TOOLS_IMAGE_DIR}, else
   * (aria2 only) the one on the `PATH`; the Tools page says which. A set one is
   * never updated from the Tools page.
   */
  get TOOL_PINS(): Readonly<Record<ToolId, string | undefined>> {
    const pin = (name: string) => Bun.env[name] || undefined;
    return {
      aria2: pin("ARIA2C_PATH"),
      ytdlp: pin("YTDLP_PATH"),
      ffmpeg: pin("FFMPEG_PATH"),
      quickjs: pin("QJS_PATH"),
      deno: pin("DENO_PATH"),
    };
  }

  /**
   * Where updates from the Tools page go, and Deno when it is installed: on
   * the data volume, so they outlive the image. `<data dir>/tools` unless set,
   * where the data dir is the folder of {@link DATABASE_PATH}. It must allow
   * running programs (not mounted `noexec`).
   */
  get TOOLS_DIR(): string {
    return resolve(Bun.env["TOOLS_DIR"] || join(dirname(this.DATABASE_PATH), "tools"));
  }

  /**
   * The image's tools folder: one subfolder per program, with a `tool.json` for
   * yt-dlp, ffmpeg and qjs, and a link to Debian's aria2c.
   */
  get TOOLS_IMAGE_DIR(): string {
    return resolve(Bun.env["TOOLS_IMAGE_DIR"] || "/opt/hoard/tools");
  }

  /** Where installed plugins are kept: `<data dir>/plugins` unless set. */
  get PLUGINS_DIR(): string {
    return resolve(Bun.env["PLUGINS_DIR"] || join(dirname(this.DATABASE_PATH), "plugins"));
  }

  /** Hosts downloads may use although they resolve to private addresses. */
  get ALLOWED_HOSTS(): ReadonlyArray<string> {
    return (Bun.env["ALLOWED_HOSTS"] ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
  }
}

/** Shared configuration instance. */
export const envConfig = new EnvConfig();
