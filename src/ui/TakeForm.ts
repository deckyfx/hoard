/**
 * What a lookup found and what to take from it, for the dashboard's Add URL
 * and the extension's window alike. A page: its picture, title, channel and
 * length beside the choices: Video or Audio only, a quality of those the page
 * offers with their estimated sizes, subtitles, the file name, and tags
 * with the suggested ones to click. A file: its name, size, type, host and whether it resumes,
 * with the file name and tags. Wide, the summary and the choices sit side by
 * side; narrow, one above the other: the caller makes a `@container` of what
 * holds it.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { type Media, MEDIA_LIMITS, type SubtitleChoice } from "../domain/Job.ts";
import type { Resolved, ResolvedSubtitle } from "../domain/Resolve.ts";
import { field } from "./form.ts";
import { icon } from "./icons.ts";
import { clockDuration, estimatedSize, shortSize } from "./media.ts";
import { Notice } from "./Notice.ts";
import { containerOf, hasTag, MP4_UP_TO, savedExtension, toggleTag } from "./takeModel.ts";
import { HINT, INPUT, LABEL } from "./tokens.ts";

/** A text field of the form, as its component keeps it. */
export interface TakeField<M> {
  readonly value: string;
  /** Its first error, or `null`; left out by a form that does not check it. */
  readonly error?: string | null;
  readonly onInput: (value: string) => M;
  readonly onBlur: M;
}

/** What {@link takeForm} draws, and what it says when something is chosen. */
export interface TakeFormOptions<M> {
  readonly resolved: Resolved;
  /** The address that was looked up. */
  readonly url: string;
  /** What would be taken now; see `mediaOf`. Only read for a page. */
  readonly media: Media;
  readonly fileName: TakeField<M>;
  readonly tags: TakeField<M>;
  /** While the download is being sent. */
  readonly disabled: boolean;
  readonly onKind: (kind: Media["kind"]) => M;
  readonly onHeight: (height: number | null) => M;
  readonly onSubtitle: (subtitle: SubtitleChoice) => M;
}

/** Automatic subtitle languages shown as they are; more are folded away. */
const FOLD_AFTER = 6;

/** A choice's radio or checkbox, with its label after it. */
const choice = <M>(
  h: Html.H<M>,
  options: {
    readonly type: "radio" | "checkbox";
    readonly group: string;
    readonly value: string;
    readonly label: View.Input<M, never>;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onChange: M;
    readonly className?: string;
  },
) => {
  const id = h.id(options.group, options.value);
  return h.div
    .key(options.value)
    .class(options.className ?? "flex items-center gap-2.5")
    .children(
      h.input
        .class("size-4 shrink-0 accent-emerald-700 disabled:opacity-50 dark:accent-emerald-500")
        .attrs({
          id,
          type: options.type,
          name: `take-${options.group}`,
          value: options.value,
          disabled: options.disabled === true ? "" : undefined,
        })
        .checked(options.checked)
        .on("change", () => options.onChange),
      h.label
        .class("min-w-0 flex-1 cursor-pointer text-sm")
        .attr("for", id)
        .children(options.label),
    );
};

/** A group of choices with its legend first. */
const group = <M>(h: Html.H<M>, key: string, legend: string, describedBy?: string) =>
  h.fieldset
    .key(key)
    .class("min-w-0 space-y-2")
    .attr("aria-describedby", describedBy)
    .children(h.legend.class(`${LABEL} mb-1.5`).children(legend));

/** One fact of a file, as a small chip. */
const chip = <M>(h: Html.H<M>, text: string, tone: "plain" | "good" | "warn" = "plain") =>
  h.span
    .key(text)
    .class(
      `inline-flex max-w-full items-center gap-1 truncate rounded-md px-2 py-0.5 text-xs font-medium ${
        tone === "good"
          ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
          : tone === "warn"
            ? "bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200"
            : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
      }`,
    )
    .children(tone === "good" ? icon(h, "check", { size: "size-3.5" }) : null, text);

/** The host of an address, or the address itself when it has none. */
const hostOf = (url: string): string => URL.parse(url)?.hostname ?? url;

/** The page's picture, title, channel, host and length. */
const pageSummary = <M>(h: Html.H<M>, resolved: Resolved, url: string) =>
  h.div.class("flex min-w-0 items-start gap-3 @2xl:flex-col").children(
    resolved.thumbnail === null
      ? null
      : h.div.class("relative w-32 shrink-0 @2xl:w-full").children(
          h.img
            .class("aspect-video w-full rounded-lg bg-slate-200 object-cover dark:bg-slate-800")
            .attrs({
              src: resolved.thumbnail,
              // The title beside it says what it shows.
              alt: "",
              width: "320",
              height: "180",
              loading: "lazy",
              referrerpolicy: "no-referrer",
            }),
          resolved.durationSeconds === null
            ? null
            : h.span
                .class(
                  "absolute right-1.5 bottom-1.5 rounded bg-slate-950/80 px-1.5 py-0.5 font-mono text-xs text-white tabular-nums",
                )
                .attr("aria-hidden", "true")
                .children(clockDuration(resolved.durationSeconds)),
        ),
    h.div.class("min-w-0 flex-1 space-y-1").children(
      h.h2
        .class("line-clamp-3 text-base font-semibold break-words")
        .attr("data-title", "")
        .children(resolved.title === "" ? "Untitled page" : resolved.title),
      h.p
        .class(`${HINT} break-words`)
        .attr("data-uploader", "")
        .children([resolved.uploader, hostOf(url)].filter((part) => part !== null).join(" · ")),
      // The picture shows the length; a screen reader hears it here.
      resolved.durationSeconds === null
        ? null
        : h.p
            .class(resolved.thumbnail === null ? `${HINT} tabular-nums` : "sr-only")
            .children(`Length ${clockDuration(resolved.durationSeconds)}`),
    ),
  );

/** Video or Audio only, as two radios side by side. */
const kindChoice = <M>(h: Html.H<M>, kind: Media["kind"], onKind: TakeFormOptions<M>["onKind"]) =>
  group(h, "kind", "Take").children(
    h.div.class("grid grid-cols-2 gap-2").children(
      (["video", "audio"] as const).map((value) =>
        choice(h, {
          type: "radio",
          group: "kind",
          value,
          label: value === "video" ? "Video" : "Audio only",
          checked: kind === value,
          onChange: onKind(value),
          className: `flex items-center gap-2.5 rounded-lg border px-3 py-2 ${
            kind === value
              ? "border-emerald-600 bg-emerald-50 dark:border-emerald-400 dark:bg-emerald-950/50"
              : "border-slate-300 dark:border-slate-700"
          }`,
        }),
      ),
    ),
  );

/** `MP4 · ~420 MB`, or what of it is known. */
const qualityDetail = (container: string | null, bytes: number | null): string =>
  [container?.toUpperCase() ?? null, bytes === null ? "size unknown" : estimatedSize(bytes)]
    .filter((part) => part !== null)
    .join(" · ");

/** The heights the page offers, each with what it would save, tallest first. */
const qualityChoice = <M>(
  h: Html.H<M>,
  { resolved, media, onHeight }: Pick<TakeFormOptions<M>, "resolved" | "media" | "onHeight">,
) => {
  const hint = h.id("quality-hint");
  const tall = resolved.heights.some((each) => each > MP4_UP_TO);
  const rows =
    resolved.qualities.length === 0
      ? [
          choice(h, {
            type: "radio",
            group: "quality",
            value: "best",
            label: [
              h.span.class("font-medium").children("Best available"),
              " ",
              h.span.class(`ml-1 ${HINT}`).children("The site does not list its qualities"),
            ],
            checked: true,
            onChange: onHeight(null),
          }),
        ]
      : resolved.qualities.map((quality) =>
          choice(h, {
            type: "radio",
            group: "quality",
            value: String(quality.height),
            label: [
              h.span.class("font-medium tabular-nums").children(`${quality.height}p`),
              " ",
              h.span.class(`ml-2 ${HINT} tabular-nums`).children(
                // As this height would be saved with the subtitles chosen now.
                qualityDetail(
                  containerOf({ ...media, maxHeight: quality.height }, resolved),
                  quality.bytes,
                ),
              ),
            ],
            checked: media.maxHeight === quality.height,
            onChange: onHeight(quality.height),
            className:
              "flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-slate-900/5 dark:hover:bg-white/5",
          }),
        );
  return group(h, "quality", "Quality", tall ? hint : undefined).children(
    h.div.class("-mx-2 grid gap-0.5").children(rows),
    tall
      ? h.p
          .class(`text-xs ${HINT}`)
          .attr("id", hint)
          .children(
            "1440p and above may be saved as MKV. With subtitles, 1080p or below keeps the video MP4.",
          )
      : null,
  );
};

/** What Audio only saves. */
const audioLine = <M>(h: Html.H<M>, resolved: Resolved) =>
  h.p
    .key("audio")
    .class("text-sm")
    .attr("data-audio", "")
    .children(
      "Saves the sound as it is served, with its cover and tags: ",
      h.span
        .class("font-medium tabular-nums")
        .children(qualityDetail(resolved.audio?.ext ?? null, resolved.audio?.bytes ?? null)),
    );

/** The subtitles to embed: those the site was given, then its automatic ones, folded away. */
const subtitleChoice = <M>(
  h: Html.H<M>,
  offered: ReadonlyArray<ResolvedSubtitle>,
  chosen: ReadonlyArray<SubtitleChoice>,
  onSubtitle: TakeFormOptions<M>["onSubtitle"],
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
      onChange: onSubtitle({ lang: subtitle.lang, auto: subtitle.auto }),
    });
  const given = offered.filter(({ auto }) => !auto);
  const automatic = offered.filter(({ auto }) => auto);
  const hint = h.id("subtitles-hint");
  return group(h, "subtitles", "Subtitles", hint).children(
    h.p
      .class(`text-xs ${HINT}`)
      .attr("id", hint)
      .children(`Embedded in the video. Up to ${MEDIA_LIMITS.subtitles}.`),
    given.length === 0
      ? null
      : h.div.class("grid gap-x-5 gap-y-2 @lg:grid-cols-2").children(given.map(box)),
    automatic.length === 0
      ? null
      : automatic.length <= FOLD_AFTER
        ? h.div.class("grid gap-x-5 gap-y-2 @lg:grid-cols-2").children(automatic.map(box))
        : // Sites translate their captions into many languages: those wait behind a click.
          h.details
            .class("rounded-lg border border-slate-300 px-3 py-2 dark:border-slate-700")
            .children(
              h.summary
                .class("cursor-pointer text-sm font-medium")
                .children(`Auto-generated (${automatic.length})`),
              h.div
                .class("mt-2 grid max-h-48 gap-x-5 gap-y-2 overflow-y-auto @lg:grid-cols-2")
                .children(automatic.map(box)),
            ),
  );
};

/** The file name field, with the extension what is saved ends in after it when known. */
const nameField = <M>(
  h: Html.H<M>,
  name: TakeField<M>,
  options: { readonly suffix: string | null; readonly hint: string | null },
) => {
  return field(h, {
    name: "fileName",
    label: "File name",
    hint: options.hint,
    hintClass: `text-xs ${HINT}`,
    ...(name.error === undefined ? {} : { error: name.error }),
    className: "min-w-0 space-y-1.5",
    control: (wiring) =>
      h.div.class("flex min-w-0 items-stretch").children(
        h.input
          .class(`${INPUT} min-w-0 ${options.suffix === null ? "" : "rounded-r-none"}`)
          .attrs({
            ...wiring,
            name: "fileName",
            type: "text",
            autocomplete: "off",
            spellcheck: "false",
            autocapitalize: "none",
            maxlength: "255",
            placeholder: "Chosen by the server",
          })
          .value(name.value)
          .on("input", ({ value }) => name.onInput(value))
          .on("blur", name.onBlur),
        options.suffix === null
          ? null
          : h.span
              .class(
                "inline-flex shrink-0 items-center rounded-r-lg border border-l-0 border-slate-500 bg-slate-100 px-3 font-mono text-sm text-slate-600 dark:border-slate-400 dark:bg-slate-900 dark:text-slate-300",
              )
              .attr("data-extension", "")
              .children(`.${options.suffix}`),
      ),
  });
};

/** The tags, with the suggested ones under them: each a button that adds it, or takes it away. */
const tagsField = <M>(
  h: Html.H<M>,
  { tags, resolved, disabled }: Pick<TakeFormOptions<M>, "tags" | "resolved" | "disabled">,
) =>
  h.div.class("min-w-0 space-y-2").children(
    field(h, {
      name: "tags",
      label: "Tags (optional)",
      hint: "Separate tags with commas, such as linux, iso.",
      hintClass: `text-xs ${HINT}`,
      ...(tags.error === undefined ? {} : { error: tags.error }),
      className: "min-w-0 space-y-1.5",
      control: (wiring) =>
        h.input
          .class(INPUT)
          .attrs({
            ...wiring,
            name: "tags",
            type: "text",
            autocomplete: "off",
            spellcheck: "false",
            autocapitalize: "none",
            placeholder: "linux, iso",
          })
          .value(tags.value)
          .on("input", ({ value }) => tags.onInput(value))
          .on("blur", tags.onBlur),
    }),
    resolved.suggestedTags.length === 0
      ? null
      : h.div
          .class("flex flex-wrap gap-1.5")
          .attrs({ role: "group", "aria-label": "Suggested tags" })
          .children(
            resolved.suggestedTags.map((tag) => {
              const chosen = hasTag(tags.value, tag);
              return h.button
                .key(tag)
                .class(
                  `inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium ${
                    chosen
                      ? "border-emerald-600 bg-emerald-50 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200"
                      : "border-slate-300 hover:bg-slate-900/5 dark:border-slate-700 dark:hover:bg-white/5"
                  }`,
                )
                .attrs({
                  type: "button",
                  "aria-pressed": chosen ? "true" : "false",
                  disabled: disabled ? "" : undefined,
                })
                .on("click", tags.onInput(toggleTag(tags.value, tag)))
                .children(
                  icon(h, chosen ? "check" : "add", { size: "size-3" }),
                  h.span.class("truncate").children(tag),
                );
            }),
          ),
  );

/** The form for a page with media. */
const videoDetails = <M>(h: Html.H<M>, options: TakeFormOptions<M>) => {
  const { resolved, url, media, fileName, disabled } = options;
  return h.div.class("grid gap-5 @2xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]").children(
    pageSummary(h, resolved, url),
    h.fieldset
      .class("min-w-0 space-y-5 disabled:opacity-60")
      .attr("disabled", disabled ? "" : undefined)
      .children(
        resolved.hasAudio ? kindChoice(h, media.kind, options.onKind) : null,
        media.kind === "video" ? qualityChoice(h, options) : audioLine(h, resolved),
        media.kind === "video" && resolved.subtitles.length > 0
          ? subtitleChoice(h, resolved.subtitles, media.subtitles ?? [], options.onSubtitle)
          : null,
        nameField(h, fileName, {
          suffix: savedExtension(media, resolved),
          hint: "Left empty, the name comes from the title.",
        }),
        tagsField(h, options),
      ),
  );
};

/** A content type that is a web page rather than a file. */
const WEB_PAGE = /^(?:text\/html|application\/xhtml\+xml)$/i;

/** The file's name, size, type, host and whether it resumes. */
const fileSummary = <M>(
  h: Html.H<M>,
  { resolved, url, fileName }: Pick<TakeFormOptions<M>, "resolved" | "url" | "fileName">,
) => {
  const file = resolved.file;
  const name = fileName.value.trim() || resolved.suggestedName || hostOf(url);
  return h.div
    .class(
      "flex min-w-0 items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60",
    )
    .attr("data-file", "")
    .children(
      h.div
        .class(
          "grid size-12 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
        )
        .children(icon(h, "file", { size: "size-6" })),
      h.div
        .class("min-w-0 flex-1 space-y-1.5")
        .children(
          h.h2.class("truncate text-base font-semibold").attr("title", name).children(name),
          h.div
            .class("flex flex-wrap gap-1.5")
            .children(
              file?.resumable === true
                ? chip(h, "Resumable", "good")
                : file?.resumable === false
                  ? chip(h, "Can't resume: starts over if stopped", "warn")
                  : chip(h, "Resuming unknown"),
              chip(h, file?.contentType ?? "Type unknown"),
              chip(h, file?.host ?? hostOf(url)),
            ),
        ),
      h.p
        .class("shrink-0 text-right text-lg font-semibold tabular-nums")
        .attr("data-size", "")
        .children(
          file?.sizeBytes === null || file?.sizeBytes === undefined
            ? h.span.class(`text-sm font-normal ${HINT}`).children("Size unknown")
            : shortSize(file.sizeBytes),
        ),
    );
};

/** The form for a file. */
const fileDetails = <M>(h: Html.H<M>, options: TakeFormOptions<M>) =>
  h.div.class("space-y-5").children(
    fileSummary(h, options),
    WEB_PAGE.test(options.resolved.file?.contentType ?? "")
      ? Notice(h, "warning").children(
          "This is a web page, and Hoard found no video or sound on it. Downloading saves the page itself.",
        )
      : null,
    h.fieldset
      .class("min-w-0 space-y-5 disabled:opacity-60")
      .attr("disabled", options.disabled ? "" : undefined)
      .children(
        nameField(h, options.fileName, { suffix: null, hint: "Left empty, the server names it." }),
        tagsField(h, options),
      ),
  );

/** What to take from what was looked up: a page's choices, or a file's facts. */
export const takeForm = <M>(h: Html.H<M>, options: TakeFormOptions<M>) =>
  options.resolved.engine === "aria2" ? fileDetails(h, options) : videoDetails(h, options);
