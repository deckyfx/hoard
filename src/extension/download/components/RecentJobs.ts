import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ExtensionPage } from "../../shared/Browser.ts";
import { button } from "../../../ui/IconButton.ts";
import { brandMark, STATE_BADGE, STATE_TONE, waiting } from "../../shared/parts.ts";
import { FAILURE, HINT } from "../../shared/styles.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { OpenSettings } from "./ConfirmDownload.ts";
import { jobName, STATE_LABEL } from "./JobProgress.ts";

/** How many jobs the list shows. */
const SHOWN = 10;

/** Facts the list reacts to. */
export const RecentMessage = UiSchema.TaggedEnum({
  ClickedJob: { id: Schema.String },
  ShownJob: { id: Schema.String },
  ClickedOpenSettings: {},
});

/** Puts the job in the window's address, so a refresh stays on it. */
export class ShowJob extends Command.Service<ShowJob>()("extension/ShowJob", {
  args: { id: Schema.String },
  success: RecentMessage,
}) {
  /** Runs over {@link ExtensionPage}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const page = yield* ExtensionPage;
      return ({ id }) => page.showsJob(id).pipe(Effect.as(RecentMessage.ShownJob({ id })));
    }),
  );
}

/** What the list tells its parent. */
export const RecentEvents = UiSchema.TaggedEnum({ Picked: { id: Schema.String } });

/** The latest jobs, without their Layers, for tests. */
export const RecentJobsNoDeps = Html.component({
  name: "RecentJobs",
  model: Schema.Struct({}),
  message: RecentMessage,
  events: RecentEvents,
  queries: {
    jobs: { query: ListJobs, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedJob: ($, { id }) => $.run(ShowJob.make({ id })),
    ShownJob: ($, { id }) => $.emit(RecentEvents.Picked({ id })),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
  },
  view: (h) =>
    h.section.children(
      h.div.class("flex items-center gap-3").children(
        brandMark(h),
        h.h1
          .class("min-w-0 flex-1 text-lg font-semibold tracking-tight")
          .children("Recent downloads"),
        button(h, {
          kind: "text",
          label: "Settings",
          onClick: RecentMessage.ClickedOpenSettings(),
        }),
      ),
      AsyncResult.match(h.queries.jobs, {
        onInitial: () => waiting(h, "Loading…"),
        onFailure: () =>
          h.p
            .class(`mt-5 ${FAILURE}`)
            .attr("role", "alert")
            .children(
              Option.match(AsyncResult.error(h.queries.jobs), {
                onNone: () => "Can't list the downloads.",
                onSome: ({ reason }) => reason,
              }),
            ),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.div
                .class("mt-10 flex flex-col items-center gap-3 text-center")
                .children(
                  brandMark(h, "size-12 opacity-60 grayscale"),
                  h.p.class("font-medium").children("No downloads yet."),
                  h.p.class(HINT).children("Right-click a link and choose Download with Hoard."),
                )
            : h.ul
                .class(
                  "mt-5 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900",
                )
                .children(
                  value.slice(0, SHOWN).map((job) =>
                    h.li
                      .key(job.id)
                      .class("flex items-center justify-between gap-3 px-4 py-3")
                      .children(
                        h.span
                          .class("min-w-0 space-y-1")
                          .children(
                            h.span
                              .class("block truncate font-mono text-sm font-medium")
                              .attr("title", jobName(job))
                              .children(jobName(job)),
                            h.span
                              .class(`${STATE_BADGE} ${STATE_TONE[job.state]}`)
                              .children(STATE_LABEL[job.state]),
                          ),
                        button(h, {
                          kind: "icon",
                          // Per job: the tooltip id is derived from the key, and every row has one.
                          key: `show:${job.id}`,
                          label: `Show ${jobName(job)}`,
                          icon: "details",
                          onClick: RecentMessage.ClickedJob({ id: job.id }),
                        }),
                      ),
                  ),
                ),
      }),
    ),
});

/** The toolbar's view: reopen a recent job. */
export const RecentJobs = RecentJobsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListJobs.layer.pipe(Layer.provide(JobsApi.layer)),
      OpenSettings.layer,
      ShowJob.layer,
    ),
  ),
);
