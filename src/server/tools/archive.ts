/**
 * Reads the archives updates come in without trusting them: a tar stream
 * entry by entry (ffmpeg's `.tar.xz`, after `xz`), and a zip's list of
 * entries (Deno's), so an entry outside its folder or a link is seen before
 * anything is written.
 */
import { UpdateProblem } from "./github.ts";

/** What a tar entry is. */
export type EntryType = "file" | "directory" | "symlink" | "hardlink" | "other";

/** One entry of an archive, as its header gives it. */
export interface ArchiveEntry {
  /** Its path inside the archive, without a leading `./`. */
  readonly path: string;
  readonly type: EntryType;
  /** Bytes of content; 0 for anything but a file. */
  readonly size: number;
  /** What a link points to; empty for anything else. */
  readonly linkTarget: string;
}

/**
 * Refuses a path that is absolute or climbs out of the archive's folder, so
 * no entry can name a place outside the folder it is unpacked into.
 */
export const assertInside = (path: string): void => {
  if (path.startsWith("/") || path.split("/").includes("..")) {
    throw new UpdateProblem(`The archive holds an entry outside its folder: ${quoted(path)}.`);
  }
};

/** A path from an archive, fit to quote: no control characters, and not too long. */
const quoted = (path: string): string => {
  const plain = path.replace(/[\u0000-\u001f\u007f]/g, "?");
  return plain.length > 120 ? `${plain.slice(0, 120)}…` : plain;
};

/** Where a kept entry's content goes. */
export interface Sink {
  write(chunk: Uint8Array): unknown;
  end(): unknown;
}

/** Reads exact numbers of bytes from a stream, counting them against a cap. */
class ByteReader {
  private buffered: Uint8Array = new Uint8Array(0);
  private total = 0;

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    private readonly max: number,
  ) {}

  /** The next chunk from the stream; `null` at its end. */
  private async more(): Promise<Uint8Array | null> {
    const { done, value } = await this.reader.read();
    if (done) return null;
    this.total += value.byteLength;
    if (this.total > this.max)
      throw new UpdateProblem("The archive unpacks to more than Hoard accepts.");
    return value;
  }

  /** Exactly `size` bytes; `null` when the stream ends before any of them. */
  async take(size: number): Promise<Uint8Array | null> {
    while (this.buffered.byteLength < size) {
      const chunk = await this.more();
      if (chunk === null) {
        if (this.buffered.byteLength === 0) return null;
        throw new UpdateProblem("The archive ends in the middle of an entry.");
      }
      this.buffered = Buffer.concat([this.buffered, chunk]);
    }
    const taken = this.buffered.subarray(0, size);
    this.buffered = this.buffered.subarray(size);
    return taken;
  }

  /** Passes `size` bytes to `sink`, or drops them when it is `null`. */
  async pass(size: number, sink: Sink | null): Promise<void> {
    let left = size;
    while (left > 0) {
      if (this.buffered.byteLength === 0) {
        const chunk = await this.more();
        if (chunk === null) throw new UpdateProblem("The archive ends in the middle of an entry.");
        this.buffered = chunk;
      }
      const part = this.buffered.subarray(0, Math.min(left, this.buffered.byteLength));
      this.buffered = this.buffered.subarray(part.byteLength);
      left -= part.byteLength;
      if (sink !== null) await sink.write(part);
    }
  }
}

const BLOCK = 512;

/** A NUL-ended string field of a header. */
const text = (block: Uint8Array, from: number, length: number): string => {
  const field = block.subarray(from, from + length);
  const end = field.indexOf(0);
  return new TextDecoder().decode(end === -1 ? field : field.subarray(0, end));
};

/** A number field of a header: octal text, or base-256 for large sizes. */
const number = (block: Uint8Array, from: number, length: number): number => {
  const field = block.subarray(from, from + length);
  if (((field[0] ?? 0) & 0x80) !== 0) {
    let value = (field[0] ?? 0) & 0x7f;
    for (const byte of field.subarray(1)) value = value * 256 + byte;
    return value;
  }
  const digits = text(block, from, length).trim();
  if (digits === "") return 0;
  if (!/^[0-7]+$/.test(digits)) throw new UpdateProblem("The archive is not a valid tar file.");
  return Number.parseInt(digits, 8);
};

/** Whether the header's checksum matches its bytes, with the checksum field read as spaces. */
const checksumOk = (block: Uint8Array): boolean => {
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 32 : (block[i] ?? 0);
  return sum === number(block, 148, 8);
};

/** The type of an entry, from its type flag. */
const typeOf = (flag: number): EntryType => {
  switch (String.fromCharCode(flag)) {
    case "\0":
    case "0":
    case "7":
      return "file";
    case "5":
      return "directory";
    case "2":
      return "symlink";
    case "1":
      return "hardlink";
    default:
      return "other";
  }
};

/** The `path`, `linkpath` and `size` of a pax extended header. */
const paxRecords = (data: Uint8Array): Map<string, string> => {
  const records = new Map<string, string>();
  const body = new TextDecoder().decode(data);
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(" ", at);
    const length = Number(body.slice(at, space));
    if (space === -1 || !Number.isInteger(length) || length <= 0) break;
    const record = body.slice(space + 1, at + length - 1);
    const equals = record.indexOf("=");
    if (equals > 0) records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
};

/**
 * Reads a tar stream entry by entry. `take` decides for each entry, from its
 * header, where its content goes: a sink, or `null` to skip it. Every path is
 * checked with {@link assertInside} first, kept or not. GNU long names and
 * pax `path`/`linkpath`/`size` records are read; anything else in the stream
 * past `max` bytes is refused.
 *
 * @param stream - The uncompressed tar.
 * @param take - Where each entry's content goes, or `null` to skip it.
 * @param max - The most the stream may hold.
 */
export const readTar = async (
  stream: ReadableStream<Uint8Array>,
  take: (entry: ArchiveEntry) => Sink | null | Promise<Sink | null>,
  max: number,
): Promise<void> => {
  const reader = new ByteReader(stream.getReader(), max);
  let longName: string | null = null;
  let longLink: string | null = null;
  let pax = new Map<string, string>();
  for (;;) {
    const block = await reader.take(BLOCK);
    // Two zero blocks end the archive; a stream that simply ends is accepted too.
    if (block === null || block.every((byte) => byte === 0)) return;
    if (!checksumOk(block)) throw new UpdateProblem("The archive is not a valid tar file.");
    const flag = block[156] ?? 0;
    const declared = number(block, 124, 12);
    const size = Number(pax.get("size") ?? declared);
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    const kind = String.fromCharCode(flag);

    if (kind === "L" || kind === "K" || kind === "x" || kind === "g") {
      if (size > 1024 * 1024) throw new UpdateProblem("The archive is not a valid tar file.");
      const data = (await reader.take(padded))?.subarray(0, size) ?? new Uint8Array(0);
      if (kind === "L") longName = text(data, 0, data.byteLength);
      if (kind === "K") longLink = text(data, 0, data.byteLength);
      if (kind === "x") pax = paxRecords(data);
      continue;
    }

    const prefix =
      new TextDecoder().decode(block.subarray(257, 262)) === "ustar" ? text(block, 345, 155) : "";
    const named =
      pax.get("path") ??
      longName ??
      (prefix === "" ? text(block, 0, 100) : `${prefix}/${text(block, 0, 100)}`);
    const path = named.replace(/^(\.\/)+/, "");
    const type = typeOf(flag);
    const entry: ArchiveEntry = {
      path,
      type,
      size: type === "file" ? size : 0,
      linkTarget: pax.get("linkpath") ?? longLink ?? text(block, 157, 100),
    };
    longName = null;
    longLink = null;
    pax = new Map();
    assertInside(path);

    const sink = await take(entry);
    try {
      await reader.pass(size, sink);
    } finally {
      if (sink !== null) await sink.end();
    }
    await reader.pass(padded - size, null);
  }
};

/** Bytes of the end-of-central-directory record, without its comment. */
const END_RECORD = 22;

/**
 * The entries of a zip file, from its central directory: each path (checked
 * with {@link assertInside}) and whether it is a link, a folder or a file, by
 * the Unix mode its "made by" field carries. Zip64 archives are refused: no
 * release Hoard installs needs one.
 *
 * @param path - The zip file.
 */
export const zipEntries = async (path: string): Promise<ReadonlyArray<ArchiveEntry>> => {
  const file = Bun.file(path);
  const tailSize = Math.min(file.size, END_RECORD + 0xffff);
  const tail = new Uint8Array(await file.slice(file.size - tailSize).arrayBuffer());
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let at = tail.byteLength - END_RECORD; at >= 0; at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end === -1) throw new UpdateProblem("The archive is not a valid zip file.");
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new UpdateProblem("The archive is a zip64 file, which Hoard does not read.");
  }
  if (offset + size > file.size) throw new UpdateProblem("The archive is not a valid zip file.");
  const directory = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
  const dir = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const entries: ArchiveEntry[] = [];
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > directory.byteLength || dir.getUint32(at, true) !== 0x02014b50) {
      throw new UpdateProblem("The archive is not a valid zip file.");
    }
    const madeBy = dir.getUint16(at + 4, true) >> 8;
    const entrySize = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const extraLength = dir.getUint16(at + 30, true);
    const commentLength = dir.getUint16(at + 32, true);
    const external = dir.getUint32(at + 38, true);
    const name = new TextDecoder().decode(directory.subarray(at + 46, at + 46 + nameLength));
    const normalised = name.replaceAll("\\", "/");
    assertInside(normalised);
    // Unix (3) keeps the file's mode in the high half of the external attributes.
    const mode = madeBy === 3 ? external >>> 16 : 0;
    const format = mode & 0o170000;
    const type: EntryType = normalised.endsWith("/")
      ? "directory"
      : format === 0o120000
        ? "symlink"
        : format === 0 || format === 0o100000
          ? "file"
          : format === 0o040000
            ? "directory"
            : "other";
    entries.push({ path: normalised.replace(/\/$/, ""), type, size: entrySize, linkTarget: "" });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
};
