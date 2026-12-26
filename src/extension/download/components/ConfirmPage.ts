/**
 * Confirming a link or page sent from Chrome: the server looks it up first,
 * and the window offers what can be taken from it, with the same form as the
 * dashboard's Add URL. A link that cannot be looked up may still be
 * downloaded as a file. A stream Hoard found on a page is named after that
 * page, and the subtitle files the page loaded may be saved beside it.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { type Category, extensionOf } from "../../../domain/Category.ts";
import { Engine, Media } from "../../../domain/Job.ts";
import type { Resolved } from "../../../domain/Resolve.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { choice, group, takeForm } from "../../../ui/TakeForm.ts";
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
import { HINT } from "../../../ui/tokens.ts";
import {
  type CookieJar,
  ExtensionPage,
  type HostAccess,
  PendingDownloads,
  type SettingsStore,
} from "../../shared/Browser.ts";
import { OpenSettings } from "../../shared/commands.ts";
import { waiting } from "../../shared/parts.ts";
import { type PendingDownload, PendingKind, SubtitleFile } from "../../shared/Settings.ts";
import { subtitleLabel } from "../../shared/streams.ts";
import { ListCategories } from "../queries/ListCategories.ts";
import { LookupPage, pageCookies } from "../queries/LookupPage.ts";
import { buildJob, buildSubtitleJob, subtitlePending } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Facts the page step reacts to. */
export const ConfirmPageMessage = UiSchema.TaggedEnum({
  ChoseKind: { kind: Media.fields.kind },
  ChoseHeight: { height: Schema.NullOr(Schema.Finite) },
  ToggledSubtitle: { lang: Schema.String, auto: Schema.Boolean },
  UpdatedFileName: { value: Schema.String },
  ChoseCategory: { category: Schema.String },
  LeftField: {},
  ToggledSubtitleFile: { url: Schema.String },
  /** The lookup failed, and the link is to be downloaded as it is. */
  ClickedAsFile: {},
  ClickedRetry: {},
  SubmittedForm: {
    engine: Engine,
    fileName: Schema.String,
    category: Schema.NullOr(Schema.String),
    media: Schema.NullOr(Media),
    subtitleFiles: Schema.Array(SubtitleFile),
  },
  ClickedOpenSettings: {},
  ClickedGiveBack: {},
  /** Chrome has it, and the window is closing. */
  SucceededGiveBack: {},
  FailedGiveBack: { reason: Schema.String },
  SucceededAddPage: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  FailedAddPage: { reason: Schema.String },
});

/** Decoded form of {@link ConfirmPageMessage}. */
type Message = typeof ConfirmPageMessage.Type;

/** What the page step tells its parent. */
export const ConfirmPageEvents = UiSchema.TaggedEnum({
  /** `notice` says which subtitle files could not be added beside it. */
  Added: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
});

/** A subtitle file as listed, such as `en.vtt`. */
const fileLabel = ({ url, format }: SubtitleFile): string => `${subtitleLabel(url)}.${format}`;

/** What a window says that was reloaded between sending the video and its subtitle files. */
const INTERRUPTED =
  "This window was reloaded while its subtitle files were being added. Check the dashboard for them.";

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
    /** Addresses of separate subtitle files to save beside the video. */
    subtitleFiles: Schema.Array(SubtitleFile),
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
      const cookiesFor = (pending: PendingDownload) =>
        pageCookies(pending).pipe(Effect.provideContext(context));
      return ({ pendingId, fileName, category, engine, media, subtitleFiles }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(pendingId);
          if (Option.isNone(pending)) {
            return ConfirmPageMessage.FailedAddPage({ reason: "This download was already sent" });
          }
          const cookies = yield* cookiesFor(pending.value);
          const job = yield* api.create(
            buildJob(
              pending.value,
              { fileName, category },
              { engine, media },
              cookies,
              page.userAgent,
            ),
          );
          yield* page.showsJob(job.id, subtitleFiles.length === 0 ? null : INTERRUPTED);
          // The server has the job now, so a leftover entry only wastes space.
          yield* Effect.ignore(downloads.remove(pendingId));
          // After the video, for the category the server gave it. The video is
          // on its way whatever happens to them, so one refused is only told.
          const refused: Array<string> = [];
          for (const file of subtitleFiles) {
            yield* cookiesFor(subtitlePending(pending.value, file)).pipe(
              Effect.flatMap((own) =>
                api.create(
                  buildSubtitleJob(
                    pending.value,
                    file,
                    { fileName, category: job.category },
                    own,
                    page.userAgent,
                  ),
                ),
              ),
              Effect.catch(({ reason }) =>
                Effect.sync(() => void refused.push(`${fileLabel(file)} (${reason})`)),
              ),
            );
          }
          const notice =
            refused.length === 0 ? null : `Subtitle files not added: ${refused.join(", ")}`;
          if (subtitleFiles.length > 0) yield* page.showsJob(job.id, notice);
          return ConfirmPageMessage.SucceededAddPage({ jobId: job.id, notice });
        }).pipe(
          Effect.catch(({ reason }) =>
            Effect.succeed(ConfirmPageMessage.FailedAddPage({ reason })),
          ),
        );
    }),
  );
}

/** Lets Chrome download what was taken over from it, and closes the window. */
export class GiveBack extends Command.Service<GiveBack>()("extension/GiveBack", {
  args: { pendingId: Schema.String, url: Schema.String },
  success: ConfirmPageMessage,
}) {
  /** Runs over the browser. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const page = yield* ExtensionPage;
      return ({ pendingId, url }) =>
        Effect.gen(function* () {
          yield* page.saveInBrowser(url);
          yield* Effect.ignore(downloads.remove(pendingId));
          yield* page.close;
          return ConfirmPageMessage.SucceededGiveBack();
        }).pipe(
          Effect.catch(({ reason }) =>
            Effect.succeed(
              ConfirmPageMessage.FailedGiveBack({ reason: `Chrome did not take it: ${reason}` }),
            ),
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
  /** Subtitle files not to save, though the page loaded them. */
  skippedFiles: Schema.Array(Schema.String),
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
  /** A link may be downloaded as a file when it cannot be looked up; nothing else may. */
  kind: PendingKind,
  /** The name in the address, for a link that cannot be looked up; a stream's page's title. */
  suggestedName: Schema.String,
  /** The separate subtitle files the page loaded with a stream. */
  subtitleFiles: Schema.Array(SubtitleFile),
  /** Taken over from Chrome, which can have it back. */
  caught: Schema.Boolean,
  configured: Schema.Boolean,
  cookieAccess: Schema.Boolean,
});

/**
 * A stream has no name of its own, or a meaningless one such as `master`: its
 * page's title is better. A plugin may find a file instead, which keeps its ending.
 */
const namedAfterPage = (found: Resolved, title: string): Resolved => {
  if (title === "") return found;
  if (found.engine === "ytdlp") return { ...found, title, suggestedName: title };
  const extension = extensionOf(found.suggestedName);
  return extension === null ? found : { ...found, title, suggestedName: `${title}.${extension}` };
};

/** The separate subtitle files to save beside the video. */
const subtitleFilesChoice = (
  h: Html.H<Message>,
  files: ReadonlyArray<SubtitleFile>,
  chosen: ReadonlyArray<SubtitleFile>,
  sending: boolean,
) => {
  const hint = h.id("files-hint");
  return group(h, "subtitle-files", "Subtitle files", hint).children(
    h.p
      .class(`text-xs ${HINT}`)
      .attr("id", hint)
      .children("The page loaded these. Saved beside the video, where players find them."),
    h.div.class("grid gap-y-2").children(
      files.map((file) =>
        choice(h, {
          type: "checkbox",
          group: "subtitle-files",
          value: file.url,
          label: h.span.class("break-all").attr("title", file.url).children(fileLabel(file)),
          checked: chosen.includes(file),
          disabled: sending,
          onChange: ConfirmPageMessage.ToggledSubtitleFile({ url: file.url }),
        }),
      ),
    ),
  );
};

/** Chrome's way out, for a download that was taken over from it. */
const giveBack = (h: Html.H<Message>, caught: boolean, disabled: boolean) =>
  caught
    ? button(h, {
        kind: "text",
        label: "Let Chrome download it",
        softDisabled: disabled,
        onClick: ConfirmPageMessage.ClickedGiveBack(),
      })
    : null;

/** The form for what was looked up. */
const form = (
  h: Html.H<Message>,
  model: Model,
  props: typeof Props.Type,
  found: Resolved,
  /** `null` when they could not be read: the server picks one then. */
  categories: ReadonlyArray<Category> | null,
  sending: boolean,
  /** Chrome is taking it back, so it must not be sent as well. */
  givingBack: boolean,
) => {
  const resolved = props.kind === "stream" ? namedAfterPage(found, props.suggestedName) : found;
  const media = mediaOf(model, resolved, props.url);
  const files = resolved.engine === "ytdlp" && media.kind === "video" ? props.subtitleFiles : [];
  const chosenFiles = files.filter(({ url }) => !model.skippedFiles.includes(url));
  const fileName = model.fileName ?? suggestedNameOf(resolved);
  const clues = { resolved, media, fileName };
  return h.form
    .class("mt-5 space-y-4")
    .on(
      "submit",
      ConfirmPageMessage.SubmittedForm({
        engine: resolved.engine,
        // Left empty, the video would be named later, and its subtitle files could not follow.
        fileName:
          chosenFiles.length > 0 && fileName.trim() === "" ? suggestedNameOf(resolved) : fileName,
        category: sentCategory(model, categories, clues),
        media: resolved.engine === "ytdlp" ? media : null,
        subtitleFiles: chosenFiles,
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
      files.length === 0 ? null : subtitleFilesChoice(h, files, chosenFiles, sending),
      props.cookieAccess
        ? null
        : Notice(h, "warning").children(
            "Hoard may not read this site's cookies, so a download behind a login may fail. Allow it in the settings.",
          ),
      model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
      // In sight while the choices scroll.
      h.div
        .class(
          "sticky bottom-0 -mx-5 -mb-5 flex flex-wrap gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950",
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
            disabled: givingBack,
            className: "flex-1",
          }),
          giveBack(h, props.caught, sending || givingBack),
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
    skippedFiles: [],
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
    ToggledSubtitleFile: ($, { url }) =>
      $.evolve({
        skippedFiles: (skipped) =>
          skipped.includes(url) ? skipped.filter((one) => one !== url) : [...skipped, url],
      }),
    ClickedAsFile: ($) => $.evolve({ asFile: true }),
    ClickedRetry: ($) => $.run(RetryLookup.make()),
    SubmittedForm: ($, { engine, fileName, category, media, subtitleFiles }) =>
      $.evolve({ error: () => null }).run(
        AddPage.make({
          pendingId: $.props.pendingId,
          fileName,
          category,
          engine,
          media,
          subtitleFiles,
        }),
      ),
    ClickedGiveBack: ($) =>
      $.evolve({ error: () => null }).run(
        GiveBack.make({ pendingId: $.props.pendingId, url: $.props.url }),
      ),
    SucceededGiveBack: ($) => $.model,
    FailedGiveBack: ($, { reason }) => $.evolve({ error: () => reason }),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    SucceededAddPage: ($, { jobId, notice }) => $.emit(ConfirmPageEvents.Added({ jobId, notice })),
    FailedAddPage: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  view: (h, model) => {
    const { props } = h;
    const sending = h.isRunning(AddPage);
    const givingBack = h.isRunning(GiveBack);
    const categories = Option.getOrNull(AsyncResult.value(h.queries.categories));
    const failed = (reason: string) =>
      h.div.class("mt-5 space-y-3").children(
        Notice(h, "danger", { announce: true }).children(reason),
        model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
        h.div.class("flex flex-wrap gap-2").children(
          button(h, {
            kind: "icon-text",
            label: "Try again",
            busyLabel: "Trying…",
            icon: "retry",
            busy: h.isRunning(RetryLookup),
            onClick: ConfirmPageMessage.ClickedRetry(),
          }),
          props.kind === "link"
            ? button(h, {
                kind: "text",
                label: "Download as a file",
                onClick: ConfirmPageMessage.ClickedAsFile(),
              })
            : null,
          giveBack(h, props.caught, givingBack),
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
        ? form(h, model, props, unknownFile(props.suggestedName), categories, sending, givingBack)
        : AsyncResult.matchWithError(h.queries.lookup, {
            // Chrome can have it back without waiting for the answer.
            onInitial: () =>
              h.div.children(
                waiting(h, "Looking it up… This can take up to a minute."),
                props.caught
                  ? h.div
                      .class("mt-3 space-y-3")
                      .children(
                        model.error === null
                          ? null
                          : Notice(h, "danger", { announce: true }).children(model.error),
                        giveBack(h, true, givingBack),
                      )
                  : null,
              ),
            onError: ({ reason }) => failed(reason),
            onDefect: () => failed("Can't look the address up."),
            onSuccess: ({ value }) => form(h, model, props, value, categories, sending, givingBack),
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
      GiveBack.layer,
      OpenSettings.layer,
    ).pipe(Layer.provide(JobsApi.layer)),
  ),
);
