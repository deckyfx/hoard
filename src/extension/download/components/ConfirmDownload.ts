import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { waiting, windowHeader } from "../../shared/parts.ts";
import { isDownloadable } from "../../shared/url.ts";
import { GetHandoff } from "../queries/GetHandoff.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { CONFIRM_TITLE } from "../titles.ts";
import { ConfirmPage } from "./ConfirmPage.ts";

/** Facts the confirm step reacts to. */
export const ConfirmMessage = UiSchema.TaggedEnum({
  ClickedOpenDashboard: {},
  AddedPage: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
});

/** What the confirm step tells its parent. */
export const ConfirmEvents = UiSchema.TaggedEnum({
  Added: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
});

/** Step 1, without its Layers, for tests. */
export const ConfirmDownloadNoDeps = Html.component({
  name: "ConfirmDownload",
  props: Schema.Struct({ pendingId: Schema.String }),
  model: Schema.Struct({}),
  message: ConfirmMessage,
  events: ConfirmEvents,
  queries: {
    handoff: { query: GetHandoff, args: ({ props }) => ({ id: props.pendingId }) },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    AddedPage: ($, { jobId, notice }) => $.emit(ConfirmEvents.Added({ jobId, notice })),
  },
  head: () => [Head.title(CONFIRM_TITLE)],
  view: (h) =>
    h.section.children(
      windowHeader(h, CONFIRM_TITLE, ConfirmMessage.ClickedOpenDashboard()),
      AsyncResult.match(h.queries.handoff, {
        onInitial: () => waiting(h, "Loading…"),
        onFailure: () =>
          Notice(h, "danger", { announce: true, className: "mt-5" }).children(
            "Can't read the download.",
          ),
        onSuccess: ({ value: { pending, suggestedName, configured, cookieAccess } }) => {
          if (pending === null) {
            return h.p
              .class(`mt-5 ${HINT}`)
              .children("Nothing is waiting here. Right-click the link again.");
          }
          if (!isDownloadable(pending.url)) {
            return Notice(h, "danger", { announce: true, className: "mt-5" }).children(
              "Hoard can only download web addresses. This media is built by the page itself.",
            );
          }
          // A link, a page or a stream: looked up first, then its choices.
          return ConfirmPage(h, {
            props: {
              pendingId: h.props.pendingId,
              url: pending.url,
              kind: pending.kind ?? "link",
              caught: pending.caught === true,
              subtitleFiles: pending.subtitles ?? [],
              suggestedName,
              configured,
              cookieAccess,
            },
            onEmit: { Added: ({ jobId, notice }) => ConfirmMessage.AddedPage({ jobId, notice }) },
          });
        },
      }),
    ),
});

/** Step 1: look the address up and confirm. Entry modules provide the platform. */
export const ConfirmDownload = ConfirmDownloadNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetHandoff.layer.pipe(Layer.provide(JobsApi.layer)), OpenDashboard.layer),
  ),
);
