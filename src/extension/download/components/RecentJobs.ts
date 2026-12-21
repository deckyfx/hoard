import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ExtensionPage } from "../../shared/Browser.ts";
import { BUTTON, ERROR, HINT } from "../../shared/styles.ts";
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
      h.h1.class("text-xl font-bold").children("Recent downloads"),
      AsyncResult.match(h.queries.jobs, {
        onInitial: () => h.p.class("mt-4").children("Loading…"),
        onFailure: () =>
          h.p
            .class(`mt-4 ${ERROR}`)
            .attr("role", "alert")
            .children(
              Option.match(AsyncResult.error(h.queries.jobs), {
                onNone: () => "Can't list the downloads.",
                onSome: ({ reason }) => reason,
              }),
            ),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p.class(`mt-4 ${HINT}`).children("No downloads yet.")
            : h.ul.class("mt-4 divide-y divide-slate-300 dark:divide-slate-700").children(
                value.slice(0, SHOWN).map((job) =>
                  h.li
                    .key(job.id)
                    .class("flex items-center justify-between gap-3 py-2")
                    .children(
                      h.span
                        .class("min-w-0")
                        .children(
                          h.span.class("block truncate font-medium").children(jobName(job)),
                          h.span.class(`block ${HINT}`).children(STATE_LABEL[job.state]),
                        ),
                      h.button
                        .class(BUTTON)
                        .attr("type", "button")
                        .attr("aria-label", `Show ${jobName(job)}`)
                        .on("click", RecentMessage.ClickedJob({ id: job.id }))
                        .children("Show"),
                    ),
                ),
              ),
      }),
      h.button
        .class(`mt-4 ${BUTTON}`)
        .attr("type", "button")
        .on("click", RecentMessage.ClickedOpenSettings())
        .children("Settings"),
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
