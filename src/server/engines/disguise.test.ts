import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { removeDisguise } from "./disguise.ts";
import { content } from "./fixture.testing.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-disguise-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** `count` packets of a stream, with chance sync bytes in what they carry. */
const packets = (count: number): Buffer => {
  const bytes = Buffer.from(content(count * 188));
  for (let at = 0; at < bytes.length; at += 188) bytes[at] = 0x47;
  return bytes;
};

/** A picture of `size` bytes that starts as its kind does. */
const picture = (start: string, size: number): Buffer =>
  Buffer.concat([Buffer.from(start, "latin1"), Buffer.from(content(size))]).subarray(0, size);

const PICTURES = {
  bmp: picture("BM", 58),
  png: picture("\x89PNG\r\n\x1a\n", 90_000),
  jpeg: picture("\xff\xd8\xff\xe0", 3000),
  gif: picture("GIF89a", 826),
  "gif of a packet's length": picture("GIF89a", 188),
  webp: picture("RIFF\x24\x00\x00\x00WEBPVP8 ", 44),
};

const folders = () => {
  const root_ = mkdtempSync(join(root, "job-"));
  const parts = join(root_, "parts");
  const tmp = join(root_, "tmp");
  mkdirSync(parts);
  mkdirSync(tmp);
  return { parts, tmp };
};

const run = async (files: Readonly<Record<string, Uint8Array>>, signal?: AbortSignal) => {
  const { parts, tmp } = folders();
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(parts, name), bytes);
  const found = await removeDisguise(parts, tmp, signal ?? new AbortController().signal).catch(
    () => "stopped" as const,
  );
  expect(readdirSync(tmp)).toEqual([]);
  return { found, read: (name: string) => readFileSync(join(parts, name)) };
};

describe("removeDisguise", () => {
  for (const [kind, front] of Object.entries(PICTURES)) {
    test(`takes a ${kind} from the front of every piece, and changes nothing else`, async () => {
      // More than one read's worth, so pieces and pictures cross its edges.
      const pieces = [7, 9000, 1, 12_000, 3, 8000].map(packets);
      const { found, read } = await run({
        "film.mp4": Buffer.concat(pieces.flatMap((piece) => [front, piece])),
      });
      expect(found).toBe("removed");
      // A piece of one packet cannot be told from the picture before it.
      const kept = pieces.filter((piece) => piece.length > 188);
      expect(read("film.mp4").equals(Buffer.concat(kept))).toBe(true);
    });
  }

  test("each file on its own: video and sound apart, one of them plain", async () => {
    const video = packets(50);
    const { found, read } = await run({
      "film.f1.mp4": Buffer.concat([PICTURES.bmp, video]),
      "film.f2.mp4": video,
      "film.f3.mp4.part": PICTURES.bmp,
    });
    expect(found).toBe("removed");
    for (const name of ["film.f1.mp4", "film.f2.mp4"]) expect(read(name).equals(video)).toBe(true);
    expect(read("film.f3.mp4.part").equals(PICTURES.bmp)).toBe(true);
  });

  test("leaves alone what is no picture, or a picture with no video behind it", async () => {
    const plain = { "film.mp4": Buffer.from("\0\0\0\x20ftypisom") };
    expect((await run(plain)).found).toBe("none");
    expect((await run({})).found).toBe("none");
    const large = picture("\x89PNG", 3 * 1024 * 1024);
    for (const bytes of [PICTURES.png, large, Buffer.concat([PICTURES.bmp, packets(9), large])]) {
      const { found, read } = await run({ "film.mp4": bytes });
      expect(found).toBe("picture");
      expect(read("film.mp4").equals(bytes)).toBe(true);
    }
  });

  test("a picture of a packet's length is no video", async () => {
    const lone = picture("GIF87a", 188);
    const { found, read } = await run({ "film.mp4": lone });
    expect(found).toBe("picture");
    expect(read("film.mp4").equals(lone)).toBe(true);
  });

  test("the largest picture, when a read ends just after it", async () => {
    // The first 4 MiB read holds the start of only one packet behind the second picture.
    const [before, after] = [packets(16_732), packets(9000)];
    const { found, read } = await run({
      "film.mp4": Buffer.concat([PICTURES.bmp, before, picture("BM", 1024 * 1024), after]),
    });
    expect(found).toBe("removed");
    expect(read("film.mp4").equals(Buffer.concat([before, after]))).toBe(true);
  });

  test("stopped, it leaves the file as it was", async () => {
    const bytes = Buffer.concat([PICTURES.bmp, packets(50)]);
    const { found, read } = await run({ "film.mp4": bytes }, AbortSignal.abort());
    expect(found).toBe("stopped");
    expect(read("film.mp4").equals(bytes)).toBe(true);
  });
});
