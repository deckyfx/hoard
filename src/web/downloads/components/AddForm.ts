/**
 * The add dialog: an address, an optional file name and tags, and the
 * server's answer. A child of the downloads page that owns its form: what was
 * typed, the request in flight and the refusal. The page opens it and hears
 * when it closes or adds.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { Job, LIMITS } from "../../../domain/Job.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { parseTags } from "../list.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Rules of the add form. */
export const AddValidation = Validation.make(
  {
    url: {
      required: "Enter the address of a file",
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

/** Facts the add dialog reacts to. */
export const AddFormMessage = UiSchema.TaggedEnum({
  ChangedField: { name: FieldName, value: Schema.String },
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
  adding: Schema.Boolean,
  notice: AddNotice,
});

/** Adds a download. The list refetches after it. */
export class AddJob extends Command.Service<AddJob>()("downloads/AddJob", {
  args: { url: Schema.String, fileName: Schema.String, tags: Schema.Array(Schema.String) },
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

/** What each field is called, hints at, and takes. */
const FIELDS: ReadonlyArray<{
  readonly name: typeof FieldName.Type;
  readonly label: string;
  readonly hint: string | null;
  readonly attrs: Readonly<Record<string, string>>;
}> = [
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
  init: () => ({ form: blank, adding: false, notice: AddNotice.Idle() }),
  update: {
    ChangedField: ($, { name, value }) =>
      $.evolve({ form: AddValidation.change(name, value), notice: () => AddNotice.Idle() }),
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
                AddJob.make({ url, fileName: fileName ?? "", tags: parseTags(tags ?? "") }),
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
          FIELDS.map(({ name, label, hint, attrs }) =>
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
            }).key(name),
          ),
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
