import { Schema } from "effect";
import { Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { HINT } from "../../../ui/tokens.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { windowHeader } from "../../shared/parts.ts";
import { CONFIRM_TITLE } from "../titles.ts";
import { ConfirmDownload } from "./ConfirmDownload.ts";
import { JobProgress } from "./JobProgress.ts";

/** Facts the window reacts to. */
export const WindowMessage = UiSchema.TaggedEnum({
  AddedDownload: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  CompletedFocusStep: {},
  ClickedOpenDashboard: {},
});

/** The part of the window that changes between steps. */
const Step = Html.ref("Step", "main");

/** Which step a window shows is read from its address. */
export const windowProps = (search: string) => {
  const params = new URLSearchParams(search);
  return {
    pendingId: params.get("pending"),
    jobId: params.get("job"),
    notice: params.get("notice"),
  };
};

/**
 * The one window of one download: confirm it, then follow it. Each step sets
 * the window's title; a window opened with neither has nothing to show.
 */
export const DownloadWindow = Html.component({
  name: "DownloadWindow",
  props: Schema.Struct({
    pendingId: Schema.NullOr(Schema.String),
    jobId: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    jobId: Schema.NullOr(Schema.String),
    /** What went wrong beside the download itself. */
    notice: Schema.NullOr(Schema.String),
  }),
  message: WindowMessage,
})
  .make({
    init: ($) => ({ jobId: $.props.jobId, notice: $.props.notice }),
    update: {
      AddedDownload: ($, { jobId, notice }) =>
        $.evolve({ jobId, notice }).run(
          HtmlCommand.focus(Step, () => WindowMessage.CompletedFocusStep()),
        ),
      CompletedFocusStep: ($) => $.model,
      ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    },
    head: () => [Head.title(CONFIRM_TITLE)],
    view: (h, model) => {
      const { pendingId } = h.props;
      return h.main
        .ref(Step)
        .attr("tabindex", "-1")
        .class("min-h-screen w-full p-5 outline-none")
        .children(
          model.jobId !== null
            ? JobProgress(h, { key: model.jobId, props: { id: model.jobId, notice: model.notice } })
            : pendingId !== null
              ? ConfirmDownload(h, {
                  props: { pendingId },
                  onEmit: {
                    Added: ({ jobId, notice }) => WindowMessage.AddedDownload({ jobId, notice }),
                  },
                })
              : h.section.children(
                  windowHeader(h, CONFIRM_TITLE, WindowMessage.ClickedOpenDashboard()),
                  h.p
                    .class(`mt-5 ${HINT}`)
                    .children(
                      "Nothing is waiting here. Right-click a link and choose Download with Hoard.",
                    ),
                ),
        );
    },
  })
  .pipe(Component.provide(OpenDashboard.layer));
