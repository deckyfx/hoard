import { describe, expect, test } from "bun:test";

import { mayHandOff, serialized } from "./pause.ts";

describe("serialized", () => {
  test("starts a call only after the one before it has finished", async () => {
    const events: Array<string> = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let run = 0;
    const sync = serialized(async () => {
      run += 1;
      const name = `run ${run}`;
      events.push(`${name} starts`);
      // The first run is slow, as a menu still being made would be.
      if (run === 1) await gate;
      events.push(`${name} ends`);
    });
    const slow = sync();
    const fast = sync();
    await Bun.sleep(5);
    expect(events).toEqual(["run 1 starts"]);
    release();
    await Promise.all([slow, fast]);
    expect(events).toEqual(["run 1 starts", "run 1 ends", "run 2 starts", "run 2 ends"]);
  });

  test("keeps going after a step fails", async () => {
    let calls = 0;
    const sync = serialized(async () => {
      calls += 1;
      if (calls === 1) throw new Error("menu not made yet");
    });
    await sync();
    await sync();
    expect(calls).toBe(2);
  });
});

describe("mayHandOff", () => {
  test("goes on only when the switch reads as on", () => {
    expect(mayHandOff(false)).toBe(true);
    expect(mayHandOff(true)).toBe(false);
    // Unreadable: it may hide a pause.
    expect(mayHandOff(null)).toBe(false);
  });
});
