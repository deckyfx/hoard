import { describe, expect, test } from "bun:test";

import { cancelWords } from "./CancelDialog.ts";

describe("cancelWords", () => {
  test("one download is named; several are counted", () => {
    expect(cancelWords({ ids: ["a"], names: ["a.iso"], bulk: false })).toEqual({
      title: "Cancel this download?",
      text: "a.iso stops, and its partly downloaded file is deleted. This can't be undone.",
      confirm: "Cancel download",
      many: false,
    });
    const many = cancelWords({ ids: ["a", "b"], names: ["a.iso", "b.iso"], bulk: true });
    expect(many.title).toBe("Cancel 2 downloads?");
    expect(many.confirm).toBe("Cancel downloads");
    expect(many.many).toBe(true);
  });
});
