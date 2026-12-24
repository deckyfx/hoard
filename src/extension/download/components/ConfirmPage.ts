/**
 * Confirming a page sent from Chrome: the server looks it up first, and the
 * window offers what can be taken from it (the video with its sound or the
 * sound only, a quality, subtitles) and a name. A page whose lookup says it
 * is a file is offered as one.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Engine, MEDIA_LIMITS, Media, SubtitleChoice } from "../../../domain/Job.ts";
import type { Resolved, ResolvedSubtitle } from "../../../domain/Resolve.ts";
import { field } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { clockDuration, isMusicSite, shortSize } from "../../../ui/media.ts";
import { HINT, INPUT, LABEL } from "../../../ui/tokens.ts";
import {
  type CookieJar,
  ExtensionPage,
  type HostAccess,
  PendingDownloads,
  type SettingsStore,
} from "../../shared/Browser.ts";
import { OpenSettings } from "../../shared/commands.ts";
import { waiting } from "../../shared/parts.ts";
import { LookupPage, pageCookies } from "../queries/LookupPage.ts";
import { buildPageJob } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Facts the page step reacts to. */
export const ConfirmPageMessage = UiSchema.TaggedEnum({
  ChoseKind: { kind: Media.fields.kind },
  /** `best`, or a height. */
  ChoseQuality: { value: Schema.String },
  ToggledSubtitle: { lang: Schema.String, auto: Schema.Boolean },
  UpdatedFileName: { value: Schema.String },
  UpdatedTags: { value: Schema.String },
  SubmittedForm: { engine: Engine, fileName: Schema.String, media: Schema.NullOr(Media) },
  ClickedOpenSettings: {},
  SucceededAddPage: { jobId: Schema.String },
  FailedAddPage: { reason: Schema.String },
});

/** Decoded form of {@link ConfirmPageMessage}. */
type Message = typeof ConfirmPageMessage.Type;

/** What the page step tells its parent. */
export const ConfirmPageEvents = UiSchema.TaggedEnum({ Added: { jobId: Schema.String } });

/** Automatic subtitle languages shown as they are; more are folded away. */
const FOLD_AFTER = 6;

/** Quality choices shown as radios; more become a list box, which takes less room. */
const MAX_RADIOS = 5;

/**
 * Sends a confirmed page. Cookies are read here, at the last moment, as for a
 * link: they never enter a Model, message or storage.
 */
export class AddPage extends Command.Service<AddPage>()("extension/AddPage", {
  args: {
    pendingId: Schema.String,
    fileName: Schema.String,
    tags: Schema.String,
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
      return ({ pendingId, fileName, tags, engine, media }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(pendingId);
          if (Option.isNone(pending)) {
            return ConfirmPageMessage.FailedAddPage({ reason: "This page was already sent" });
          }
          const cookies = yield* pageCookies(pending.value).pipe(Effect.provideContext(context));
          const job = yield* api.create(
            buildPageJob(
              pending.value,
              { fileName, tags },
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
  /** `null` until chosen: Sound only on YouTube Music, else the video. */
  kind: Schema.NullOr(Media.fields.kind),
  /** `null` for the best there is. */
  maxHeight: Media.fields.maxHeight,
  subtitles: Schema.Array(SubtitleChoice),
  /** `null` until the user types, so the suggestion shows. */
  fileName: Schema.NullOr(Schema.String),
  tags: Schema.String,
  error: Schema.NullOr(Schema.String),
});

type Model = typeof ConfirmPageModel.Type;

export { isMusicSite } from "../../../ui/media.ts";

/** `m:ss`, or `h:mm:ss` for an hour or more. */
export const formatDuration = clockDuration;

/** What the page takes, with the choices a lookup no longer allows dropped. */
export const chosenMedia = (model: Model, resolved: Resolved, url: string): Media => {
  const kind =
    resolved.hasAudio && (model.kind ?? (isMusicSite(url) ? "audio" : "video")) === "audio"
      ? "audio"
      : "video";
  if (kind === "audio") return { kind, maxHeight: null };
  const maxHeight =
    model.maxHeight !== null && resolved.heights.includes(model.maxHeight) ? model.maxHeight : null;
  const offered = new Set(resolved.subtitles.map(({ lang, auto }) => `${auto}:${lang}`));
  const subtitles = model.subtitles.filter(({ lang, auto }) => offered.has(`${auto}:${lang}`));
  return { kind, maxHeight, ...(subtitles.length === 0 ? {} : { subtitles }) };
};

/** One radio or checkbox and its label, after it. */
const choice = (
  h: Html.H<Message>,
  options: {
    readonly type: "radio" | "checkbox";
    readonly group: string;
    readonly value: string;
    readonly label: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onChange: Message;
  },
) => {
  const id = h.id(options.group, options.value);
  return h.div
    .key(options.value)
    .class("flex items-center gap-2.5")
    .children(
      h.input
        .class("size-4 shrink-0 accent-emerald-600 disabled:opacity-50")
        .attrs({
          id,
          type: options.type,
          name: `page-${options.group}`,
          value: options.value,
          disabled: options.disabled === true ? "" : undefined,
        })
        .checked(options.checked)
        .on("change", () => options.onChange),
      h.label.class("text-sm").attr("for", id).children(options.label),
    );
};

/** A heading for a group of choices, as its fieldset's legend. */
const legend = (h: Html.H<Message>, text: string) =>
  h.legend.class(`${LABEL} mb-1.5`).children(text);

/** The quality: Best, then each height the page has, tallest first. */
const qualityChoice = (h: Html.H<Message>, resolved: Resolved, maxHeight: number | null) => {
  const hint = h.id("quality-hint");
  const hintLine = h.p
    .class(`text-xs ${HINT}`)
    .attr("id", hint)
    .children(
      "1440p and above may be saved as MKV. With subtitles, 1080p or below keeps the video MP4.",
    );
  const values = [
    { value: "best", label: "Best" },
    ...resolved.heights.map((height) => ({ value: String(height), label: `${height}p` })),
  ];
  const current = maxHeight === null ? "best" : String(maxHeight);
  if (values.length <= MAX_RADIOS) {
    return h.fieldset
      .key("quality")
      .class("space-y-2")
      .attr("aria-describedby", hint)
      .children(
        legend(h, "Highest quality"),
        h.div.class("flex flex-wrap gap-x-5 gap-y-2").children(
          values.map(({ value, label }) =>
            choice(h, {
              type: "radio",
              group: "quality",
              value,
              label,
              checked: current === value,
              onChange: ConfirmPageMessage.ChoseQuality({ value }),
            }),
          ),
        ),
        hintLine,
      );
  }
  const id = h.id("quality");
  return h.div
    .key("quality")
    .class("space-y-1.5")
    .children(
      h.label.class(LABEL).attr("for", id).children("Highest quality"),
      h.select
        .class(INPUT)
        .attrs({ id, name: "quality", "aria-describedby": hint })
        .value(current)
        .on("change", ({ value }) => ConfirmPageMessage.ChoseQuality({ value }))
        .children(
          values.map(({ value, label }) =>
            h.option.key(value).attr("value", value).children(label),
          ),
        ),
      hintLine,
    );
};

/** The subtitles to embed: those the site was given, then its automatic ones, folded away. */
const subtitleChoice = (
  h: Html.H<Message>,
  offered: ReadonlyArray<ResolvedSubtitle>,
  chosen: ReadonlyArray<SubtitleChoice>,
) => {
  const isChosen = ({ lang, auto }: ResolvedSubtitle) =>
    chosen.some((one) => one.lang === lang && one.auto === auto);
  const full = chosen.length >= MEDIA_LIMITS.subtitles;
  const box = (subtitle: ResolvedSubtitle) =>
    choice(h, {
      type: "checkbox",
      group: subtitle.auto ? "auto-subtitles" : "subtitles",
      value: subtitle.lang,
      label: subtitle.auto ? `${subtitle.name} (auto-generated)` : subtitle.name,
      checked: isChosen(subtitle),
      // At the limit, only taking one away is possible.
      disabled: full && !isChosen(subtitle),
      onChange: ConfirmPageMessage.ToggledSubtitle({ lang: subtitle.lang, auto: subtitle.auto }),
    });
  const given = offered.filter(({ auto }) => !auto);
  const automatic = offered.filter(({ auto }) => auto);
  const hint = h.id("subtitles-hint");
  return h.fieldset
    .key("subtitles")
    .class("space-y-2")
    .attr("aria-describedby", hint)
    .children(
      legend(h, "Subtitles"),
      h.p
        .class(`text-xs ${HINT}`)
        .attr("id", hint)
        .children(`Embedded in the video. Up to ${MEDIA_LIMITS.subtitles}.`),
      given.length === 0
        ? null
        : h.div.class("grid gap-x-5 gap-y-2 sm:grid-cols-2").children(given.map(box)),
      automatic.length === 0
        ? null
        : automatic.length <= FOLD_AFTER
          ? h.div.class("grid gap-x-5 gap-y-2 sm:grid-cols-2").children(automatic.map(box))
          : // Sites translate their captions into many languages: those wait behind a click.
            h.details
              .class("rounded-lg border border-slate-300 px-3 py-2 dark:border-slate-700")
              .children(
                h.summary
                  .class("cursor-pointer text-sm font-medium")
                  .children(`Auto-generated (${automatic.length})`),
                h.div
                  .class("mt-2 grid max-h-48 gap-x-5 gap-y-2 overflow-y-auto sm:grid-cols-2")
                  .children(automatic.map(box)),
              ),
    );
};

/** What the lookup found, at the top: its picture, title and length. */
const summary = (h: Html.H<Message>, resolved: Resolved, url: string) =>
  h.div.class("flex items-start gap-3").children(
    resolved.thumbnail === null
      ? null
      : h.img
          .class("h-18 w-32 shrink-0 rounded-md bg-slate-200 object-cover dark:bg-slate-800")
          .attrs({
            src: resolved.thumbnail,
            // The title beside it says what it shows.
            alt: "",
            width: "128",
            height: "72",
            referrerpolicy: "no-referrer",
          }),
    h.div
      .class("min-w-0 flex-1")
      .children(
        h.h2
          .class("line-clamp-3 text-base font-semibold break-words")
          .children(resolved.title === "" ? "Untitled page" : resolved.title),
        resolved.uploader === null && resolved.durationSeconds === null
          ? null
          : h.p
              .class(HINT)
              .children(
                [
                  resolved.uploader,
                  resolved.durationSeconds === null
                    ? null
                    : formatDuration(resolved.durationSeconds),
                ]
                  .filter((part) => part !== null)
                  .join(" · "),
              ),
        h.p
          .class("mt-1 truncate font-mono text-xs text-slate-600 dark:text-slate-400")
          .attr("title", url)
          .children(url),
      ),
  );

/** What the step is told by its parent. */
const Props = Schema.Struct({
  pendingId: Schema.String,
  url: Schema.String,
  configured: Schema.Boolean,
  cookieAccess: Schema.Boolean,
});

/** The form for a page that was looked up. */
const form = (
  h: Html.H<Message>,
  model: Model,
  props: typeof Props.Type,
  resolved: Resolved,
  sending: boolean,
) => {
  const isFile = resolved.engine === "aria2";
  const media = chosenMedia(model, resolved, props.url);
  const fileName = model.fileName ?? resolved.suggestedName;
  return h.form
    .class("mt-5 space-y-4")
    .on(
      "submit",
      ConfirmPageMessage.SubmittedForm({
        engine: resolved.engine,
        fileName,
        media: isFile ? null : media,
      }),
    )
    .children(
      summary(h, resolved, props.url),
      isFile
        ? Notice(h, "info").children(
            "This address is a file, not a page with a video: Hoard downloads it as it is.",
            resolved.file?.sizeBytes === null || resolved.file?.sizeBytes === undefined
              ? ""
              : ` Size: ${shortSize(resolved.file.sizeBytes)}.`,
          )
        : [
            resolved.hasAudio
              ? h.fieldset
                  .key("kind")
                  .class("space-y-2")
                  .children(
                    legend(h, "Take"),
                    choice(h, {
                      type: "radio",
                      group: "kind",
                      value: "video",
                      label: "Video with sound",
                      checked: media.kind === "video",
                      onChange: ConfirmPageMessage.ChoseKind({ kind: "video" }),
                    }),
                    choice(h, {
                      type: "radio",
                      group: "kind",
                      value: "audio",
                      label: "Sound only",
                      checked: media.kind === "audio",
                      onChange: ConfirmPageMessage.ChoseKind({ kind: "audio" }),
                    }),
                  )
              : null,
            media.kind === "video" ? qualityChoice(h, resolved, media.maxHeight) : null,
            media.kind === "video" && resolved.subtitles.length > 0
              ? subtitleChoice(h, resolved.subtitles, media.subtitles ?? [])
              : null,
          ],
      field(h, {
        name: "name",
        label: "File name",
        hint: isFile ? null : "The extension follows what is saved.",
        control: (wiring) =>
          h.input
            .class(INPUT)
            .attrs({
              ...wiring,
              name: "fileName",
              type: "text",
              autocomplete: "off",
              spellcheck: "false",
              placeholder: "Chosen by the server",
            })
            .value(fileName)
            .on("input", ({ value }) => ConfirmPageMessage.UpdatedFileName({ value })),
      }),
      field(h, {
        name: "tags",
        label: "Tags",
        hint: "Separate tags with commas.",
        control: (wiring) =>
          h.input
            .class(INPUT)
            .attrs({ ...wiring, name: "tags", type: "text", autocomplete: "off" })
            .value(model.tags)
            .on("input", ({ value }) => ConfirmPageMessage.UpdatedTags({ value })),
      }),
      props.cookieAccess
        ? null
        : Notice(h, "warning").children(
            "Hoard may not read this site's cookies, so a page behind a login may fail. Allow it in the settings.",
          ),
      model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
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
  },
}).make({
  init: () => ({
    kind: null,
    maxHeight: null,
    subtitles: [],
    fileName: null,
    tags: "",
    error: null,
  }),
  update: {
    ChoseKind: ($, { kind }) => $.evolve({ kind: () => kind }),
    ChoseQuality: ($, { value }) => {
      const height = Number(value);
      return $.evolve({
        maxHeight: () => (Number.isInteger(height) && height > 0 ? height : null),
      });
    },
    ToggledSubtitle: ($, { lang, auto }) =>
      $.evolve({
        subtitles: (chosen) =>
          chosen.some((one) => one.lang === lang && one.auto === auto)
            ? chosen.filter((one) => one.lang !== lang || one.auto !== auto)
            : chosen.length >= MEDIA_LIMITS.subtitles
              ? chosen
              : [...chosen, { lang, auto }],
      }),
    UpdatedFileName: ($, { value }) => $.evolve({ fileName: () => value }),
    UpdatedTags: ($, { value }) => $.evolve({ tags: () => value }),
    SubmittedForm: ($, { engine, fileName, media }) =>
      $.evolve({ error: () => null }).run(
        AddPage.make({ pendingId: $.props.pendingId, fileName, tags: $.model.tags, engine, media }),
      ),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    SucceededAddPage: ($, { jobId }) => $.emit(ConfirmPageEvents.Added({ jobId })),
    FailedAddPage: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  view: (h, model) =>
    h.div.children(
      h.props.configured
        ? null
        : Notice(h, "warning", { className: "mt-5" }).children(
            "Set the server address and API key in the settings first.",
          ),
      AsyncResult.matchWithError(h.queries.lookup, {
        onInitial: () => waiting(h, "Looking the page up… This can take up to 45 seconds."),
        onError: ({ reason }) =>
          h.div.class("mt-5 space-y-3").children(
            Notice(h, "danger", { announce: true }).children(reason),
            button(h, {
              kind: "text",
              label: "Settings",
              onClick: ConfirmPageMessage.ClickedOpenSettings(),
            }),
          ),
        onDefect: () =>
          Notice(h, "danger", { announce: true, className: "mt-5" }).children(
            "Can't look the page up.",
          ),
        onSuccess: ({ value }) => form(h, model, h.props, value, h.isRunning(AddPage)),
      }),
    ),
});

/** The page step. Entry modules provide the platform. */
export const ConfirmPage = ConfirmPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LookupPage.layer, AddPage.layer, OpenSettings.layer).pipe(
      Layer.provide(JobsApi.layer),
    ),
  ),
);
