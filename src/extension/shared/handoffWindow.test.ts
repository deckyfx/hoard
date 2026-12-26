import { afterEach, expect, test } from "bun:test";

import { framesOf } from "./handoffWindow.ts";

const real: unknown = Reflect.get(globalThis, "chrome");
afterEach(() => void Reflect.set(globalThis, "chrome", real));

test("frames Chrome can read come with their own cookie partition, others without", async () => {
  Reflect.set(globalThis, "chrome", {
    scripting: {
      executeScript: async () => [
        {
          frameId: 0,
          documentId: "page",
          result: [
            "https://shows.example/7",
            "https://player.example/e/1",
            "https://ads.example/",
            "",
          ],
        },
        { frameId: 5, documentId: "player", result: ["https://player.example/e/1"] },
      ],
    },
    cookies: {
      getPartitionKey: async (asked: object) => ({
        partitionKey: { topLevelSite: JSON.stringify(asked) },
      }),
    },
  });
  const partition = (frameId: number, documentId: string) => ({
    topLevelSite: JSON.stringify({ tabId: 1, frameId, documentId }),
  });
  expect(await framesOf(1)).toEqual([
    { url: "https://shows.example/7", partitionKey: partition(0, "page") },
    { url: "https://player.example/e/1", partitionKey: partition(5, "player") },
    { url: "https://ads.example/", partitionKey: null },
  ]);
});
