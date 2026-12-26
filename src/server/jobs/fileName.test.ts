import { describe, expect, test } from "bun:test";

import { numberedFileName, sanitizeFileName } from "./fileName.ts";

describe("sanitizeFileName", () => {
  test.each([
    ["movie.mkv", "movie.mkv"],
    ["../../etc/passwd", "_.._etc_passwd"],
    ["..\\..\\x", "_.._x"],
    ["/abs", "_abs"],
    [".bashrc", "bashrc"],
    ["  . .hidden", "hidden"],
    ["a\u0000b\nc", "a_b_c"],
    ["gpj.\u202Eexe", "gpj._exe"],
    ["trailing. . ", "trailing"],
    ["アニメ 01.mkv", "アニメ 01.mkv"],
    // What Windows does not allow, which a share would show as `IJCKNC~E.MP4`.
    ["Episode 1 | Watch.mp4", "Episode 1 ｜ Watch.mp4"],
    ['Who? "Me": <a*b>.mkv', "Who？ ＂Me＂： ＜a＊b＞.mkv"],
    ["con.txt", "_con.txt"],
    ["LPT1", "_LPT1"],
    ["Contact.txt", "Contact.txt"],
  ])("%p becomes %p", (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  test.each(["", ".", "..", "   ", "..."])("%p leaves nothing", (input) => {
    expect(sanitizeFileName(input)).toBeNull();
  });

  test("keeps the extension of a long name, within 200 bytes", () => {
    const name = sanitizeFileName(`${"😀".repeat(100)}.mkv`);
    expect(name?.endsWith("😀.mkv")).toBe(true);
    expect(Buffer.byteLength(name ?? "")).toBeLessThanOrEqual(200);
    expect(name?.isWellFormed()).toBe(true);
  });

  test("a name that cutting turns into a device's is prefixed too, within 200 bytes", () => {
    expect(sanitizeFileName(`CON${" ".repeat(196)}|`)).toBe("_CON");
    const name = sanitizeFileName(`con.${"a".repeat(196)}`);
    expect(name).toStartWith("_con.");
    expect(Buffer.byteLength(name ?? "")).toBe(200);
  });

  test("numbers a taken name before its extension", () => {
    expect(numberedFileName("a.tar.gz", 2)).toBe("a.tar (2).gz");
    expect(numberedFileName("noext", 1)).toBe("noext (1)");
  });
});
