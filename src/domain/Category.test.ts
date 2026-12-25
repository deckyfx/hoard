import { describe, expect, test } from "bun:test";

import {
  BUILT_IN_CATEGORIES,
  type Category,
  categoryProblem,
  detectCategory,
  extensionOf,
  folderProblem,
  parseExtensions,
  tidyCategory,
} from "./Category.ts";

const comics: Category = {
  id: "comics",
  name: "Comics",
  icon: "book",
  extensions: ["cbz", "cbr"],
  folder: "Comics",
  builtIn: false,
};
const all = [...BUILT_IN_CATEGORIES, comics];
const detect = (
  fileName: string | null,
  more: Omit<Parameters<typeof detectCategory>[1], "fileName"> = {},
) => detectCategory(all, { fileName, ...more });

describe("telling a download's category", () => {
  test.each([
    ["film.MKV", "video"],
    ["song.flac", "music"],
    ["scan.tar.gz", "compressed"],
    ["ubuntu.iso", "compressed"],
    ["tool.deb", "programs"],
    ["app.apk", "programs"],
    ["issue 1.cbz", "comics"],
    ["README", "other"],
    [".mkv", "other"],
    ["what.xyz", "other"],
  ])("%s is %s", (name, category) => {
    expect(detect(name)).toBe(category);
  });

  test("the extension wins over what the site or the server says", () => {
    expect(detect("notes.pdf", { contentType: "application/zip" })).toBe("documents");
    expect(detect("a.cbz", { media: { kind: "video" } })).toBe("comics");
  });

  test("a streaming download without a telling name is video or music", () => {
    expect(detect(null, { media: { kind: "video" } })).toBe("video");
    expect(detect("A song", { media: { kind: "audio" } })).toBe("music");
  });

  test("a file without a telling name goes by its content type", () => {
    expect(detect("get", { contentType: "Video/MP4" })).toBe("video");
    expect(detect("get", { contentType: "application/pdf; charset=binary" })).toBe("documents");
    expect(detect("get", { contentType: "application/x-7z-compressed" })).toBe("compressed");
    expect(detect("get", { contentType: "application/octet-stream" })).toBe("other");
    expect(detect("get", { contentType: "text/html" })).toBe("other");
    expect(detect(null)).toBe("other");
  });

  test("an extension follows its category when it is moved to another one", () => {
    const moved = all.map((category) =>
      category.id === "compressed"
        ? { ...category, extensions: ["zip"] }
        : category.id === "comics"
          ? { ...category, extensions: ["iso"] }
          : category,
    );
    expect(detectCategory(moved, { fileName: "a.iso" })).toBe("comics");
  });
});

describe("what a category may hold", () => {
  const problem = (fields: Partial<Category>, id: string | null = null) =>
    categoryProblem(tidyCategory({ ...comics, name: "New", extensions: [], ...fields }), id, all);

  test("the built-in ones break no rule, and share no extension", () => {
    for (const category of BUILT_IN_CATEGORIES) {
      expect(categoryProblem(tidyCategory(category), category.id, all)).toBeNull();
    }
  });

  test("extensions are typed as people write them", () => {
    expect(parseExtensions("*.ISO, .img;bin  iso")).toEqual(["iso", "img", "bin"]);
    expect(parseExtensions(" , ")).toEqual([]);
  });

  test("a name is needed, and is one category's own, whatever its case", () => {
    expect(problem({ name: "  " })?.field).toBe("name");
    expect(problem({ name: "x".repeat(41) })?.field).toBe("name");
    expect(problem({ name: "video" })?.reason).toContain("already");
    expect(problem({ name: "video" }, "video")).toBeNull();
  });

  test("an extension is one category's own, and only its last part counts", () => {
    expect(problem({ extensions: ["mkv"] })).toEqual({
      field: "extensions",
      reason: "mkv belongs to Video",
    });
    expect(problem({ extensions: ["tar.br"] })?.reason).toContain("br, not tar.br");
    expect(problem({ extensions: ["a/b"] })?.field).toBe("extensions");
    expect(problem({ name: "Other", extensions: ["foo"] }, "other")?.field).toBe("extensions");
  });

  test("a folder is one plain name in the download folder, or that folder itself", () => {
    for (const bad of ["a/b", "a\\b", "..", ".hoard", "a.", "a\u202eb", "é".repeat(101)]) {
      expect(folderProblem(bad)).not.toBeNull();
    }
    expect(folderProblem("")).toBeNull();
    expect(folderProblem("My films (HD)")).toBeNull();
    expect(problem({ folder: "../up" })?.field).toBe("folder");
  });

  test("an extension is what follows the last dot, in lower case", () => {
    expect(extensionOf("a.b.ISO")).toBe("iso");
    expect(extensionOf("a.")).toBeNull();
    expect(extensionOf("a")).toBeNull();
  });
});
