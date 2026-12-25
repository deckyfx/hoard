import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { CaptureRules } from "../../../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../../../domain/captureMatch.ts";
import { eventually, testServer } from "../../testing.ts";
import { CapturePage } from "./CapturePage.ts";

const role = HtmlLocator.role;
const box = (name: string) => role("textbox", { name });
const save = role("button", { name: "Save" });
const status = role("status");

type Server = ReturnType<typeof testServer>;
const mount = HtmlPlay.make(CapturePage, {});

/** Runs `program` with the page over the real app in memory, signed in, once it shows the rules. */
const play = <E>(
  program: (
    server: Server,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer({});
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      const page = yield* mount;
      yield* eventually(page.expect(box("File types to capture")).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

const stored = (server: Server) =>
  Effect.promise(async (): Promise<CaptureRules> => {
    const headers = { cookie: server.state.cookie ?? "" };
    return (
      await server.app.handle(new Request("http://hoard.test/api/capture", { headers }))
    ).json();
  });

describe("Browser capture page", () => {
  test("shows the defaults, and saves what is typed, tidied", () =>
    play((server, page) =>
      Effect.gen(function* () {
        yield* page
          .expect(box("MIME types to capture"))
          .toHaveValue(DEFAULT_CAPTURE_RULES.mimeTypes.join("\n"));
        yield* page.type(box("File types to capture"), ".ZIP, rar");
        yield* page.type(box("Minimum size (KB)"), "512");
        yield* page.type(box("Never capture on these sites"), "https://Bank.example/login");
        yield* page.click(save);
        yield* eventually(page.expect(status).toHaveText(/^Saved\./));
        expect(yield* stored(server)).toEqual({
          ...DEFAULT_CAPTURE_RULES,
          fileTypes: ["zip", "rar"],
          minimumKB: 512,
          neverSites: ["bank.example"],
        });
        yield* eventually(page.expect(box("File types to capture")).toHaveValue("ZIP RAR"));

        yield* page.click(role("button", { name: "Fill in the defaults" }));
        yield* page.click(save);
        yield* eventually(page.expect(status).toHaveText(/^Saved\./));
        expect(yield* stored(server)).toEqual(DEFAULT_CAPTURE_RULES);
      }),
    ));

  test("says which entry is wrong and saves nothing", () =>
    play((server, page) =>
      Effect.gen(function* () {
        yield* page.type(box("MIME types to capture"), "application/zip\nzip");
        yield* page.click(save);
        yield* page
          .expect(Locator.text('"zip" is not a MIME type, such as application/zip.'))
          .toExist();
        yield* page.expect(box("MIME types to capture")).toHaveAttribute("aria-invalid", "true");
        expect(yield* stored(server)).toEqual(DEFAULT_CAPTURE_RULES);
      }),
    ));
});
