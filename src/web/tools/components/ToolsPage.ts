import { Layer, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";

import type { ApiError } from "../../../domain/ApiError.ts";
import { isRunning } from "../../../domain/Job.ts";
import type { ToolId, ToolInfo } from "../../../domain/Tools.ts";
import { Notice } from "../../../ui/Notice.ts";
import { plural } from "../../downloads/list.ts";
import { ListJobs } from "../../downloads/queries/ListJobs.ts";
import { JobsApi } from "../../downloads/services/JobsApi.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, settingsLink, topBar, viewHeader } from "../../shell/Panel.ts";
import { CheckTool, RecheckEjs, RemoveUpdate, SaveEjs, UpdateTool } from "../commands.ts";
import { GetEjs } from "../queries/GetEjs.ts";
import { ListTools } from "../queries/ListTools.ts";
import { ToolsApi } from "../services/ToolsApi.ts";
import { ejsChoice } from "../views/EjsChoice.ts";
import { toolCard } from "../views/ToolCard.ts";
import { updateDialog } from "../views/UpdateDialog.ts";
import {
  EjsNotice,
  type ToolAction,
  ToolsEvents,
  ToolsMessage,
  ToolsModel,
  type ToolNotice,
} from "./model.ts";

export { ToolsEvents, ToolsMessage } from "./model.ts";

/** A failed list or query that means the sign-in is gone. */
const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut) ? ToolsMessage.LostSession() : undefined;

/**
 * What Back and forward bring back: the EJS draft, and nothing in flight or on
 * screen. A saved `working` would wait for a request that is not running, and
 * the update dialog must not reopen on its own.
 */
export const restoreTools = (model: ToolsModel): ToolsModel => ({
  ...model,
  working: [],
  notices: [],
  confirming: null,
  ejsNotice: EjsNotice.Idle(),
});

/** `notices` with `notice` as the one of its program, replacing an earlier one. */
const said = (notices: ToolsModel["notices"], notice: ToolNotice): ToolsModel["notices"] => [
  ...notices.filter((each) => each.id !== notice.id),
  notice,
];

/** `working` without `id`'s action. */
const done = (working: ToolsModel["working"], id: ToolId): ToolsModel["working"] =>
  working.filter((each) => each.id !== id);

/** `working` with `id` doing `action`. */
const doing = (
  working: ToolsModel["working"],
  id: ToolId,
  action: ToolAction,
): ToolsModel["working"] => [...done(working, id), { id, action }];

/** What a finished update says. */
const updatedText = (tool: ToolInfo, restarted: number): string => {
  const version = tool.version ?? "";
  // Deno runs only when chosen for EJS; the others are used at once.
  const now = tool.onDemand
    ? `${tool.name} ${version} is installed. Downloads that start from now on use it when it is chosen above.`
    : `${tool.name} ${version} is in use for downloads that start from now on.`;
  return restarted > 0 ? `${now} Restarted ${plural(restarted, "running download")}.` : now;
};

/** The Tools page, without its Layers, for tests: the programs Hoard runs, their versions and updates. */
export const ToolsPageNoDeps = Html.component({
  name: "Tools",
  model: ToolsModel,
  message: ToolsMessage,
  events: ToolsEvents,
  queries: {
    tools: { query: ListTools, args: () => ({}), onChange: lostSession },
    ejs: { query: GetEjs, args: () => ({}), onChange: lostSession },
    jobs: { query: ListJobs, args: () => ({}), onChange: lostSession },
  },
  restore: restoreTools,
}).make({
  init: () => ({
    working: [],
    notices: [],
    confirming: null,
    ejsDraft: null,
    ejsNotice: EjsNotice.Idle(),
  }),
  update: {
    LostSession: ($) => $.emit(ToolsEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(ToolsEvents.OpenedNavigation()),
    ClickedCheck: ($, { id }) =>
      $.model.working.some((each) => each.id === id)
        ? $.model
        : $.evolve({
            working: (working) => doing(working, id, "check"),
            notices: (notices) => notices.filter((each) => each.id !== id),
          }).run(CheckTool.make({ id })),
    SucceededCheck: ($, { tool }) => $.evolve({ working: (working) => done(working, tool.id) }),
    FailedCheck: ($, { id, status, reason }) =>
      status === 401
        ? $.emit(ToolsEvents.LostSession())
        : $.evolve({
            working: (working) => done(working, id),
            notices: (notices) => said(notices, { id, tone: "danger", text: reason }),
          }),
    ClickedUpdate: ($, { id, version }) => {
      if ($.model.working.some((each) => each.id === id)) return $.model;
      // An install has no running download to warn about: nothing uses Deno before it is there.
      if (version === null) {
        return $.evolve({
          working: (working) => doing(working, id, "update"),
          notices: (notices) => notices.filter((each) => each.id !== id),
        }).run(UpdateTool.make({ id, version: null, restartRunning: false }));
      }
      return $.evolve({ confirming: () => ({ id, version, restart: false }) });
    },
    ToggledRestart: ($) =>
      $.model.confirming === null
        ? $.model
        : $.evolve({
            confirming: (confirming) =>
              confirming === null ? null : { ...confirming, restart: !confirming.restart },
          }),
    ClosedUpdateDialog: ($) =>
      $.model.confirming === null ? $.model : $.evolve({ confirming: () => null }),
    ConfirmedUpdate: ($) => {
      const confirming = $.model.confirming;
      if (confirming === null) return $.model;
      const { id, version, restart } = confirming;
      return $.evolve({
        confirming: () => null,
        working: (working) => doing(working, id, "update"),
        notices: (notices) => notices.filter((each) => each.id !== id),
      }).run(UpdateTool.make({ id, version, restartRunning: restart }));
    },
    SucceededUpdate: ($, { id, updated }) =>
      $.evolve({
        working: (working) => done(working, id),
        notices: (notices) =>
          said(notices, {
            id,
            tone: "success",
            text: updatedText(updated.tool, updated.restarted),
          }),
      }),
    FailedUpdate: ($, { id, status, reason }) =>
      status === 401
        ? $.emit(ToolsEvents.LostSession())
        : $.evolve({
            working: (working) => done(working, id),
            notices: (notices) => said(notices, { id, tone: "danger", text: reason }),
          }),
    ClickedRemoveUpdate: ($, { id }) =>
      $.model.working.some((each) => each.id === id)
        ? $.model
        : $.evolve({
            working: (working) => doing(working, id, "remove"),
            notices: (notices) => notices.filter((each) => each.id !== id),
          }).run(RemoveUpdate.make({ id })),
    SucceededRemoveUpdate: ($, { tool }) =>
      $.evolve({
        working: (working) => done(working, tool.id),
        notices: (notices) =>
          said(notices, {
            id: tool.id,
            tone: "success",
            text: tool.onDemand
              ? `Removed ${tool.name}. YouTube's challenge code runs in QuickJS-NG.`
              : `Using the image's ${tool.name} again, for downloads that start from now on.`,
          }),
        // Removing Deno puts the saved choice back on QuickJS-NG.
        ejsDraft: (draft) => (tool.onDemand && draft === "deno" ? null : draft),
      }),
    FailedRemoveUpdate: ($, { id, status, reason }) =>
      status === 401
        ? $.emit(ToolsEvents.LostSession())
        : $.evolve({
            working: (working) => done(working, id),
            notices: (notices) => said(notices, { id, tone: "danger", text: reason }),
          }),
    ClickedRetryEjs: ($) => $.run(RecheckEjs.make()),
    ChoseEjs: ($, { engine }) => $.evolve({ ejsDraft: engine, ejsNotice: () => EjsNotice.Idle() }),
    SubmittedEjs: ($) =>
      $.model.ejsDraft === null
        ? $.model
        : $.evolve({ ejsNotice: () => EjsNotice.Idle() }).run(
            SaveEjs.make({ engine: $.model.ejsDraft }),
          ),
    SucceededSaveEjs: ($, { setting }) =>
      $.evolve({
        ejsDraft: (draft) => (draft === setting.engine ? null : draft),
        ejsNotice: () =>
          EjsNotice.Done({
            text: `Saved: ${setting.engine === "deno" ? "Deno" : "QuickJS-NG"}. Downloads take it as they start.`,
          }),
      }),
    FailedSaveEjs: ($, { status, reason }) =>
      status === 401
        ? $.emit(ToolsEvents.LostSession())
        : $.evolve({ ejsNotice: () => EjsNotice.Refused({ reason }) }),
  },
  head: () => [Head.title("Tools")],
  view: (h, model) => {
    const tools = AsyncResult.value(h.queries.tools);
    const all = Option.getOrElse(tools, () => []);
    const saved = Option.match(AsyncResult.value(h.queries.ejs), {
      onNone: () => undefined,
      onSome: (setting) => setting.engine,
    });
    // Without a saved choice the card cannot be used, so it says why.
    const ejsProblem =
      saved === undefined && AsyncResult.isFailure(h.queries.ejs)
        ? Option.match(AsyncResult.error(h.queries.ejs), {
            onNone: () => "Can't read the saved choice.",
            onSome: ({ reason }) => reason,
          })
        : null;
    // Each keeps the programs it started with. Plain files are left out: aria2 uses none of
    // the programs updated here, so they are not restarted either. So are those of unknown
    // kind: they are being looked up, and their download starts with the new version.
    // `null` while the list is not known, which is not the same as none.
    const running = Option.match(AsyncResult.value(h.queries.jobs), {
      onNone: () => null,
      onSome: (jobs) => jobs.filter((job) => isRunning(job.state) && job.engine === "ytdlp").length,
    });
    const confirming = model.confirming;
    const updating =
      confirming === null ? undefined : all.find((tool) => tool.id === confirming.id);
    const deno = all.find((tool) => tool.id === "deno");
    const cardOf = (tool: ToolInfo) =>
      toolCard(h, tool, {
        action: model.working.find((each) => each.id === tool.id)?.action ?? null,
        notice: model.notices.find((each) => each.id === tool.id) ?? null,
      });
    return panel(
      h,
      topBar(h, ToolsMessage.ClickedOpenNavigation(), settingsLink(h)),
      viewHeader(h, "Tools", "The programs Hoard runs downloads with, and their updates."),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Tools", tabindex: "0" })
        .children(
          Option.match(tools, {
            onNone: () =>
              AsyncResult.isFailure(h.queries.tools)
                ? h.div.class("p-4").children(
                    Notice(h, "danger", { announce: true }).children(
                      Option.match(AsyncResult.error(h.queries.tools), {
                        onNone: () => "Can't list the tools.",
                        onSome: ({ reason }) => reason,
                      }),
                    ),
                  )
                : h.div.class("px-5").children(waiting(h, "Loading tools…")),
            // The EJS choice sits between the two EJS engines' cards.
            onSome: (list) =>
              h.div.class("settings-grid").children(
                list.flatMap((tool) =>
                  tool.id === "deno"
                    ? [
                        ejsChoice(h, model, {
                          saved,
                          denoReady: deno?.installed === true && deno.status === "ok",
                          saving: h.isRunning(SaveEjs),
                          problem: ejsProblem,
                          retrying: h.isRunning(RecheckEjs),
                        }),
                        cardOf(tool),
                      ]
                    : [cardOf(tool)],
                ),
              ),
          }),
        ),
      updateDialog(h, confirming, updating?.name ?? null, running),
    );
  },
});

/** The Tools page with its Layers. The root provides the Eden client. */
export const ToolsPage = ToolsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListTools.layer,
      GetEjs.layer,
      CheckTool.layer,
      UpdateTool.layer,
      RemoveUpdate.layer,
      SaveEjs.layer,
      RecheckEjs.layer,
    ).pipe(
      Layer.provide(ToolsApi.layer),
      Layer.merge(ListJobs.layer.pipe(Layer.provide(JobsApi.layer))),
    ),
  ),
);
