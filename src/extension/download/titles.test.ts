import { describe, expect, test } from "bun:test";

import type { Job, JobState } from "../../domain/Job.ts";
import { following, Removed } from "./services/watchJob.ts";
import { CONFIRM_TITLE, progressTitle } from "./titles.ts";

const job = (state: JobState): Job => ({
  id: "j1",
  url: "https://a.example/f.zip",
  engine: "aria2",
  media: null,
  fileName: "f.zip",
  state,
  tags: [],
  category: "other",
  folder: "",
  sizeBytes: 100,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "laptop",
  createdByKeyId: 1,
  queuePosition: 1,
});

describe("window titles", () => {
  test("say what the window is doing, so one left in the background reads right", () => {
    expect(CONFIRM_TITLE).toBe("Download with Hoard");
    expect(progressTitle(null)).toBe("Hoard is Downloading…");
    for (const state of ["queued", "resolving", "downloading", "post-processing"] as const) {
      expect(progressTitle(following(job(state), null))).toBe("Hoard is Downloading…");
    }
    expect(progressTitle(following(job("done"), null))).toBe("Hoard: Downloaded");
    expect(progressTitle(following(job("failed"), null))).toBe("Hoard: Download failed");
    expect(progressTitle(following(job("paused"), null))).toBe("Hoard: Paused");
    expect(progressTitle(Removed.make({ job: null }))).toBe("Hoard: Removed");
    expect(progressTitle(Removed.make({ job: job("downloading") }))).toBe("Hoard: Removed");
    expect(progressTitle(null, true)).toBe("Hoard: Lost track of the download");
  });
});
