/**
 * What the downloads page's tests share: locators, and mounting the page or
 * the whole dashboard over the real app in memory, signed in.
 */
import { Effect, type Layer, type Scope } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, type TestHost } from "effect/ui/testing";

import { App } from "../App.ts";
import { AppRoute } from "../routes.ts";
import { PHONE } from "../shell/Panel.ts";
import { eventually, type ServerSetup, testServer } from "../testing.ts";
import { Downloads } from "./components/Downloads.ts";
import type { DownloadsView } from "./list.ts";

/** Finds by ARIA role and name. */
export const role = HtmlLocator.role;
/** A job's row, by its name. */
export const row = (name: string) => role("row", { name });
/** `locator` inside the row of `name`. */
export const inRow = (name: string, locator: Locator.Locator) => Locator.inside(row(name), locator);
/** A button, by its name. */
export const button = (name: string) => role("button", { name });
/** The add dialog's address field. */
export const address = role("textbox", { name: "Address" });
/** The add dialog's file name field. */
export const fileName = role("textbox", { name: "File name" });
/** The add dialog's tags field. */
export const tags = role("textbox", { name: "Tags (optional)" });
/** The search field. */
export const search = role("searchbox", { name: "Search downloads" });
/** The add dialog. */
export const addDialog = role("dialog", {
  name: /^(Add a download|Download video|Download file)$/,
});
/** The With selected menu button, which shows the count. */
export const withSelected = role("button", { name: /^With selected/ });
/** Opens With selected and picks `item` (Resume selected, Pause selected, Remove selected…). */
export const chooseSelected = (
  page: { readonly click: (locator: Locator.Locator) => Effect.Effect<void> },
  item: string,
) => Effect.andThen(page.click(withSelected), page.click(button(item)));
/** The question before a removal of several, by its title. */
export const removeDialog = (title: string) => role("dialog", { name: title });
/** The rows of jobs, not the head. */
export const jobRows = Locator.and(Locator.tag("tr"), Locator.attr("data-id"));
/** A row's menu button. */
export const more = (name: string) => button(`More actions for ${name}`);
/** An item of the row's open menu. */
export const menuItem = (name: string, item: string) => inRow(name, button(item));
/** A row's tick box. */
export const tick = (name: string) => role("checkbox", { name: `Select ${name}` });
/** The head's tick box. */
export const tickAll = role("checkbox", { name: "Select all shown downloads" });

/** The test server of a play. */
export type Server = ReturnType<typeof testServer>;

/** Mounts the page on a view, as the shell does. */
export const mountAt = (view: DownloadsView = "all") =>
  HtmlPlay.make(Downloads, {
    route: AppRoute.Downloads({ search: { view, sort: "added", dir: "desc" } }),
  });

/** Runs `program` with the downloads page over the real app in memory, signed in. */
export const play = <E>(
  setup: ServerSetup & {
    readonly view?: DownloadsView;
    /** A phone-sized window. */
    readonly phone?: boolean;
    readonly prepare?: (server: Server) => Promise<void>;
  },
  program: (
    server: Server,
    page: Effect.Success<ReturnType<typeof mountAt>>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.prepare) yield* Effect.promise(() => setup.prepare!(server));
      if (setup.phone) yield* TestMediaQueries.set(PHONE, true);
      const page = yield* mountAt(setup.view);
      yield* eventually(page.expect(role("heading", { level: 1 })).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The whole signed-in dashboard, for what goes through the address. */
export const mountApp = HtmlPlay.make(App, Router.props(AppRoute));

/** Runs `program` with the whole signed-in dashboard. */
export const playApp = <E>(
  setup: ServerSetup & { readonly phone?: boolean },
  program: (
    server: Server,
    page: Effect.Success<typeof mountApp>,
  ) => Effect.Effect<void, E, Layer.Success<Server["layer"]> | Scope.Scope>,
) => {
  const server = testServer(setup);
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.phone) yield* TestMediaQueries.set(PHONE, true);
      const page = yield* mountApp;
      yield* eventually(page.expect(jobRows).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** The current route, as the address says. */
export const currentRoute = Effect.map(Router.props(AppRoute), ({ route }) => route);

/** Goes to `href`, as following a link does: the harness does not follow links itself. */
export const follow = (href: string) =>
  Effect.flatMap(Router.Router, (router) => router.navigate(href));

/** Ids of the shown rows, top to bottom. */
export const order = (page: { readonly root: { readonly container: TestHost.TestNode } }) =>
  Locator.all(page.root.container, jobRows).map((node) =>
    node._tag === "Text" ? "" : (node.attrs["data-id"] ?? ""),
  );

/** How often the jobs were listed. */
export const listings = (server: Server) =>
  server.requests.filter((request) => request === "GET /api/jobs").length;
/** The text under a node of the test host. */
export const textOfNode = (node: TestHost.TestNode): string =>
  node._tag === "Text" ? node.text : node.children.map(textOfNode).join("");
