/** The Unfinished view as the queue: its order, moving waiting downloads, and what the other views offer. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { eventually, job } from "../../testing.ts";
import {
  button,
  currentRoute,
  follow,
  inRow,
  menuItem,
  more,
  order,
  playApp,
  role,
} from "../testing.ts";
import { QUEUE_DRAG } from "../views/Row.ts";

/** Newest first, as the server lists them; the queue runs c, a, b. */
const QUEUE = [
  job({ id: "stopped", state: "paused", queuePosition: 1 }),
  job({ id: "b", queuePosition: 5 }),
  job({ id: "a", queuePosition: 4 }),
  job({ id: "c", queuePosition: 3 }),
  job({ id: "running", state: "downloading", queuePosition: 2 }),
  job({ id: "ready", state: "done", queuePosition: 1 }),
].map((one) => ({ ...one, fileName: `${one.id}.bin` }));

const setup = { jobs: QUEUE, url: "/?view=unfinished" };
const name = (id: string) => `${id}.bin`;
/** The number in a row's Queue cell. */
const place = (id: string) => inRow(name(id), Locator.className("queue-number"));
/** The rows in this order, once a move is through. */
const rows = (page: Parameters<typeof order>[0], ids: ReadonlyArray<string>) =>
  eventually(Effect.sync(() => expect(order(page)).toEqual([...ids])));

describe("Downloads: the queue", () => {
  test("Unfinished opens in queue order: running, waiting with their numbers, then paused", () =>
    playApp(setup, (_, page) =>
      Effect.gen(function* () {
        expect(order(page)).toEqual(["running", "c", "a", "b", "stopped"]);
        for (const [id, number] of [
          ["c", "1"],
          ["a", "2"],
          ["b", "3"],
        ] as const) {
          yield* page.expect(place(id)).toHaveText(number);
        }
        yield* page.expect(place("running")).toBeAbsent();
        yield* page
          .expect(role("columnheader", { name: "Queue" }))
          .toHaveAttribute("aria-sort", "ascending");
      }),
    ));

  test("the menu moves a waiting download to the top, up and down, and says where it is", () =>
    playApp(setup, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(more(name("b")));
        yield* page.expect(menuItem(name("b"), "Move down")).toBeDisabled();
        yield* page.click(menuItem(name("b"), "Move to top"));
        yield* rows(page, ["running", "b", "c", "a", "stopped"]);
        yield* eventually(
          page.expect(Locator.text("Moved b.bin to number 1 of 3 in the queue.")).toExist(),
        );
        expect(server.requests).toContain("POST /api/jobs/b/move");

        yield* page.click(more(name("b")));
        yield* page.expect(menuItem(name("b"), "Move to top")).toBeDisabled();
        yield* page.expect(menuItem(name("b"), "Move up")).toBeDisabled();
        yield* page.click(menuItem(name("b"), "Move down"));
        yield* rows(page, ["running", "c", "b", "a", "stopped"]);
        yield* page.click(more(name("a")));
        yield* page.click(menuItem(name("a"), "Move up"));
        yield* rows(page, ["running", "c", "a", "b", "stopped"]);
      }),
    ));

  test("a drop takes the place of the row it lands on, from above and from below", () =>
    playApp(setup, (_, page) =>
      Effect.gen(function* () {
        const drop = (id: string, over: string) =>
          page.drop(role("row", { name: name(over) }), { data: { [QUEUE_DRAG]: id } });
        yield* drop("b", "c");
        yield* rows(page, ["running", "b", "c", "a", "stopped"]);
        yield* drop("b", "a");
        yield* rows(page, ["running", "c", "a", "b", "stopped"]);
      }),
    ));

  test("says the place it has by then, when another one left the queue before the move", () =>
    playApp(setup, (server, page) =>
      Effect.gen(function* () {
        yield* page.click(more(name("b")));
        // Elsewhere, unseen here until the list is read again.
        yield* Effect.promise(() => server.controlJob("c", "pause"));
        yield* page.click(menuItem(name("b"), "Move up"));
        yield* eventually(
          page.expect(Locator.text("Moved b.bin to number 1 of 2 in the queue.")).toExist(),
        );
      }),
    ));

  test("moves made just before leaving the page still reach the server, in order", () =>
    playApp(setup, (server, page) =>
      Effect.gen(function* () {
        // The first is still on its way when the second is made and the page is left.
        server.state.slow.set("/api/jobs/b/move", 200);
        yield* page.click(more(name("b")));
        yield* page.click(menuItem(name("b"), "Move to top"));
        yield* page.click(more(name("a")));
        yield* page.click(menuItem(name("a"), "Move to top"));
        yield* follow("/keys");
        const moves = () => server.requests.filter((request) => request.endsWith("/move"));
        expect(moves()).toEqual([]);
        yield* eventually(
          Effect.sync(() =>
            expect(moves()).toEqual(["POST /api/jobs/b/move", "POST /api/jobs/a/move"]),
          ),
        );
        yield* follow("/?view=unfinished");
        yield* rows(page, ["running", "a", "b", "c", "stopped"]);
      }),
    ));

  test("only waiting downloads move", () =>
    playApp(setup, (_, page) =>
      Effect.gen(function* () {
        for (const id of ["running", "stopped"]) {
          yield* page.click(more(name(id)));
          yield* page.expect(menuItem(name(id), "Move to top")).toBeAbsent();
          yield* page.expect(inRow(name(id), Locator.className("queue-handle"))).toBeAbsent();
        }
      }),
    ));

  test("a move the server refuses puts the row back and says why", () =>
    playApp(setup, (server, page) =>
      Effect.gen(function* () {
        server.state.fail.set("/api/jobs/b/move", 500);
        yield* page.click(more(name("b")));
        yield* page.click(menuItem(name("b"), "Move to top"));
        yield* eventually(page.expect(role("alert")).toExist());
        server.state.fail.clear();
        yield* rows(page, ["running", "c", "a", "b", "stopped"]);
      }),
    ));

  test("sorted by another column nothing drags and only Move to top is left, until Queue is pressed", () =>
    playApp(setup, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(button("Name"));
        yield* rows(page, ["a", "b", "c", "running", "stopped"]);
        // The numbers stay: they say what starts next.
        yield* page.expect(place("a")).toHaveText("2");
        yield* page.expect(Locator.className("queue-handle")).toBeAbsent();
        yield* page.click(more(name("a")));
        yield* page.expect(menuItem(name("a"), "Move to top")).toExist();
        yield* page.expect(menuItem(name("a"), "Move up")).toBeAbsent();
        yield* page.click(button("Queue"));
        yield* rows(page, ["running", "c", "a", "b", "stopped"]);
        yield* page.expect(Locator.text("In queue order.")).toExist();
        // Its own order is not in the address.
        const route = yield* currentRoute;
        expect(route._tag === "Downloads" && route.search).toEqual({
          view: "unfinished",
          dir: "desc",
        });
      }),
    ));

  test("All stays newest first without the Queue column, and offers Move to top", () =>
    playApp({ jobs: QUEUE, url: "/" }, (server, page) =>
      Effect.gen(function* () {
        yield* page.expect(role("columnheader", { name: "Queue" })).toBeAbsent();
        yield* page.click(more(name("b")));
        yield* page.expect(menuItem(name("b"), "Move up")).toBeAbsent();
        yield* page.click(menuItem(name("b"), "Move to top"));
        yield* eventually(
          Effect.sync(() => expect(server.requests).toContain("POST /api/jobs/b/move")),
        );
        yield* follow("/?view=unfinished");
        yield* rows(page, ["running", "b", "c", "a", "stopped"]);
      }),
    ));

  test("on a phone the Sort menu offers the queue's order in Unfinished only, without a direction", () =>
    playApp({ ...setup, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(button("Sort: Queue order"));
        yield* page
          .expect(role("menuitemradio", { name: "Queue order" }))
          .toHaveAttribute("aria-checked", "true");
        yield* page.expect(role("menuitemradio", { name: "Descending" })).toBeAbsent();
        yield* page.expect(inRow(name("a"), Locator.className("queue-place"))).toExist();
        yield* page.click(role("menuitemradio", { name: "Name" }));
        yield* rows(page, ["a", "b", "c", "running", "stopped"]);
      }),
    ));
});
