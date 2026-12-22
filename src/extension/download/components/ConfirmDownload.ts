import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  CookieJar,
  ExtensionPage,
  HostAccess,
  PendingDownloads,
  SettingsStore,
} from "../../shared/Browser.ts";
import { button } from "../../../ui/IconButton.ts";
import { pageHeading, waiting } from "../../shared/parts.ts";
import { FAILURE, HINT, INPUT, LABEL, WARNING } from "../../shared/styles.ts";
import { ALL_SITES, isDownloadable } from "../../shared/url.ts";
import { GetHandoff, type Handoff } from "../queries/GetHandoff.ts";
import { buildJob } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Facts the confirm step reacts to. */
export const ConfirmMessage = UiSchema.TaggedEnum({
  UpdatedFileName: { value: Schema.String },
  UpdatedTags: { value: Schema.String },
  SubmittedForm: { fileName: Schema.String },
  ClickedOpenSettings: {},
  SucceededAddDownload: { jobId: Schema.String },
  FailedAddDownload: { reason: Schema.String },
});

/** What the confirm step tells its parent. */
export const ConfirmEvents = UiSchema.TaggedEnum({ Added: { jobId: Schema.String } });

/**
 * Sends a confirmed download. Cookies are read here, at the last moment, and
 * go straight into the request: they never enter a Model, message or storage.
 */
export class AddDownload extends Command.Service<AddDownload>()("extension/AddDownload", {
  args: { pendingId: Schema.String, fileName: Schema.String, tags: Schema.String },
  success: ConfirmMessage,
}) {
  /** Runs over the browser and the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const cookies = yield* CookieJar;
      const access = yield* HostAccess;
      const settings = yield* SettingsStore;
      const page = yield* ExtensionPage;
      const api = yield* JobsApi;
      return ({ pendingId, fileName, tags }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(pendingId);
          if (Option.isNone(pending)) {
            return ConfirmMessage.FailedAddDownload({ reason: "This download was already sent" });
          }
          const { url, storeId, partitionKey } = pending.value;
          // "Send cookies" is a saved choice and the grant for all sites, and
          // both must hold: access to one host, such as the server or a tested
          // one, is not consent, and neither is a grant left behind.
          const wanted = Option.exists(yield* settings.load, (saved) => saved.cookies);
          const found =
            wanted && (yield* access.has(ALL_SITES))
              ? yield* cookies.collect(url, storeId, partitionKey)
              : [];
          const job = yield* api.create(
            buildJob(pending.value, { fileName, tags }, found, page.userAgent),
          );
          yield* page.showsJob(job.id);
          // The server has the job now, so a leftover entry only wastes space.
          yield* Effect.ignore(downloads.remove(pendingId));
          return ConfirmMessage.SucceededAddDownload({ jobId: job.id });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(ConfirmMessage.FailedAddDownload({ reason: error.reason })),
          ),
        );
    }),
  );
}

/** Opens the options page. */
export class OpenSettings extends Command.Service<OpenSettings>()("extension/OpenSettings", {}) {
  /** Runs over {@link ExtensionPage}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const page = yield* ExtensionPage;
      return () => Effect.ignore(page.openSettings);
    }),
  );
}

/** The form for a download that can be sent. */
const form = (
  h: Html.H<typeof ConfirmMessage.Type>,
  model: { readonly fileName: string | null; readonly tags: string; readonly error: string | null },
  handoff: Handoff,
  url: string,
  sending: boolean,
) => {
  const fileName = model.fileName ?? handoff.suggestedName;
  return h.form
    .class("mt-5 space-y-4")
    .on("submit", ConfirmMessage.SubmittedForm({ fileName }))
    .children(
      h.p
        .class(
          "line-clamp-3 break-all rounded-lg bg-slate-200/70 px-3 py-2 font-mono text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300",
        )
        .attr("title", url)
        .children(url),
      h.div.class("space-y-1.5").children(
        h.label.class(LABEL).attr("for", h.id("name")).children("File name"),
        h.input
          .class(INPUT)
          .attrs({
            id: h.id("name"),
            name: "fileName",
            type: "text",
            autocomplete: "off",
            spellcheck: "false",
            autofocus: "",
            placeholder: "Chosen by the server",
          })
          .value(fileName)
          .on("input", ({ value }) => ConfirmMessage.UpdatedFileName({ value })),
      ),
      h.div.class("space-y-1.5").children(
        h.label.class(LABEL).attr("for", h.id("tags")).children("Tags"),
        h.input
          .class(INPUT)
          .attrs({
            id: h.id("tags"),
            name: "tags",
            type: "text",
            autocomplete: "off",
            "aria-describedby": h.id("tags-hint"),
          })
          .value(model.tags)
          .on("input", ({ value }) => ConfirmMessage.UpdatedTags({ value })),
        h.p.class(HINT).attr("id", h.id("tags-hint")).children("Separate tags with commas."),
      ),
      handoff.cookieAccess
        ? null
        : h.p
            .class(WARNING)
            .children(
              "Hoard may not read this site's cookies, so a download behind a login will fail. Allow it in the settings.",
            ),
      handoff.configured
        ? null
        : h.p.class(WARNING).children("Set the server address and API key in the settings first."),
      model.error === null ? null : h.p.class(FAILURE).attr("role", "alert").children(model.error),
      h.div.class("flex gap-2 pt-1").children(
        button(h, {
          kind: "icon-text",
          tone: "primary",
          type: "submit",
          label: "Download",
          busyLabel: "Sending…",
          icon: "download",
          busy: sending,
          className: "flex-1",
        }),
        button(h, {
          kind: "text",
          label: "Settings",
          onClick: ConfirmMessage.ClickedOpenSettings(),
        }),
      ),
    );
};

/** Step 1, without its Layers, for tests. */
export const ConfirmDownloadNoDeps = Html.component({
  name: "ConfirmDownload",
  props: Schema.Struct({ pendingId: Schema.String }),
  model: Schema.Struct({
    /** `null` until the user types, so the suggestion shows. */
    fileName: Schema.NullOr(Schema.String),
    tags: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: ConfirmMessage,
  events: ConfirmEvents,
  queries: {
    handoff: { query: GetHandoff, args: ({ props }) => ({ id: props.pendingId }) },
  },
}).make({
  init: () => ({ fileName: null, tags: "", error: null }),
  update: {
    UpdatedFileName: ($, { value }) => $.evolve({ fileName: value }),
    UpdatedTags: ($, { value }) => $.evolve({ tags: value }),
    SubmittedForm: ($, { fileName }) =>
      $.evolve({ error: null }).run(
        AddDownload.make({ pendingId: $.props.pendingId, fileName, tags: $.model.tags }),
      ),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    SucceededAddDownload: ($, { jobId }) => $.emit(ConfirmEvents.Added({ jobId })),
    FailedAddDownload: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) =>
    h.section.children(
      pageHeading(h, "Download with Hoard"),
      AsyncResult.match(h.queries.handoff, {
        onInitial: () => waiting(h, "Loading…"),
        onFailure: () =>
          h.p.class(`mt-5 ${FAILURE}`).attr("role", "alert").children("Can't read the download."),
        onSuccess: ({ value }) => {
          if (value.pending === null) {
            return h.p
              .class(`mt-5 ${HINT}`)
              .children("Nothing is waiting here. Right-click the link again.");
          }
          if (!isDownloadable(value.pending.url)) {
            return h.p
              .class(`mt-5 ${FAILURE}`)
              .attr("role", "alert")
              .children(
                "Hoard can only download web addresses. This media is built by the page itself.",
              );
          }
          return form(h, model, value, value.pending.url, h.isRunning(AddDownload));
        },
      }),
    ),
});

/** Step 1: confirm the name and tags. Entry modules provide the platform. */
export const ConfirmDownload = ConfirmDownloadNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetHandoff.layer, AddDownload.layer, OpenSettings.layer).pipe(
      Layer.provide(JobsApi.layer),
    ),
  ),
);
