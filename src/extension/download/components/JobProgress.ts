import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { isFinished, type Job, type JobState } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { meter, percentOf } from "../../../ui/Meter.ts";
import { Notice } from "../../../ui/Notice.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { ExtensionPage, FeatureStore } from "../../shared/Browser.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { formatBytes, formatEta, formatSpeed } from "../../shared/format.ts";
import {
  REMOVED_TONE,
  STATE_BADGE,
  STATE_TONE,
  waiting,
  windowHeader,
} from "../../shared/parts.ts";
import { WatchJob } from "../queries/WatchJob.ts";
import { jobName } from "../services/jobName.ts";
import { JobsApi } from "../services/JobsApi.ts";
import type { Following } from "../services/watchJob.ts";
import { progressTitle } from "../titles.ts";

/** How each state reads to the user. */
export const STATE_LABEL: Readonly<Record<JobState, string>> = {
  queued: "Queued",
  resolving: "Resolving",
  downloading: "Downloading",
  "post-processing": "Processing",
  done: "Done",
  failed: "Failed",
  paused: "Paused",
};

const Action = Schema.Literals(["pause", "resume", "remove"]);

/** Facts the progress step reacts to. */
export const ProgressMessage = UiSchema.TaggedEnum({
  ClickedControl: { action: Action },
  ClickedOpenDashboard: {},
  SucceededControlJob: {},
  FailedControlJob: { reason: Schema.String },
  /** The watched job ended, well or not. */
  FinishedJob: { name: Schema.String, done: Schema.Boolean },
  CompletedAfterFinish: {},
});

/**
 * Pauses, resumes or removes a job. Removing stops an unfinished job and
 * deletes its partial files; this window never deletes a finished file. The
 * watched job shows the outcome.
 */
export class ControlJob extends Command.Service<ControlJob>()("extension/ControlJob", {
  args: { id: Schema.String, action: Action },
  success: ProgressMessage,
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, action }) =>
        (action === "remove"
          ? Effect.asVoid(api.remove(id))
          : Effect.asVoid(api.control(id, action))
        ).pipe(
          Effect.match({
            onSuccess: () => ProgressMessage.SucceededControlJob(),
            onFailure: ({ reason }) => ProgressMessage.FailedControlJob({ reason }),
          }),
        );
    }),
  );
}

/** How long "Done" stays to be read before the window closes. */
const READ_DONE = "3 seconds";

/** What this browser is set to do once a download ended: say so, and close its window. */
export class AfterFinish extends Command.Service<AfterFinish>()("extension/AfterFinish", {
  args: {
    name: Schema.String,
    done: Schema.Boolean,
    /** Something in the window is still to be read. */
    stay: Schema.Boolean,
  },
  success: ProgressMessage,
}) {
  /** Runs over the settings and {@link ExtensionPage}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const features = yield* FeatureStore;
      const page = yield* ExtensionPage;
      return ({ name, done, stay }) =>
        Effect.gen(function* () {
          const { closeWhenDone, notify } = yield* features.load;
          if (notify) {
            yield* Effect.ignore(page.notify(done ? "Download finished" : "Download failed", name));
          }
          if (!closeWhenDone || !done || stay) return;
          yield* Effect.sleep(READ_DONE);
          yield* page.close;
        }).pipe(Effect.ignore, Effect.as(ProgressMessage.CompletedAfterFinish()));
    }),
  );
}

/** A button for each change the job's state allows. */
const controls = (h: Html.H<typeof ProgressMessage.Type>, job: Job, busy: boolean) =>
  // A finished job has nothing to change, so it shows no empty row.
  isFinished(job.state)
    ? null
    : h.div.class("flex flex-wrap gap-2 pt-1").children(
        job.state === "paused"
          ? button(h, {
              kind: "icon",
              key: "resume",
              label: "Resume",
              icon: "resume",
              tone: "primary",
              disabled: busy,
              onClick: ProgressMessage.ClickedControl({ action: "resume" }),
            })
          : button(h, {
              kind: "icon",
              key: "pause",
              label: "Pause",
              icon: "pause",
              disabled: busy,
              onClick: ProgressMessage.ClickedControl({ action: "pause" }),
            }),
        button(h, {
          kind: "icon",
          key: "remove",
          label: "Remove",
          icon: "remove",
          tone: "danger",
          disabled: busy,
          onClick: ProgressMessage.ClickedControl({ action: "remove" }),
        }),
      );

/** Name, state, bar and numbers of one job. */
const details = (
  h: Html.H<typeof ProgressMessage.Type>,
  { job, polling }: typeof Following.Type,
  reconnecting: boolean,
  busy: boolean,
) => {
  const { sizeBytes, doneBytes, speedBps, state } = job;
  const moving = state === "downloading";
  const percent = percentOf(job);
  const eta = moving ? formatEta(sizeBytes, doneBytes, speedBps) : null;

  return h.div
    .class(`${CARD} mt-5 space-y-4 p-4`)
    .children(
      h.p
        .class("font-mono text-[0.9375rem] leading-snug font-medium break-all")
        .children(jobName(job)),
      h.p
        .class("flex items-center justify-between gap-4")
        .children(
          h.span
            .class(`${STATE_BADGE} ${STATE_TONE[state]}`)
            .attr("role", "status")
            .children(STATE_LABEL[state]),
          percent === null
            ? null
            : h.span.class("text-2xl font-semibold tabular-nums").children(`${percent}%`),
        ),
      meter(h, { label: "Download progress", percent, state }),
      h.p
        .class(`flex flex-wrap justify-between gap-x-4 tabular-nums ${HINT}`)
        .children(
          h.span.children(
            sizeBytes === null
              ? formatBytes(doneBytes)
              : `${formatBytes(doneBytes)} of ${formatBytes(sizeBytes)}`,
          ),
          moving
            ? h.span.children(
                eta === null ? formatSpeed(speedBps) : `${formatSpeed(speedBps)}, ${eta} left`,
              )
            : null,
        ),
      job.error === null ? null : Notice(h, "danger", { announce: true }).children(job.error),
      reconnecting
        ? h.p.class(HINT).children("Can't reach the server. Trying again…")
        : polling === null || isFinished(state)
          ? null
          : h.p.class(HINT).children(`Updating every second. ${polling}.`),
      controls(h, job, busy),
    );
};

/**
 * A job that is gone from the server: not an error, and nothing more will
 * happen here. `job` is the job as last seen, when the window saw it.
 */
const removed = (h: Html.H<typeof ProgressMessage.Type>, job: Job | null) =>
  h.div
    .class(`${CARD} mt-5 space-y-2 p-4`)
    .children(
      job === null
        ? null
        : h.p.class("font-mono text-[0.9375rem] font-medium break-all").children(jobName(job)),
      h.p.class(`${STATE_BADGE} ${REMOVED_TONE}`).attr("role", "status").children("Removed"),
      h.p
        .class(HINT)
        .children(
          "This download was removed from Hoard. Nothing more will happen here; you can close this window.",
        ),
    );

/** Step 2, without its Layers, for tests. */
export const JobProgressNoDeps = Html.component({
  name: "JobProgress",
  props: Schema.Struct({
    id: Schema.String,
    /** What went wrong beside the download itself, such as a subtitle file. */
    notice: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** How it ended, as last seen: acted on once, however often the server says so. */
    ended: Schema.NullOr(Schema.Literals(["done", "failed"])),
  }),
  message: ProgressMessage,
  queries: {
    watch: {
      query: WatchJob,
      args: ({ props }) => ({ id: props.id }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) &&
        result.value._tag !== "Removed" &&
        isFinished(result.value.job.state)
          ? ProgressMessage.FinishedJob({
              name: jobName(result.value.job),
              done: result.value.job.state === "done",
            })
          : undefined,
    },
  },
}).make({
  init: () => ({ error: null, ended: null }),
  update: {
    ClickedControl: ($, { action }) =>
      $.evolve({ error: null }).run(ControlJob.make({ id: $.props.id, action })),
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    SucceededControlJob: ($) => $.model,
    FinishedJob: ($, { name, done }) => {
      const ended = done ? "done" : "failed";
      return $.model.ended === ended
        ? $.model
        : $.evolve({ ended }).run(AfterFinish.make({ name, done, stay: $.props.notice !== null }));
    },
    CompletedAfterFinish: ($) => $.model,
    FailedControlJob: ($, { reason }) => $.evolve({ error: reason }),
  },
  head: ($) => [
    Head.title(
      progressTitle(
        AsyncResult.isSuccess($.queries.watch) ? $.queries.watch.value : null,
        AsyncResult.isFailure($.queries.watch),
      ),
    ),
  ],
  view: (h, model) =>
    h.section.children(
      windowHeader(h, "Hoard download", ProgressMessage.ClickedOpenDashboard()),
      AsyncResult.match(h.queries.watch, {
        onInitial: () => waiting(h, "Connecting…"),
        onFailure: () =>
          Notice(h, "danger", { announce: true, className: "mt-5" }).children(
            Option.match(AsyncResult.error(h.queries.watch), {
              onNone: () => "Lost track of this job.",
              onSome: ({ reason }) => reason,
            }),
          ),
        onSuccess: ({ value, waiting }) =>
          value._tag === "Removed"
            ? removed(h, value.job)
            : details(h, value, waiting, h.isRunning(ControlJob)),
      }),
      h.props.notice === null
        ? null
        : Notice(h, "warning", { announce: true, className: "mt-3" }).children(h.props.notice),
      model.error === null
        ? null
        : Notice(h, "danger", { announce: true, className: "mt-3" }).children(model.error),
    ),
});

/** Step 2: follow and control one job. Entry modules provide the platform. */
export const JobProgress = JobProgressNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(WatchJob.layer, ControlJob.layer, AfterFinish.layer, OpenDashboard.layer).pipe(
      Layer.provide(JobsApi.layer),
    ),
  ),
);
