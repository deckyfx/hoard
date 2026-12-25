/**
 * Confirming a link or page sent from Chrome: the server looks it up first,
 * and the window offers what can be taken from it, with the same form as the
 * dashboard's Add URL. A link that cannot be looked up may still be
 * downloaded as a file.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import type { Category } from "../../../domain/Category.ts";
import { Engine, Media } from "../../../domain/Job.ts";
import type { Resolved } from "../../../domain/Resolve.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { takeForm } from "../../../ui/TakeForm.ts";
import {
  categoryOf,
  downloadLabel,
  mediaOf,
  NO_CHOICES,
  sentCategory,
  suggestedNameOf,
  TAKE_FIELDS,
  toggleSubtitle,
} from "../../../ui/takeModel.ts";
import {
  type CookieJar,
  ExtensionPage,
  type HostAccess,
  PendingDownloads,
  type SettingsStore,
} from "../../shared/Browser.ts";
import { OpenSettings } from "../../shared/commands.ts";
import { waiting } from "../../shared/parts.ts";
import { ListCategories } from "../queries/ListCategories.ts";
import { LookupPage, pageCookies } from "../queries/LookupPage.ts";
import { buildJob } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Facts the page step reacts to. */
export const ConfirmPageMessage = UiSchema.TaggedEnum({
  ChoseKind: { kind: Media.fields.kind },
  ChoseHeight: { height: Schema.NullOr(Schema.Finite) },
  ToggledSubtitle: { lang: Schema.String, auto: Schema.Boolean },
  UpdatedFileName: { value: Schema.String },
  ChoseCategory: { category: Schema.String },
  LeftField: {},
  /** The lookup failed, and the link is to be downloaded as it is. */
  ClickedAsFile: {},
  ClickedRetry: {},
  SubmittedForm: {
    engine: Engine,
    fileName: Schema.String,
    category: Schema.NullOr(Schema.String),
    media: Schema.NullOr(Media),
  },
  ClickedOpenSettings: {},
  SucceededAddPage: { jobId: Schema.String },
  FailedAddPage: { reason: Schema.String },
});

/** Decoded form of {@link ConfirmPageMessage}. */
type Message = typeof ConfirmPageMessage.Type;

/** What the page step tells its parent. */
export const ConfirmPageEvents = UiSchema.TaggedEnum({ Added: { jobId: Schema.String } });

/** Looks the address up again: after a failure, such as a busy server or settings just saved. */
export class RetryLookup extends Command.Service<RetryLookup>()("extension/RetryLookup", {
  invalidates: () => [LookupPage],
}) {
  /** Nothing to run: the invalidation is the work. */
  static readonly layer = this.toLayer(() => Effect.void);
}

/**
 * Sends a confirmed download. Cookies are read here, at the last moment: they never enter a Model, message or storage.
 */
export class AddPage extends Command.Service<AddPage>()("extension/AddPage", {
  args: {
    pendingId: Schema.String,
    fileName: Schema.String,
    /** `null` leaves it to the server. */
    category: Schema.NullOr(Schema.String),
    engine: Engine,
    media: Schema.NullOr(Media),
  },
  success: ConfirmPageMessage,
}) {
  /** Runs over the browser and the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const page = yield* ExtensionPage;
      const api = yield* JobsApi;
      const context = yield* Effect.context<SettingsStore | HostAccess | CookieJar>();
      return ({ pendingId, fileName, category, engine, media }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(pendingId);
          if (Option.isNone(pending)) {
            return ConfirmPageMessage.FailedAddPage({ reason: "This download was already sent" });
          }
          const cookies = yield* pageCookies(pending.value).pipe(Effect.provideContext(context));
          const job = yield* api.create(
            buildJob(
              pending.value,
              { fileName, category },
              { engine, media },
              cookies,
              page.userAgent,
            ),
          );
          yield* page.showsJob(job.id);
          // The server has the job now, so a leftover entry only wastes space.
          yield* Effect.ignore(downloads.remove(pendingId));
          return ConfirmPageMessage.SucceededAddPage({ jobId: job.id });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(ConfirmPageMessage.FailedAddPage({ reason: error.reason })),
          ),
        );
    }),
  );
}

/** The step's Model: only what the user chose; the lookup's answer stays in its query. */
const ConfirmPageModel = Schema.Struct({
  ...TAKE_FIELDS,
  /** `null` until the user types, so the suggestion shows. */
  fileName: Schema.NullOr(Schema.String),
  /** The link is downloaded as a file, though it could not be looked up. */
  asFile: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

type Model = typeof ConfirmPageModel.Type;

/** A link as a file nothing is known about, named after its address. */
const unknownFile = (suggestedName: string): Resolved => ({
  engine: "aria2",
  title: "",
  uploader: null,
  durationSeconds: null,
  thumbnail: null,
  heights: [],
  qualities: [],
  hasAudio: false,
  audio: null,
  subtitles: [],
  suggestedName,
  file: null,
});

/** What the step is told by its parent. */
const Props = Schema.Struct({
  pendingId: Schema.String,
  url: Schema.String,
  /** A link may be downloaded as a file when it cannot be looked up; a page may not. */
  isLink: Schema.Boolean,
  /** The name in the address, for a link that cannot be looked up. */
  suggestedName: Schema.String,
  configured: Schema.Boolean,
  cookieAccess: Schema.Boolean,
});

/** The form for what was looked up. */
const form = (
  h: Html.H<Message>,
  model: Model,
  props: typeof Props.Type,
  resolved: Resolved,
  /** `null` when they could not be read: the server picks one then. */
  categories: ReadonlyArray<Category> | null,
  sending: boolean,
) => {
  const media = mediaOf(model, resolved, props.url);
  const fileName = model.fileName ?? suggestedNameOf(resolved);
  const clues = { resolved, media, fileName };
  return h.form
    .class("mt-5 space-y-4")
    .on(
      "submit",
      ConfirmPageMessage.SubmittedForm({
        engine: resolved.engine,
        fileName,
        category: sentCategory(model, categories, clues),
        media: resolved.engine === "ytdlp" ? media : null,
      }),
    )
    .children(
      h.p
        .class("truncate font-mono text-xs text-slate-600 dark:text-slate-400")
        .attr("title", props.url)
        .children(props.url),
      h.div.class("@container").children(
        takeForm(h, {
          resolved,
          url: props.url,
          media,
          fileName: {
            value: fileName,
            onInput: (value) => ConfirmPageMessage.UpdatedFileName({ value }),
            onBlur: ConfirmPageMessage.LeftField(),
          },
          category:
            categories === null
              ? null
              : {
                  categories,
                  chosen: categoryOf(model, categories, clues),
                  onChoose: (category) => ConfirmPageMessage.ChoseCategory({ category }),
                },
          disabled: sending,
          onKind: (kind) => ConfirmPageMessage.ChoseKind({ kind }),
          onHeight: (height) => ConfirmPageMessage.ChoseHeight({ height }),
          onSubtitle: (subtitle) => ConfirmPageMessage.ToggledSubtitle(subtitle),
        }),
      ),
      props.cookieAccess
        ? null
        : Notice(h, "warning").children(
            "Hoard may not read this site's cookies, so a download behind a login may fail. Allow it in the settings.",
          ),
      model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
      // In sight while the choices scroll.
      h.div
        .class(
          "sticky bottom-0 -mx-5 -mb-5 flex gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950",
        )
        .children(
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: downloadLabel(media, resolved),
            busyLabel: "Sending…",
            icon: "download",
            busy: sending,
            className: "flex-1",
          }),
          button(h, {
            kind: "text",
            label: "Settings",
            onClick: ConfirmPageMessage.ClickedOpenSettings(),
          }),
        ),
    );
};

/** The page step, without its Layers, for tests. */
export const ConfirmPageNoDeps = Html.component({
  name: "ConfirmPage",
  props: Props,
  model: ConfirmPageModel,
  message: ConfirmPageMessage,
  events: ConfirmPageEvents,
  queries: {
    lookup: { query: LookupPage, args: ({ props }) => ({ id: props.pendingId }) },
    categories: { query: ListCategories, args: () => ({}) },
  },
}).make({
  init: () => ({
    ...NO_CHOICES,
    fileName: null,
    asFile: false,
    error: null,
  }),
  update: {
    ChoseKind: ($, { kind }) => $.evolve({ kind: () => kind }),
    ChoseHeight: ($, { height }) => $.evolve({ height: () => height }),
    ToggledSubtitle: ($, { lang, auto }) =>
      $.evolve({ subtitles: (chosen) => toggleSubtitle(chosen, { lang, auto }) }),
    UpdatedFileName: ($, { value }) => $.evolve({ fileName: () => value }),
    ChoseCategory: ($, { category }) => $.evolve({ category: () => category }),
    LeftField: ($) => $.model,
    ClickedAsFile: ($) => $.evolve({ asFile: true }),
    ClickedRetry: ($) => $.run(RetryLookup.make()),
    SubmittedForm: ($, { engine, fileName, category, media }) =>
      $.evolve({ error: () => null }).run(
        AddPage.make({ pendingId: $.props.pendingId, fileName, category, engine, media }),
      ),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    SucceededAddPage: ($, { jobId }) => $.emit(ConfirmPageEvents.Added({ jobId })),
    FailedAddPage: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  view: (h, model) => {
    const { props } = h;
    const sending = h.isRunning(AddPage);
    const categories = Option.getOrNull(AsyncResult.value(h.queries.categories));
    const failed = (reason: string) =>
      h.div.class("mt-5 space-y-3").children(
        Notice(h, "danger", { announce: true }).children(reason),
        h.div.class("flex flex-wrap gap-2").children(
          button(h, {
            kind: "icon-text",
            label: "Try again",
            busyLabel: "Trying…",
            icon: "retry",
            busy: h.isRunning(RetryLookup),
            onClick: ConfirmPageMessage.ClickedRetry(),
          }),
          props.isLink
            ? button(h, {
                kind: "text",
                label: "Download as a file",
                onClick: ConfirmPageMessage.ClickedAsFile(),
              })
            : null,
          button(h, {
            kind: "text",
            label: "Settings",
            onClick: ConfirmPageMessage.ClickedOpenSettings(),
          }),
        ),
      );
    return h.div.children(
      props.configured
        ? null
        : Notice(h, "warning", { className: "mt-5" }).children(
            "Set the server address and API key in the settings first.",
          ),
      model.asFile
        ? form(h, model, props, unknownFile(props.suggestedName), categories, sending)
        : AsyncResult.matchWithError(h.queries.lookup, {
            onInitial: () => waiting(h, "Looking it up… This can take up to a minute."),
            onError: ({ reason }) => failed(reason),
            onDefect: () => failed("Can't look the address up."),
            onSuccess: ({ value }) => form(h, model, props, value, categories, sending),
          }),
    );
  },
});

/** The page step. Entry modules provide the platform. */
export const ConfirmPage = ConfirmPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LookupPage.layer,
      ListCategories.layer,
      RetryLookup.layer,
      AddPage.layer,
      OpenSettings.layer,
    ).pipe(Layer.provide(JobsApi.layer)),
  ),
);
