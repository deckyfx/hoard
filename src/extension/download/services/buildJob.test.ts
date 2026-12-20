import { expect, test } from "bun:test";

import { COOKIE, PENDING } from "../../testing.ts";
import { buildJob } from "./buildJob.ts";

test("sends the confirmed name and tags with cookies, referer and user agent", () => {
  expect(buildJob(PENDING, { fileName: " q3.pdf ", tags: "work, pdf" }, [COOKIE], "UA")).toEqual({
    url: "https://files.example.com/get/report.pdf",
    fileName: "q3.pdf",
    tags: ["work", "pdf"],
    cookies: [COOKIE],
    userAgent: "UA",
    referer: "https://example.com/",
  });
});

test("leaves out an empty name and a referer that may not be sent", () => {
  const job = buildJob(
    { ...PENDING, url: "http://files.example.com/a" },
    { fileName: "  ", tags: "" },
    [],
    "UA",
  );

  expect("fileName" in job).toBe(false);
  expect("referer" in job).toBe(false);
});

test("refers as the frame the link is in, unless the frame has no address", () => {
  const confirmed = { fileName: "", tags: "" };
  const framed = { ...PENDING, frameUrl: "https://files.example.com/embed?v=1" };
  const blank = { ...PENDING, frameUrl: "about:blank" };

  expect(buildJob(framed, confirmed, [], "UA").referer).toBe("https://files.example.com/embed?v=1");
  expect(buildJob(blank, confirmed, [], "UA").referer).toBe("https://example.com/");
});
