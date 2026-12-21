import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { ConfirmDownload } from "./ConfirmDownload.ts";
import { JobProgress } from "./JobProgress.ts";
import { RecentJobs } from "./RecentJobs.ts";

/** Facts the window reacts to. */
export const WindowMessage = UiSchema.TaggedEnum({
  AddedDownload: { jobId: Schema.String },
  PickedRecent: { jobId: Schema.String },
  CompletedFocusStep: {},
});

/** The part of the window that changes between steps. */
const Step = Html.ref("Step", "main");

/** Which step a window shows is read from its address. */
export const windowProps = (search: string) => {
  const params = new URLSearchParams(search);
  return { pendingId: params.get("pending"), jobId: params.get("job") };
};

/**
 * The one window: confirm a download, then follow it. Opened from the toolbar,
 * it lists recent jobs instead.
 */
export const DownloadWindow = Html.component({
  name: "DownloadWindow",
  props: Schema.Struct({
    pendingId: Schema.NullOr(Schema.String),
    jobId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ jobId: Schema.NullOr(Schema.String) }),
  message: WindowMessage,
}).make({
  init: ($) => ({ jobId: $.props.jobId }),
  update: {
    AddedDownload: ($, { jobId }) =>
      $.evolve({ jobId }).run(HtmlCommand.focus(Step, () => WindowMessage.CompletedFocusStep())),
    PickedRecent: ($, { jobId }) =>
      $.evolve({ jobId }).run(HtmlCommand.focus(Step, () => WindowMessage.CompletedFocusStep())),
    CompletedFocusStep: ($) => $.model,
  },
  view: (h, model) => {
    const { pendingId } = h.props;
    return h.main
      .ref(Step)
      .attr("tabindex", "-1")
      .class("min-h-screen w-full p-5 outline-none")
      .children(
        model.jobId !== null
          ? JobProgress(h, { key: model.jobId, props: { id: model.jobId } })
          : pendingId !== null
            ? ConfirmDownload(h, {
                props: { pendingId },
                onEmit: {
                  Added: ({ jobId }) => WindowMessage.AddedDownload({ jobId }),
                },
              })
            : RecentJobs(h, {
                onEmit: {
                  Picked: ({ id }) => WindowMessage.PickedRecent({ jobId: id }),
                },
              }),
      );
  },
});
