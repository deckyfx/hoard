import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Cookie } from "../../domain/Job.ts";

/** Characters that would break the line format. */
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * One line of a Netscape cookie file. aria2 reads a leading dot as "this domain
 * and its subdomains" and no dot as "this host only".
 */
const cookieLine = (cookie: Cookie): string | null => {
  const host = cookie.domain.replace(/^\.+/, "");
  const fields = [
    cookie.hostOnly ? host : `.${host}`,
    cookie.hostOnly ? "FALSE" : "TRUE",
    cookie.path || "/",
    cookie.secure ? "TRUE" : "FALSE",
    // 0 marks a session cookie.
    String(Math.floor(cookie.expirationDate ?? 0)),
    cookie.name,
    cookie.value,
  ];
  if (host === "" || host.startsWith("#") || fields.some((field) => CONTROL.test(field))) {
    return null;
  }
  return fields.join("\t");
};

/**
 * Writes `text` to a file that is already deleted and returns its open
 * descriptor, readable and writable. A child given the descriptor can open it
 * as `/dev/fd/N`; no named file outlives this call, even if the server is
 * killed. The caller closes the descriptor.
 */
export const openPrivateFile = (text: string): number => {
  const path = join(tmpdir(), `hoard-${crypto.randomUUID()}`);
  const descriptor = openSync(path, "wx+", 0o600);
  try {
    unlinkSync(path);
    writeFileSync(descriptor, text);
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
  return descriptor;
};

/**
 * Writes the cookies to a private file (see {@link openPrivateFile}) and
 * returns its descriptor, or `null` when there are none. yt-dlp writes its
 * cookie jar back to the file as it exits, which is why it is writable.
 */
export const openCookieFile = (cookies: ReadonlyArray<Cookie>): number | null => {
  const lines = cookies.map(cookieLine).filter((line) => line !== null);
  if (lines.length === 0) return null;
  return openPrivateFile(`# Netscape HTTP Cookie File\n${lines.join("\n")}\n`);
};
