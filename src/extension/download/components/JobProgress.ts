import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { isFinished, type Job, type JobState } from "../../../domain/Job.ts";
import { formatBytes, formatEta, formatSpeed } from "../../shared/format.ts";
import { button } from "../../../ui/IconButton.ts";
import { pageHeading, STATE_BADGE, STATE_TONE, waiting } from "../../shared/parts.ts";
import { CARD, FAILURE, HINT } from "../../shared/styles.ts";
import { WatchJob } from "../queries/WatchJob.ts";
import { JobsApi } from "../services/JobsApi.ts";
import type { Watched } from "../services/watchJob.ts";

/** How each state reads to the user. */
export const STATE_LABEL: Readonly<Record<JobState, string>> = {
  queued: "Queued",
  resolving: "Resolving",
  downloading: "Downloading",
  "post-processing": "Processing",
  done: "Done",
  failed: "Failed",
  paused: "Paused",
  cancelled: "Cancelled",
};

const Action = Schema.Literals(["pause", "resume", "cancel"]);

/** Facts the progress step reacts to. */
export const ProgressMessage = UiSchema.TaggedEnum({
  ClickedControl: { action: Action },
  SucceededControlJob: {},
  FailedControlJob: { reason: Schema.String },
});

/** Pauses, resumes or cancels a job. The watched job shows the outcome. */
export class ControlJob extends Command.Service<ControlJob>()("extension/ControlJob", {
  args: { id: Schema.String, action: Action },
  success: ProgressMessage,
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, action }) =>
        api.control(id, action).pipe(
          Effect.match({
            onSuccess: () => ProgressMessage.SucceededControlJob(),
            onFailure: ({ reason }) => ProgressMessage.FailedControlJob({ reason }),
          }),
        );
    }),
  );
}

/** A name for a job the engine hasn't named yet. */
export const jobName = (job: Job): string =>
  job.fileName ?? URL.parse(job.url)?.pathname.split("/").filter(Boolean).pop() ?? job.url;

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
          key: "cancel",
          label: "Cancel",
          icon: "cancel",
          tone: "danger",
          disabled: busy,
          onClick: ProgressMessage.ClickedControl({ action: "cancel" }),
        }),
      );

/** Name, state, bar and numbers of one job. */
const details = (
  h: Html.H<typeof ProgressMessage.Type>,
  { job, polling }: Watched,
  reconnecting: boolean,
  busy: boolean,
) => {
  const { sizeBytes, doneBytes, speedBps, state } = job;
  const moving = state === "downloading";
  const percent =
    state === "done"
      ? 100
      : sizeBytes === null || sizeBytes === 0
        ? null
        : Math.min(100, Math.floor((doneBytes / sizeBytes) * 100));
  const eta = moving ? formatEta(sizeBytes, doneBytes, speedBps) : null;

  return h.div.class(`${CARD} mt-5 space-y-4`).children(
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
    // Without a value the bar moves, which only fits a transfer of unknown size.
    // The host writes `value` as a property, and clearing it leaves 0, so the
    // moving bar is its own element, made without one.
    percent === null && moving
      ? h.progress
          .key("moving")
          .class("meter")
          .attrs({ "aria-label": "Download progress", max: "100", "data-state": state })
      : h.progress
          .key("still")
          .class("meter")
          .attrs({
            "aria-label": "Download progress",
            max: "100",
            value: String(percent ?? 0),
            "data-state": state,
          }),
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
    job.error === null ? null : h.p.class(FAILURE).attr("role", "alert").children(job.error),
    reconnecting
      ? h.p.class(HINT).children("Can't reach the server. Trying again…")
      : polling === null || isFinished(state)
        ? null
        : h.p.class(HINT).children(`Updating every second. ${polling}.`),
    controls(h, job, busy),
  );
};

/** Step 2, without its Layers, for tests. */
export const JobProgressNoDeps = Html.component({
  name: "JobProgress",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: ProgressMessage,
  queries: {
    watch: { query: WatchJob, args: ({ props }) => ({ id: props.id }) },
  },
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedControl: ($, { action }) =>
      $.evolve({ error: null }).run(ControlJob.make({ id: $.props.id, action })),
    SucceededControlJob: ($) => $.model,
    FailedControlJob: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) =>
    h.section.children(
      pageHeading(h, "Hoard download"),
      AsyncResult.match(h.queries.watch, {
        onInitial: () => waiting(h, "Connecting…"),
        onFailure: () =>
          h.p
            .class(`mt-5 ${FAILURE}`)
            .attr("role", "alert")
            .children(
              Option.match(AsyncResult.error(h.queries.watch), {
                onNone: () => "Lost track of this job.",
                onSome: ({ reason }) => reason,
              }),
            ),
        onSuccess: ({ value, waiting }) => details(h, value, waiting, h.isRunning(ControlJob)),
      }),
      model.error === null
        ? null
        : h.p.class(`mt-3 ${FAILURE}`).attr("role", "alert").children(model.error),
    ),
});

/** Step 2: follow and control one job. Entry modules provide the platform. */
export const JobProgress = JobProgressNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(WatchJob.layer, ControlJob.layer).pipe(Layer.provide(JobsApi.layer)),
  ),
);
