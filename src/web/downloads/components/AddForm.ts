/**
 * The add dialog: an address, how to download it (Auto, which the server looks
 * up when the job starts, a direct file, or a page of a streaming site with
 * what to take from it), an optional file name and tags,
 * and the server's answer. A child of the downloads page that owns its form: what was
 * typed, the request in flight and the refusal. The page opens it and hears
 * when it closes or adds.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { Job, JobEngine, LIMITS, MAX_HEIGHTS, Media } from "../../../domain/Job.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT, LABEL } from "../../../ui/tokens.ts";
import { parseTags } from "../list.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Rules of the add form. */
export const AddValidation = Validation.make(
  {
    url: {
      required: "Enter an address",
      rules: [
        [
          (url) => /^https?:\/\/\S+$/i.test(url.trim()) && URL.canParse(url.trim()),
          "Start with https:// or http://, such as https://example.com/file.iso",
        ],
      ],
    },
    fileName: {
      rules: [
        [
          (name) => name.trim().length <= LIMITS.fileNameLength,
          `At most ${LIMITS.fileNameLength} characters`,
        ],
      ],
    },
    tags: {
      rules: [
        [(text) => parseTags(text).length <= 32, "At most 32 tags"],
        [
          (text) => parseTags(text).every((tag) => tag.length <= LIMITS.tagLength),
          `Each tag at most ${LIMITS.tagLength} characters`,
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/** The fields of the add form. */
export const FieldName = Schema.Literals(["url", "fileName", "tags"]);

/** How to download: the engine, and for a streaming site what to take. Kept from one add to the next. */
export const AddChoice = Schema.Struct({
  engine: JobEngine,
  kind: Media.fields.kind,
  maxHeight: Media.fields.maxHeight,
});

/** Decoded form of {@link AddChoice}. */
export type AddChoice = typeof AddChoice.Type;

/** Auto, until the user picks how. */
const FIRST_CHOICE: AddChoice = { engine: "auto", kind: "video", maxHeight: null };

/** Facts the add dialog reacts to. */
export const AddFormMessage = UiSchema.TaggedEnum({
  ChangedField: { name: FieldName, value: Schema.String },
  ChoseEngine: { engine: JobEngine },
  ChoseKind: { kind: Media.fields.kind },
  ChoseHeight: { maxHeight: Media.fields.maxHeight },
  LeftField: { name: FieldName },
  ClosedDialog: {},
  SubmittedForm: {},
  SucceededAddJob: { job: Job },
  FailedAddJob: { status: Schema.Finite, reason: Schema.String },
});

/** Decoded form of {@link AddFormMessage}. */
export type AddFormMessage = typeof AddFormMessage.Type;

/** What the dialog tells the page. */
export const AddFormEvents = UiSchema.TaggedEnum({
  /** Closed without adding; what was typed is kept for next time. */
  Closed: {},
  Added: { job: Job },
  LostSession: {},
});

/** What the dialog says after a try. */
export const AddNotice = UiSchema.TaggedEnum({
  Idle: {},
  Refused: { reason: Schema.String },
});

/** The dialog's Model. */
export const AddModel = Schema.Struct({
  form: AddValidation.State,
  choice: AddChoice,
  adding: Schema.Boolean,
  notice: AddNotice,
});

/** Adds a download. The list refetches after it. */
export class AddJob extends Command.Service<AddJob>()("downloads/AddJob", {
  args: {
    url: Schema.String,
    fileName: Schema.String,
    tags: Schema.Array(Schema.String),
    engine: JobEngine,
    media: Schema.NullOr(Media),
  },
  success: AddFormMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return (input) =>
        api.create(input).pipe(
          Effect.match({
            onSuccess: (job) => AddFormMessage.SucceededAddJob({ job }),
            onFailure: ({ status, reason }) => AddFormMessage.FailedAddJob({ status, reason }),
          }),
        );
    }),
  );
}

/** Root of the add form, to focus its first invalid field. */
export const AddFormRef = Html.ref("AddForm", "form");

const blank = AddValidation.init({ url: "", fileName: "", tags: "" });

/** One field of the form: what it is called, hints at, and takes. */
interface FieldSpec {
  readonly name: typeof FieldName.Type;
  readonly label: string;
  readonly hint: string | null;
  readonly attrs: Readonly<Record<string, string>>;
}

/** What each field is called, hints at, and takes, for a direct file. */
const FIELDS: ReadonlyArray<FieldSpec> = [
  {
    name: "url",
    label: "Address",
    hint: null,
    attrs: {
      type: "url",
      required: "",
      inputmode: "url",
      autocomplete: "off",
      spellcheck: "false",
      autocapitalize: "none",
      autocorrect: "off",
      enterkeyhint: "go",
      autofocus: "",
      placeholder: "https://example.com/file.iso",
    },
  },
  {
    name: "fileName",
    label: "File name (optional)",
    hint: "Left empty, the name comes from the address.",
    attrs: {
      type: "text",
      autocomplete: "off",
      spellcheck: "false",
      autocapitalize: "none",
      enterkeyhint: "go",
      maxlength: String(LIMITS.fileNameLength),
      placeholder: "file.iso",
    },
  },
  {
    name: "tags",
    label: "Tags (optional)",
    hint: "Separate tags with commas, such as linux, iso.",
    attrs: {
      type: "text",
      autocomplete: "off",
      spellcheck: "false",
      autocapitalize: "none",
      enterkeyhint: "go",
      placeholder: "linux, iso",
    },
  },
];

/** The fields for a streaming site: the address is a page, the name comes from its title. */
const STREAMING_FIELDS: ReadonlyArray<FieldSpec> = FIELDS.map((spec) => {
  if (spec.name === "url") {
    return { ...spec, attrs: { ...spec.attrs, placeholder: "https://www.youtube.com/watch?v=…" } };
  }
  if (spec.name === "fileName") {
    return {
      ...spec,
      hint: "Left empty, the name comes from the video's title. The extension is set when it is saved.",
      attrs: { ...spec.attrs, placeholder: "My video" },
    };
  }
  return spec;
});

/** The fields for Auto: an address of either kind. */
const AUTO_FIELDS: ReadonlyArray<FieldSpec> = FIELDS.map((spec) => {
  if (spec.name === "url") {
    return { ...spec, attrs: { ...spec.attrs, placeholder: "https://…" } };
  }
  if (spec.name === "fileName") {
    return {
      ...spec,
      hint: "Left empty, the name comes from the file or the video's title.",
      attrs: { ...spec.attrs, placeholder: "" },
    };
  }
  return spec;
});

/** The fields for each way of downloading. */
const FIELDS_OF: Readonly<Record<JobEngine, ReadonlyArray<FieldSpec>>> = {
  auto: AUTO_FIELDS,
  aria2: FIELDS,
  ytdlp: STREAMING_FIELDS,
};

/** One radio and its label, after it. */
const option = (
  h: Html.H<AddFormMessage>,
  group: string,
  value: string,
  label: string,
  checked: boolean,
  chosen: AddFormMessage,
) => {
  const id = h.id(group, value);
  return h.div
    .key(value)
    .class("flex items-center gap-2.5")
    .children(
      h.input
        .class("size-4 shrink-0")
        .attrs({ id, type: "radio", name: `add-${group}`, value })
        .checked(checked)
        .on("change", () => chosen),
      h.label.class("text-sm").attr("for", id).children(label),
    );
};

/**
 * How to download: Auto, a direct file, or a streaming site with what to take
 * from it and the highest quality. Locked while the request is in flight.
 */
const choices = (h: Html.H<AddFormMessage>, model: typeof AddModel.Type) => {
  const { engine, kind, maxHeight } = model.choice;
  const locked = model.adding ? "" : undefined;
  const qualityHint = h.id("quality-hint");
  const engineHint = h.id("engine-hint");
  return h.div.class("space-y-4").children(
    h.fieldset
      .class("space-y-2 disabled:opacity-60")
      .attrs({ disabled: locked, "aria-describedby": engine === "auto" ? engineHint : undefined })
      .children(
        h.legend.class(`${LABEL} mb-1.5`).children("Download with"),
        option(
          h,
          "engine",
          "auto",
          "Auto",
          engine === "auto",
          AddFormMessage.ChoseEngine({ engine: "auto" }),
        ),
        option(
          h,
          "engine",
          "aria2",
          "Direct file",
          engine === "aria2",
          AddFormMessage.ChoseEngine({ engine: "aria2" }),
        ),
        option(
          h,
          "engine",
          "ytdlp",
          "Streaming site, such as YouTube",
          engine === "ytdlp",
          AddFormMessage.ChoseEngine({ engine: "ytdlp" }),
        ),
        engine !== "auto"
          ? null
          : h.p
              .key("engine-hint")
              .class(`text-xs ${HINT}`)
              .attr("id", engineHint)
              .children(
                "Hoard looks the address up as the download starts: a video page takes the best video with its sound, anything else is fetched as a file.",
              ),
      ),
    engine !== "ytdlp"
      ? null
      : h.fieldset
          .key("kind")
          .class("space-y-2 disabled:opacity-60")
          .attr("disabled", locked)
          .children(
            h.legend.class(`${LABEL} mb-1.5`).children("Take"),
            option(
              h,
              "kind",
              "video",
              "Video with sound",
              kind === "video",
              AddFormMessage.ChoseKind({ kind: "video" }),
            ),
            option(
              h,
              "kind",
              "audio",
              "Sound only, for music",
              kind === "audio",
              AddFormMessage.ChoseKind({ kind: "audio" }),
            ),
          ),
    engine !== "ytdlp" || kind !== "video"
      ? null
      : h.fieldset
          .key("quality")
          .class("space-y-2 disabled:opacity-60")
          .attrs({ disabled: locked, "aria-describedby": qualityHint })
          .children(
            h.legend.class(`${LABEL} mb-1.5`).children("Highest quality"),
            h.div.class("flex flex-wrap gap-x-5 gap-y-2").children(
              option(
                h,
                "quality",
                "best",
                "Best",
                maxHeight === null,
                AddFormMessage.ChoseHeight({ maxHeight: null }),
              ),
              MAX_HEIGHTS.map((height) =>
                option(
                  h,
                  "quality",
                  String(height),
                  `${height}p`,
                  maxHeight === height,
                  AddFormMessage.ChoseHeight({ maxHeight: height }),
                ),
              ),
            ),
            h.p
              .class(`text-xs ${HINT}`)
              .attr("id", qualityHint)
              .children(
                "Up to 1080p is saved as MP4. Above that, a site may only have formats saved as MKV.",
              ),
          ),
  );
};

/** The dialog, without its Layers, for tests. */
export const AddFormNoDeps = Html.component({
  name: "AddForm",
  props: Schema.Struct({ open: Schema.Boolean }),
  model: AddModel,
  message: AddFormMessage,
  events: AddFormEvents,
  // A saved `adding` would wait for a request that is not running after Back.
  restore: (model) => ({ ...model, adding: false, notice: AddNotice.Idle() }),
}).make({
  init: () => ({ form: blank, choice: FIRST_CHOICE, adding: false, notice: AddNotice.Idle() }),
  update: {
    ChangedField: ($, { name, value }) =>
      $.evolve({ form: AddValidation.change(name, value), notice: () => AddNotice.Idle() }),
    ChoseEngine: ($, { engine }) =>
      $.evolve({ choice: (choice) => ({ ...choice, engine }), notice: () => AddNotice.Idle() }),
    ChoseKind: ($, { kind }) => $.evolve({ choice: (choice) => ({ ...choice, kind }) }),
    ChoseHeight: ($, { maxHeight }) => $.evolve({ choice: (choice) => ({ ...choice, maxHeight }) }),
    LeftField: ($, { name }) => $.evolve({ form: AddValidation.blur(name) }),
    // Closing keeps what was typed, unless it is being sent; the next opening starts without
    // the last answer.
    ClosedDialog: ($) =>
      $.model.adding
        ? $.model
        : $.evolve({ notice: () => AddNotice.Idle() }).emit(AddFormEvents.Closed()),
    SubmittedForm: ($) => {
      const form = AddValidation.submit($.model.form);
      return Option.match(AddValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef })),
        onSome: ({ url, fileName, tags }) =>
          $.model.adding
            ? $.model
            : $.evolve({ form: () => form, adding: true, notice: () => AddNotice.Idle() }).run(
                AddJob.make({
                  url,
                  fileName: fileName ?? "",
                  tags: parseTags(tags ?? ""),
                  engine: $.model.choice.engine,
                  media:
                    $.model.choice.engine === "ytdlp"
                      ? { kind: $.model.choice.kind, maxHeight: $.model.choice.maxHeight }
                      : null,
                }),
              ),
      });
    },
    SucceededAddJob: ($, { job }) =>
      $.evolve({ form: () => blank, adding: false }).emit(AddFormEvents.Added({ job })),
    FailedAddJob: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ adding: false }).emit(AddFormEvents.LostSession())
        : $.evolve({ adding: false, notice: () => AddNotice.Refused({ reason }) }),
  },
  view: (h, model) => {
    const { fields } = AddValidation.validate(model.form);
    const specs = FIELDS_OF[model.choice.engine];
    /** One text field of the form. */
    const textField = ({ name, label, hint, attrs }: FieldSpec) =>
      field(h, {
        name,
        label,
        hint,
        hintClass: `text-xs ${HINT}`,
        error: firstError(fields[name]),
        className: "min-w-0 space-y-1.5",
        control: (wiring) =>
          h.input
            .class(INPUT)
            .attrs({
              ...attrs,
              ...wiring,
              name,
              readonly: model.adding ? "" : undefined,
            })
            .value(fields[name].value)
            .on("input", ({ value }) => AddFormMessage.ChangedField({ name, value }))
            .on("blur", AddFormMessage.LeftField({ name })),
      }).key(name);
    return modalDialog(h, {
      titleId: h.id("add-title"),
      title: "Add a download",
      open: h.props.open,
      onClose: AddFormMessage.ClosedDialog(),
      className: "add-dialog",
    }).children(
      h.form
        .ref(AddFormRef)
        .class("mt-4 space-y-4")
        .attrs({ novalidate: "", "aria-labelledby": h.id("add-title") })
        .on("submit", AddFormMessage.SubmittedForm())
        .children(
          // The address first, then how to download it, then the name and tags.
          specs.filter((spec) => spec.name === "url").map(textField),
          choices(h, model),
          specs.filter((spec) => spec.name !== "url").map(textField),
          // Always in the dialog, so screen readers hear what appears in it.
          liveRegion(h, "status").children(
            AddNotice.match(model.notice, {
              Idle: () => null,
              Refused: ({ reason }) => Notice(h, "danger").children(reason),
            }),
          ),
          dialogActions(h, "pt-2").children(
            button(h, {
              kind: "text",
              label: "Cancel",
              onClick: AddFormMessage.ClosedDialog(),
            }),
            button(h, {
              kind: "icon-text",
              tone: "primary",
              type: "submit",
              label: "Add download",
              busyLabel: "Adding…",
              icon: "add",
              busy: model.adding,
            }),
          ),
        ),
    );
  },
});

/** The add dialog with its Layers. The root provides the Eden client. */
export const AddForm = AddFormNoDeps.pipe(
  Component.provide(AddJob.layer.pipe(Layer.provide(JobsApi.layer))),
);
