/**
 * Video disguised as pictures. Some sites put a small picture in front of
 * every piece of an HLS stream, so an image host takes it. yt-dlp joins the
 * pieces as they come, and ffmpeg then reads the whole file as a picture.
 * The video behind is untouched MPEG-TS, so leaving the pictures out is enough.
 */
import { readdirSync } from "node:fs";
import { type FileHandle, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

/** An MPEG-TS stream is packets of this length, each starting with {@link SYNC}. */
const PACKET = 188;
const SYNC = 0x47;

/** The `I` of `GIF`, whose `G` is {@link SYNC}: a quick test before the signature is read. */
const GIF_SECOND = 0x49;

/** Packets in a row that tell a stream's start from a chance `0x47` in a picture. */
const CERTAIN = 3;

/** The largest picture skipped. A longer stretch without video means this is something else. */
const MAX_PICTURE = 1024 * 1024;

const CHUNK = 4 * 1024 * 1024;

/** How pictures start: BMP, PNG, JPEG, GIF and WebP. */
const PICTURES = [/^BM/, /^\x89PNG/, /^\xff\xd8\xff/, /^GIF8[79]a/, /^RIFF[^]{4}WEBP/];

/** yt-dlp's own notes and unfinished downloads. */
export const UNFINISHED = /\.(?:part|ytdl|part-Frag\d+)$/;

/** What the downloaded files turned out to be. */
export type Disguise =
  /** No pictures: whatever went wrong, it was not this. */
  | "none"
  /** A picture, with no video found behind it. */
  | "picture"
  /** The pictures are gone, and the video is left. */
  | "removed";

/** Whether `bytes` start as a picture does. */
export const isPicture = (bytes: Uint8Array): boolean => {
  const start = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  return PICTURES.some((picture) => picture.test(start));
};

/** Whether a packet starts at `at`. A GIF starts with the same byte, so its whole signature is ruled out. */
const isPacket = (bytes: Uint8Array, at: number): boolean =>
  bytes[at] === SYNC && !(bytes[at + 1] === GIF_SECOND && isPicture(bytes.subarray(at, at + 12)));

/** `at` if packets follow one another from there, up to the end of the file when `last`; else the next such place, or -1. */
const streamFrom = (bytes: Uint8Array, at: number, last: boolean): number => {
  for (let from = bytes.indexOf(SYNC, at); from !== -1; from = bytes.indexOf(SYNC, from + 1)) {
    if (!isPacket(bytes, from)) continue;
    let packets = 1;
    while (packets < CERTAIN && isPacket(bytes, from + packets * PACKET)) packets += 1;
    const end = from + packets * PACKET;
    if (packets === CERTAIN || (last && end === bytes.length)) return from;
  }
  return -1;
};

/**
 * Copies the packets of `input` to `output`, and nothing between them.
 *
 * @returns Whether it was a stream with pictures and nothing else.
 */
const copyPackets = async (
  input: FileHandle,
  output: FileHandle,
  signal: AbortSignal,
): Promise<boolean> => {
  let bytes: Uint8Array = new Uint8Array(0);
  let packets = false;
  for (let last = false; !last;) {
    signal.throwIfAborted();
    const chunk = new Uint8Array(CHUNK);
    const { bytesRead } = await input.read(chunk, 0, CHUNK);
    last = bytesRead === 0;
    bytes = Buffer.concat([bytes, chunk.subarray(0, bytesRead)]);
    let at = 0;
    for (;;) {
      const from = at;
      while (at + PACKET <= bytes.length && isPacket(bytes, at)) at += PACKET;
      if (at > from) {
        packets = true;
        await output.writeFile(bytes.subarray(from, at));
      }
      const left = bytes.length - at;
      if (left < PACKET) break;
      const next = streamFrom(bytes, at, last);
      // Until the end is read, the last bytes may be packets too few to be sure of.
      const unsure = last ? 0 : (CERTAIN - 1) * PACKET;
      if ((next === -1 ? left - unsure : next - at) > MAX_PICTURE) return false;
      if (next === -1) break;
      at = next;
    }
    bytes = bytes.subarray(at);
  }
  return packets;
};

/**
 * Takes the pictures out of the files yt-dlp downloaded, each in place once it
 * is whole. Files that do not start with a picture are left alone.
 *
 * @param folder - Where yt-dlp keeps its downloads.
 * @param temporary - A folder on the same disk for the copy.
 * @param signal - Stops it, leaving the file it was at as it was.
 */
export const removeDisguise = async (
  folder: string,
  temporary: string,
  signal: AbortSignal,
): Promise<Disguise> => {
  let found: Disguise = "none";
  const copy = join(temporary, "undisguised");
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile() || UNFINISHED.test(entry.name)) continue;
    const path = join(folder, entry.name);
    const input = await open(path, "r");
    try {
      const start = new Uint8Array(12);
      await input.read(start, 0, start.length, 0);
      if (!isPicture(start)) continue;
      const output = await open(copy, "w", 0o600);
      let whole: boolean;
      try {
        whole = await copyPackets(input, output, signal);
      } finally {
        await output.close();
      }
      if (!whole) {
        if (found === "none") found = "picture";
        continue;
      }
      signal.throwIfAborted();
      await rename(copy, path);
      found = "removed";
    } finally {
      await input.close();
      await rm(copy, { force: true });
    }
  }
  return found;
};
