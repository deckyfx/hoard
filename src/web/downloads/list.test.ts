import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { JobState } from "../../domain/Job.ts";
import { EVERY_STATE, job } from "../testing.ts";
import {
  allows,
  countByView,
  countRunning,
  inView,
  matchesSearch,
  parseTags,
  sourceLabel,
  summarize,
  totalSpeed,
} from "./list.ts";
import { nextSort, sortJobs } from "./sort.ts";

const STATES: ReadonlyArray<JobState> = [
  "queued",
  "resolving",
  "downloading",
  "post-processing",
  "done",
  "failed",
  "paused",
];

describe("views", () => {
  test("finished is done; every other state, failed too, is unfinished", () => {
    expect(STATES.filter((state) => inView("finished", state))).toEqual(["done"]);
    expect(STATES.filter((state) => inView("unfinished", state))).toEqual([
      "queued",
      "resolving",
      "downloading",
      "post-processing",
      "failed",
      "paused",
    ]);
    expect(STATES.every((state) => inView("all", state))).toBe(true);
  });

  test("count by view, and what runs for the status bar", () => {
    const jobs = STATES.map((state, index) => job({ id: String(index), state }));
    expect(countByView(jobs)).toEqual({ all: 7, unfinished: 6, finished: 1 });
    expect(countRunning(jobs)).toEqual({ downloading: 3, queued: 1, paused: 1 });
  });
});

describe("allows", () => {
  test("follows the server's rules for each action", () => {
    const allowed = (action: "pause" | "resume" | "remove") =>
      STATES.filter((state) => allows(action, state));
    expect(allowed("pause")).toEqual(["queued", "resolving", "downloading", "post-processing"]);
    expect(allowed("resume")).toEqual(["paused"]);
    expect(allowed("remove")).toEqual([...STATES]);
  });
});

describe("matchesSearch", () => {
  const tagged = job({
    id: "a",
    url: "https://cdn.example.org/x/Song%20One.mp3",
    tags: ["Music"],
    createdBy: "laptop",
  });
  test("looks in the name, host, tags and creator, ignoring case, every word", () => {
    expect(matchesSearch(tagged, "")).toBe(true);
    expect(matchesSearch(tagged, "song one")).toBe(true);
    expect(matchesSearch(tagged, "CDN.example")).toBe(true);
    expect(matchesSearch(tagged, "music")).toBe(true);
    expect(matchesSearch(tagged, "laptop song")).toBe(true);
    expect(matchesSearch(tagged, "laptop video")).toBe(false);
  });
});

describe("sorting", () => {
  const ids = (jobs: ReadonlyArray<{ readonly id: string }>) => jobs.map((one) => one.id);

  test("by name, in human order", () => {
    const named = ["file10.iso", "File2.iso", "file1.iso"].map((name, index) =>
      job({ id: String(index), fileName: name }),
    );
    expect(sortJobs(named, "name", "asc").map((one) => one.fileName)).toEqual([
      "file1.iso",
      "File2.iso",
      "file10.iso",
    ]);
  });

  test("by size, unknown sizes last when largest first", () => {
    expect(ids(sortJobs(EVERY_STATE, "size", "desc"))).toEqual([
      "downloading",
      "done",
      "paused",
      "queued",
      "failed",
    ]);
  });

  test("by size, unknown sizes last in both directions", () => {
    const sized = [
      job({ id: "unknown-a", sizeBytes: null }),
      job({ id: "big", sizeBytes: 3000 }),
      job({ id: "unknown-b", sizeBytes: null }),
      job({ id: "small", sizeBytes: 10 }),
      job({ id: "mid", sizeBytes: 500 }),
    ];
    expect(ids(sortJobs(sized, "size", "asc"))).toEqual([
      "small",
      "mid",
      "big",
      "unknown-a",
      "unknown-b",
    ]);
    expect(ids(sortJobs(sized, "size", "desc"))).toEqual([
      "big",
      "mid",
      "small",
      "unknown-a",
      "unknown-b",
    ]);
  });

  test("by status, what needs attention first", () => {
    expect(ids(sortJobs(EVERY_STATE, "status", "asc"))).toEqual([
      "downloading",
      "queued",
      "paused",
      "failed",
      "done",
    ]);
  });

  test("by date added, newest first by default", () => {
    const dated = [
      job({ id: "old", createdAt: "2026-12-01T00:00:00.000Z" }),
      job({ id: "new", createdAt: "2026-12-21T00:00:00.000Z" }),
    ];
    expect(ids(sortJobs(dated, "added", "desc"))).toEqual(["new", "old"]);
    expect(ids(sortJobs(dated, "added", "asc"))).toEqual(["old", "new"]);
  });

  test("a click turns the same column around, and starts another afresh", () => {
    expect(nextSort("added", "desc", "added")).toEqual({ sort: "added", dir: "asc" });
    expect(nextSort("added", "desc", "name")).toEqual({ sort: "name", dir: "asc" });
    expect(nextSort("name", "asc", "size")).toEqual({ sort: "size", dir: "desc" });
  });
});

describe("summaries", () => {
  test("count items, known sizes and what runs", () => {
    expect(summarize(EVERY_STATE)).toBe("5 items · 4.0 GiB total · 1 downloading");
    expect(summarize([job({ id: "a" })])).toBe("1 item");
    expect(summarize([])).toBe("0 items");
  });

  test("sum the speed of what downloads", () => {
    expect(totalSpeed(EVERY_STATE)).toBe(8 * 1024 ** 2);
    expect(totalSpeed([job({ id: "a", state: "paused", speedBps: 100 })])).toBe(0);
  });
});

describe("parseTags", () => {
  test("splits on commas, trims, drops blanks and repeats", () => {
    expect(parseTags(" linux, iso ,linux,, ")).toEqual(["linux", "iso"]);
    expect(parseTags("")).toEqual([]);
  });
});

describe("sourceLabel", () => {
  const laptop = { id: 1, name: "laptop", createdAt: "", lastUsedAt: null };
  const fromLaptop = job({ id: "a", createdBy: "laptop", createdByKeyId: 1 });
  test("names the key, the dashboard, or nothing for old jobs", () => {
    expect(sourceLabel(fromLaptop, Option.some([laptop]))).toBe("from laptop");
    expect(sourceLabel(job({ id: "a" }), Option.some([]))).toBe("from dashboard");
    expect(sourceLabel(job({ id: "a", createdBy: null }), Option.some([]))).toBeNull();
  });

  test("marks a key that is not in the loaded list as deleted, only once it has loaded", () => {
    expect(sourceLabel(fromLaptop, Option.some([]))).toBe("from laptop (deleted)");
    // A new key with the old name is another key.
    expect(sourceLabel(fromLaptop, Option.some([{ ...laptop, id: 3 }]))).toBe(
      "from laptop (deleted)",
    );
    expect(sourceLabel(fromLaptop, Option.none())).toBe("from laptop");
    expect(sourceLabel(job({ id: "a" }), Option.none())).toBe("from dashboard");
  });
});
