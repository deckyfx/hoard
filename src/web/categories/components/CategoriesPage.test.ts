import { describe, expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import type { Category } from "../../../domain/Category.ts";
import { EVERY_STATE, eventually, type ServerSetup, testServer } from "../../testing.ts";
import { SaveSettings } from "../../settings/commands.ts";
import { fieldsOf, NEW_DRAFT } from "../draft.ts";
import { afterDelete } from "../views/DeleteDialog.ts";
import { CategoriesMessage, CategoriesPage, CategoriesPageNoDeps } from "./CategoriesPage.ts";

const role = HtmlLocator.role;
const button = (name: string) => role("button", { name });
const field = (name: string) => role("textbox", { name });
const sort = role("switch", { name: "Sort downloads into folders" });
const row = (name: string) => role("row", { name: new RegExp(`^${name} `) });
const dialog = (name: string) => role("dialog", { name });

type Server = ReturnType<typeof testServer>;
const mount = HtmlPlay.make(CategoriesPage, {});

/** Runs `program` with the page over the real app in memory, signed in, once it has its list. */
const play = <E>(
  setup: ServerSetup,
  program: (
    server: Server,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      const page = yield* mount;
      yield* eventually(page.expect(button("Edit Video")).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** What the server holds now. */
const stored = (server: Server) =>
  Effect.promise(async (): Promise<ReadonlyArray<Category>> => {
    const headers = { cookie: server.state.cookie ?? "" };
    return (
      await server.app.handle(new Request("http://hoard.test/api/categories", { headers }))
    ).json();
  });

describe("Categories page", () => {
  test("makes one, whose folder follows its name, and changes it", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(button("New category"));
        yield* page.expect(dialog("New category")).toExist();
        yield* page.type(field("Name"), "Comics");
        yield* page.expect(field("Folder")).toHaveValue("Comics");
        yield* page.type(field("File extensions"), ".CBZ, *.cbr");
        yield* page.click(role("radio", { name: "Book" }));
        yield* page.click(button("Create category"));
        yield* eventually(page.expect(role("status")).toHaveText("Created Comics."));
        yield* page.expect(dialog("New category")).toBeAbsent();
        yield* eventually(page.expect(button("Edit Comics")).toExist());
        yield* page.expect(Locator.text("cbz, cbr")).toExist();

        yield* page.click(button("Edit Comics"));
        yield* page.expect(dialog("Edit Comics")).toExist();
        yield* page.type(field("Name"), "Manga");
        // One that is there keeps its folder.
        yield* page.expect(field("Folder")).toHaveValue("Comics");
        yield* page.click(button("Save changes"));
        yield* eventually(page.expect(button("Edit Manga")).toExist());
        expect((yield* stored(server)).at(-2)).toMatchObject({
          name: "Manga",
          icon: "book",
          extensions: ["cbz", "cbr"],
          folder: "Comics",
        });
      }),
    ));

  test("says what is wrong by the field, before asking the server; typing takes it away", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(button("New category"));
        yield* page.focus(field("Name"));
        yield* page.blur(field("Name"));
        const empty = Locator.text("Give it a name");
        yield* page.expect(empty).toBeAbsent();
        yield* page.click(button("Create category"));
        yield* page.expect(empty).toExist();
        yield* page.type(field("Name"), "Films");
        yield* page.expect(empty).toBeAbsent();
        yield* page.type(field("File extensions"), "mkv");
        yield* page.focus(field("File extensions"));
        yield* page.blur(field("File extensions"));
        yield* page.expect(Locator.text("mkv belongs to Video")).toExist();
        yield* page.expect(field("File extensions")).toHaveAttribute("aria-invalid", "true");
        expect(server.requests).not.toContain("POST /api/categories");
      }),
    ));

  test("what the server refuses shows in the dialog, which stays open", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        server.state.refuse.set("/api/categories/video", {
          error: "CategoryRefused",
          detail: "mkv belongs to Films",
        });
        yield* page.click(button("Edit Video"));
        yield* page.click(button("Save changes"));
        yield* eventually(
          page
            .expect(Locator.inside(dialog("Edit Video"), role("status")))
            .toHaveText("mkv belongs to Films."),
        );
      }),
    ));

  test("Other has no extensions to type, and a built-in one no Delete", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.expect(button("Delete Video")).toBeAbsent();
        yield* page.expect(row("Other")).toExist();
        yield* page.click(button("Edit Other"));
        yield* page.expect(field("File extensions")).toBeAbsent();
        yield* page.expect(field("Folder")).toHaveValue("Other");
      }),
    ));

  test("deletes one after a question", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(button("New category"));
        yield* page.type(field("Name"), "Comics");
        yield* page.click(button("Create category"));
        yield* eventually(page.expect(button("Delete Comics")).toExist());
        yield* page.click(button("Delete Comics"));
        yield* page.click(button("Keep category"));
        expect(yield* stored(server)).toHaveLength(8);
        yield* page.click(button("Delete Comics"));
        yield* page.click(Locator.inside(dialog("Delete Comics?"), button("Delete category")));
        yield* eventually(page.expect(button("Edit Comics")).toBeAbsent());
        expect(yield* stored(server)).toHaveLength(7);
      }),
    ));

  test("sorting into folders is on, and is saved as it is turned", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(sort).toBeChecked());
        yield* page.click(sort);
        yield* eventually(
          page
            .expect(role("status"))
            .toHaveText("Saved: new downloads go to the download folder itself."),
        );
        yield* page.expect(sort).toBeChecked(false);
      }),
    ));

  test("only the reply to the last turn of the switch counts", () => {
    const s = Story.start(CategoriesPageNoDeps, {})
      .keepPending("categories")
      .keepPending("settings")
      .keepPending("jobs")
      .send(CategoriesMessage.ToggledSort({ on: false }))
      .keepPending(SaveSettings)
      .send(CategoriesMessage.ToggledSort({ on: true }))
      .keepPending(SaveSettings)
      .send(CategoriesMessage.SucceededSaveSort({ choice: 1, on: false }));
    expect(s.model.sort).toBe(true);
    s.send(CategoriesMessage.FailedSaveSort({ choice: 2, status: 500, reason: "Down." }));
    expect(s.model.sort).toBeNull();
    expect(s.model.notice).toEqual({ _tag: "Refused", reason: "Down." });
  });

  test("what fails outside the dialog is not said in it", () => {
    const s = Story.start(CategoriesPageNoDeps, {})
      .keepPending("categories")
      .keepPending("settings")
      .keepPending("jobs")
      .send(CategoriesMessage.ClickedNew())
      .send(CategoriesMessage.FailedDeleteCategory({ status: 500, reason: "Down." }));
    expect(s.model.refusal).toBeNull();
    expect(s.model.notice).toEqual({ _tag: "Refused", reason: "Down." });
    s.send(CategoriesMessage.FailedSaveCategory({ status: 409, reason: "Taken." }));
    expect(s.model.refusal).toBe("Taken.");
    s.send(CategoriesMessage.ClosedDialog());
    expect(s.model.refusal).toBeNull();
    expect(s.model.notice).toEqual({ _tag: "Refused", reason: "Down." });
  });

  test("in words: what a delete leaves, and a folder that was emptied stays empty", () => {
    expect(afterDelete(0)).toBe("No download is in it.");
    expect(afterDelete(1)).toStartWith("Its 1 download moves to Other in the list.");
    expect(afterDelete(3)).toStartWith("Its 3 downloads move to Other in the list.");
    expect(fieldsOf({ ...NEW_DRAFT, name: "A", folder: "" }).folder).toBe("");
  });
});
