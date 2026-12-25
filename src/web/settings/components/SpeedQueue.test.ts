import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import { EVERY_STATE, eventually, type ServerSetup, testServer } from "../../testing.ts";
import { ApiError } from "../../../domain/ApiError.ts";
import { SaveSettings } from "../commands.ts";
import {
  restoreSettings,
  SettingsEvents,
  SettingsMessage,
  SpeedQueue,
  SpeedQueueNoDeps,
} from "./SpeedQueue.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const off = role("radio", { name: "Off" });
const limited = role("radio", { name: "Limit each download to" });
const speed = role("textbox", { name: "Speed" });
const unit = role("combobox", { name: "Unit" });
/** What the speed limit's own card says; the queue's card has a status of its own. */
const limitStatus = Locator.inside(Locator.tag("form"), role("status"));
const summary = (text: string) => Locator.text(text);

type Server = ReturnType<typeof testServer>;

/** Mounts the page. */
const mount = HtmlPlay.make(SpeedQueue, { showSpeed: true });

/** Runs `program` with the Speed & queue page over the real app in memory, signed in. */
const play = <E>(
  setup: ServerSetup & { readonly prepare?: (server: Server) => Promise<void> },
  program: (
    server: Server,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.prepare) yield* Effect.promise(() => setup.prepare!(server));
      const page = yield* mount;
      yield* eventually(
        page.expect(role("heading", { name: "Speed & queue", level: 1 })).toExist(),
      );
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The limit the server holds now, read as another tab would. */
const savedLimit = (server: Server) =>
  Effect.promise(async () => {
    const response = await server.app.handle(
      new Request("http://hoard.test/api/settings", {
        headers: { cookie: server.state.cookie ?? "" },
      }),
    );
    const body: { readonly downloadSpeedLimit: number | null } = await response.json();
    return body.downloadSpeedLimit;
  });

describe("Speed limit: the form", () => {
  test("starts Off, says what it applies to, and a preset fills the form until Save", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(summary("Each download: Off · 3 at once")).toExist());
        yield* page.expect(off).toBeChecked(true);
        yield* page
          .expect(
            Locator.text("Applies to each download on its own, as it starts or resumes.", {
              exact: false,
            }),
          )
          .toExist();
        yield* page.click(button("1 MiB/s"));
        yield* page.expect(limited).toBeChecked(true);
        yield* page.expect(speed).toHaveValue("1");
        yield* page.expect(unit).toHaveValue("MiB");
        yield* page.expect(button("1 MiB/s")).toHaveAttribute("aria-pressed", "true");
        // A preset fills the form; only Save sends it.
        expect(server.requests).not.toContain("PATCH /api/settings");

        yield* page.click(button("Save"));
        yield* eventually(
          page
            .expect(limitStatus)
            .toHaveText(
              "Saved: 1 MiB/s per download. Downloads take the saved limit as they start or resume.",
            ),
        );
        expect(yield* savedLimit(server)).toBe(1024 ** 2);
        yield* eventually(page.expect(summary("Each download: 1 MiB/s · 3 at once")).toExist());
      }),
    ));

  test("takes a typed number in either unit, and Off turns it off", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.type(speed, "64");
        yield* page.change(unit, "KiB");
        yield* page.expect(limited).toBeChecked(true);
        yield* page.click(button("Save"));
        yield* eventually(
          Effect.flatMap(savedLimit(server), (limit) =>
            Effect.sync(() => expect(limit).toBe(65536)),
          ),
        );

        yield* page.type(speed, "1.5");
        yield* page.change(unit, "MiB");
        yield* page.click(button("Save"));
        yield* eventually(page.expect(summary("Each download: 1.5 MiB/s · 3 at once")).toExist());
        expect(yield* savedLimit(server)).toBe(1572864);

        yield* page.click(off);
        yield* page.click(button("Save"));
        yield* eventually(
          page
            .expect(limitStatus)
            .toHaveText("Saved: Off. Downloads take the saved limit as they start or resume."),
        );
        expect(yield* savedLimit(server)).toBeNull();
      }),
    ));

  test("a wrong number says what is wrong in plain words, and nothing is sent", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.type(speed, "0.5");
        yield* page.change(unit, "KiB");
        yield* page.click(button("Save"));
        yield* page.expect(Locator.text("Use at least 1 KiB/s.")).toExist();
        yield* page.expect(speed).toHaveAttribute("aria-invalid", "true");
        expect(server.requests).not.toContain("PATCH /api/settings");
        // Fixing it clears the error as it is typed.
        yield* page.type(speed, "2");
        yield* page.expect(Locator.text("Use at least 1 KiB/s.")).toBeAbsent();
        yield* page.expect(speed).toHaveAttribute("aria-invalid", false);
      }),
    ));

  test("starts from the limit the server has", () =>
    play({ prepare: (server) => server.setLimit(256 * 1024) }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(limited).toBeChecked(true));
        yield* page.expect(speed).toHaveValue("256");
        yield* page.expect(unit).toHaveValue("KiB");
        yield* page.expect(summary("Each download: 256 KiB/s · 3 at once")).toExist();
      }),
    ));

  test("while a save runs, the form and Apply wait for it", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        const form = role("group", { name: "Download speed limit" });
        const apply = button("Apply to running downloads now");
        yield* eventually(page.expect(summary("Each download: Off · 3 at once")).toExist());
        server.state.slow.set("/api/settings", 400);
        yield* page.click(button("5 MiB/s"));
        yield* page.click(button("Save"));
        yield* page.expect(form).toHaveAttribute("disabled", "");
        yield* page.expect(apply).toBeDisabled();
        yield* eventually(page.expect(summary("Each download: 5 MiB/s · 3 at once")).toExist());
        server.state.slow.clear();
        yield* eventually(page.expect(form).toHaveAttribute("disabled", false));
        yield* page.expect(apply).toBeDisabled(false);
        yield* page.expect(speed).toHaveValue("5");
      }),
    ));

  test("a save the server fails says so in plain words", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        server.state.fail.set("/api/settings", 500);
        yield* page.click(button("5 MiB/s"));
        yield* page.click(button("Save"));
        yield* eventually(
          page
            .expect(limitStatus)
            .toHaveText("The server hit an unexpected error. Its log has the details."),
        );
        server.state.fail.clear();
      }),
    ));
});

describe("Speed limit: applying to running downloads", () => {
  test("restarts the running ones and says how many", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(button("Apply to running downloads now"));
        yield* eventually(
          page
            .expect(limitStatus)
            .toHaveText(
              "Rescheduled 1 running download. Each takes the saved limit as it starts again.",
            ),
        );
        expect(server.requests).toContain("POST /api/settings/apply");
      }),
    ));

  test("says so when nothing was running", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(button("Apply to running downloads now"));
        yield* eventually(
          page.expect(limitStatus).toHaveText("No running download was rescheduled."),
        );
      }),
    ));
});

describe("Speed limit: a limit changed elsewhere", () => {
  /** The settings query answering with `bytes`, as each refetch does. */
  const loaded = (bytes: number | null) => (s: Story.Steps<typeof SpeedQueueNoDeps>) =>
    s.loaded("settings", {
      downloadSpeedLimit: bytes,
      simultaneousDownloads: 3,
      sortIntoFolders: true,
    });

  test("an untouched form follows each result, as when the speed card changed it", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true }).pipe(loaded(1024 ** 2));
    expect([s.model.mode, s.model.amount, s.model.unit]).toEqual(["limit", "1", "MiB"]);
    s.pipe(loaded(64 * 1024));
    expect([s.model.mode, s.model.amount, s.model.unit]).toEqual(["limit", "64", "KiB"]);
    s.pipe(loaded(null));
    expect(s.model.mode).toBe("off");
  });

  test("an edited form keeps what was chosen, so Save sends it", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(1024 ** 2))
      .send(SettingsMessage.ChangedAmount({ value: "3" }))
      .pipe(loaded(64 * 1024));
    expect([s.model.amount, s.model.unit]).toEqual(["3", "MiB"]);
    s.send(SettingsMessage.ChosePreset({ bytes: 5 * 1024 ** 2 })).pipe(loaded(null));
    expect([s.model.mode, s.model.amount]).toEqual(["limit", "5"]);
  });

  test("a slow first result leaves what was typed while it loaded", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .keepPending("settings")
      .send(SettingsMessage.ChangedAmount({ value: "7" }))
      .send(SettingsMessage.ChoseUnit({ unit: "KiB" }))
      .pipe(loaded(1024 ** 2));
    expect([s.model.mode, s.model.amount, s.model.unit]).toEqual(["limit", "7", "KiB"]);
  });

  test("a submit before the saved limit is known does nothing, so Off cannot overwrite it", () => {
    // A wrong number shows its error on a submit that is handled; here none is.
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .keepPending("settings")
      .send(SettingsMessage.ChangedAmount({ value: "abc" }))
      .send(SettingsMessage.SubmittedSettings());
    expect(s.model.error).toBeNull();
    s.pipe(loaded(null)).send(SettingsMessage.SubmittedSettings());
    expect(s.model.error).not.toBeNull();
  });

  test("a failed refetch after a load keeps Save working with the limit read before", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(1024 ** 2))
      .loadFailed("settings", new ApiError({ status: 500, reason: "Down" }))
      .send(SettingsMessage.ChangedAmount({ value: "abc" }))
      .send(SettingsMessage.SubmittedSettings());
    // Handled: the wrong number says so, where an ignored submit would say nothing.
    expect(s.model.error).not.toBeNull();
  });

  test("an edit that comes in while a save runs is kept when the save succeeds", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(null))
      .send(SettingsMessage.ChosePreset({ bytes: 1024 ** 2 }))
      .send(SettingsMessage.SubmittedSettings())
      .keepPending(SaveSettings)
      .send(SettingsMessage.ChangedAmount({ value: "5" }))
      .send(
        SettingsMessage.SucceededSaveSettings({
          settings: {
            downloadSpeedLimit: 1024 ** 2,
            simultaneousDownloads: 3,
            sortIntoFolders: true,
          },
        }),
      );
    expect([s.model.amount, s.model.unit, s.model.edited]).toEqual(["5", "MiB", true]);
  });

  test("a refetch while the save runs leaves the draft, so a refused save can be sent again", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(null))
      .send(SettingsMessage.ChosePreset({ bytes: 1024 ** 2 }))
      .send(SettingsMessage.SubmittedSettings())
      .keepPending(SaveSettings)
      .pipe(loaded(64 * 1024))
      .send(SettingsMessage.FailedSaveSettings({ status: 500, reason: "No" }));
    expect([s.model.mode, s.model.amount, s.model.unit]).toEqual(["limit", "1", "MiB"]);
  });

  test("a save that succeeds fills the form from the saved limit and counts it unedited", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(null))
      .send(SettingsMessage.ChosePreset({ bytes: 1024 ** 2 }))
      .send(SettingsMessage.SubmittedSettings())
      .keepPending(SaveSettings)
      .send(
        SettingsMessage.SucceededSaveSettings({
          settings: {
            downloadSpeedLimit: 1024 ** 2,
            simultaneousDownloads: 3,
            sortIntoFolders: true,
          },
        }),
      );
    expect([s.model.edited, s.model.submitted]).toEqual([false, null]);
    // Unedited again: the next result elsewhere fills it.
    s.pipe(loaded(64 * 1024));
    expect([s.model.amount, s.model.unit]).toEqual(["64", "KiB"]);
  });

  test("Back and forward during a save keep its sent draft, so the reply settles the form", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(null))
      .send(SettingsMessage.ChosePreset({ bytes: 1024 ** 2 }))
      .send(SettingsMessage.SubmittedSettings())
      .keepPending(SaveSettings);
    const restored = restoreSettings(s.model);
    expect([restored.submitted, restored.edited]).toEqual([s.model.submitted, true]);
  });

  test("a save the server refused leaves the form edited, so a refetch keeps it", () => {
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .pipe(loaded(null))
      .send(SettingsMessage.ChosePreset({ bytes: 1024 ** 2 }))
      .send(SettingsMessage.SubmittedSettings())
      .keepPending(SaveSettings)
      .send(SettingsMessage.FailedSaveSettings({ status: 500, reason: "No" }))
      .pipe(loaded(64 * 1024));
    expect([s.model.mode, s.model.amount]).toEqual(["limit", "1"]);
  });
});

describe("Speed & queue: downloads at once", () => {
  const atOnce = role("combobox", { name: "Downloads at once" });

  test("offers 1 to 9, 3 at first, and saves a choice at once without the speed limit's draft", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(summary("Each download: Off · 3 at once")).toExist());
        // A limit typed but not saved.
        yield* page.type(speed, "7");
        yield* page.change(atOnce, "5");
        yield* eventually(page.expect(Locator.text("Saved: up to 5 downloads at once.")).toExist());
        yield* page.expect(summary("Each download: Off · 5 at once")).toExist();
        yield* page.expect(speed).toHaveValue("7");
        expect(yield* savedLimit(server)).toBeNull();
      }),
    ));

  test("says why a choice was not saved, and shows the number that holds", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(summary("Each download: Off · 3 at once")).toExist());
        server.state.fail.set("/api/settings", 500);
        yield* page.change(atOnce, "9");
        yield* eventually(
          page
            .expect(
              Locator.text("Not saved. The server hit an unexpected error.", { exact: false }),
            )
            .toExist(),
        );
        server.state.fail.clear();
        yield* page.expect(atOnce).toHaveValue("3");
      }),
    ));

  test("the late failure of an earlier choice neither clears the later one nor speaks for it", () => {
    const chose = (count: number) => SettingsMessage.ChoseAtOnce({ count });
    const s = Story.start(SpeedQueueNoDeps, { showSpeed: true })
      .loaded("settings", {
        downloadSpeedLimit: null,
        simultaneousDownloads: 3,
        sortIntoFolders: true,
      })
      .send(chose(5))
      .keepPending(SaveSettings)
      .send(chose(7))
      .keepPending(SaveSettings)
      .send(SettingsMessage.FailedSaveAtOnce({ choice: 1, status: 500, reason: "No" }));
    expect([s.model.atOnce, s.model.queueNotice._tag]).toEqual([7, "Idle"]);
    s.send(SettingsMessage.SucceededSaveAtOnce({ choice: 2, count: 7 }));
    expect([s.model.atOnce, s.model.queueNotice._tag]).toEqual([null, "Done"]);
  });

  test("Show speed indicator asks the shell, which keeps the choice", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        const box = role("checkbox", { name: "Show speed indicator" });
        yield* page.expect(box).toBeChecked();
        yield* page.change(box, { checked: false });
        expect(page.root.emitted).toContainEqual(SettingsEvents.ChangedShowSpeed({ shown: false }));
      }),
    ));
});
