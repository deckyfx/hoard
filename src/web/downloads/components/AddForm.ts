/**
 * The add dialog, in two steps. Step 1 asks only for the address; Continue
 * looks it up on the server. Step 2 shows what it is: a page with media
 * (Download video) with what to take from it, or a file (Download file) with
 * its size and whether it resumes, then the name and the category. Back returns to
 * step 1 with the address as typed. A child of the downloads page that owns
 * its form: what was typed, the requests in flight and the refusals. The page
 * opens it and hears when it closes or adds.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { Command, Component, type Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { Category } from "../../../domain/Category.ts";
import { JobEngine, Media } from "../../../domain/Job.ts";
import { dialogActions, dialogTitle, modalDialog } from "../../../ui/Dialog.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { takeForm } from "../../../ui/TakeForm.ts";
import {
  categoryOf,
  downloadLabel,
  mediaOf,
  NO_CHOICES,
  sentCategory,
  suggestedNameOf,
  toggleSubtitle,
} from "../../../ui/takeModel.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { AddFormEvents, AddFormMessage, AddModel, AddNotice, AddValidation } from "./addModel.ts";

export { AddFormEvents, AddFormMessage, AddModel, AddNotice, AddValidation } from "./addModel.ts";

/** Adds a download. The list refetches after it. */
export class AddJob extends Command.Service<AddJob>()("downloads/AddJob", {
  args: {
    url: Schema.String,
    fileName: Schema.String,
    /** `null` leaves it to the server. */
    category: Schema.NullOr(Schema.String),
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

/** Looks the address up on the server: what it is, and what can be taken from it. */
export class LookUpAddress extends Command.Service<LookUpAddress>()("downloads/LookUpAddress", {
  args: { url: Schema.String },
  success: AddFormMessage,
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ url }) =>
        api.resolve(url).pipe(
          Effect.match({
            onSuccess: (resolved) => AddFormMessage.SucceededLookup({ url, resolved }),
            onFailure: ({ status, reason }) => AddFormMessage.FailedLookup({ status, reason }),
          }),
        );
    }),
  );
}

/** Root of the add form, to focus its first invalid field. */
export const AddFormRef = Html.ref("AddForm", "form");

const blank = AddValidation.init({ url: "", fileName: "" });

/** The dialog's Model before anything is typed. */
const fresh: AddModel = {
  form: blank,
  step: "address",
  looking: false,
  resolved: null,
  ...NO_CHOICES,
  adding: false,
  notice: AddNotice.Idle(),
};

/**
 * The address field of step 1. Checked on Continue only: a check on leaving it
 * would fault an empty field as Cancel is pressed.
 */
const addressField = (h: Html.H<AddFormMessage>, model: AddModel) => {
  const { fields } = AddValidation.validate(model.form);
  return field(h, {
    name: "url",
    label: "Address",
    hint: "A page of a video site, or a file. Hoard looks it up first, then shows what it found.",
    hintClass: `text-xs ${HINT}`,
    error: firstError(fields.url),
    className: "min-w-0 space-y-1.5",
    control: (wiring) =>
      h.input
        .class(INPUT)
        .attrs({
          ...wiring,
          name: "url",
          type: "url",
          required: "",
          inputmode: "url",
          autocomplete: "off",
          spellcheck: "false",
          autocapitalize: "none",
          autocorrect: "off",
          enterkeyhint: "go",
          autofocus: "",
          placeholder: "https://…",
          "aria-busy": model.looking ? "true" : undefined,
        })
        .value(fields.url.value)
        .on("input", ({ value }) => AddFormMessage.ChangedField({ name: "url", value })),
  });
};

/** The file name, for the shared form. */
const nameField = <A extends string>(state: Validation.Field<A>) => ({
  value: state.value,
  error: firstError(state),
  onInput: (value: string) => AddFormMessage.ChangedField({ name: "fileName", value }),
  onBlur: AddFormMessage.LeftField({ name: "fileName" }),
});

/** The dialog's title on each step. */
const titleOf = (model: AddModel): string =>
  model.resolved === null
    ? "Add a download"
    : model.resolved.engine === "aria2"
      ? "Download file"
      : "Download video";

/** The dialog, without its Layers, for tests. */
export const AddFormNoDeps = Html.component({
  name: "AddForm",
  props: Schema.Struct({
    open: Schema.Boolean,
    /** What a download can be put in; `null` while not known, which leaves it to the server. */
    categories: Schema.NullOr(Schema.Array(Category)),
  }),
  model: AddModel,
  message: AddFormMessage,
  events: AddFormEvents,
  // A saved request in flight would wait for one that is not running after Back.
  restore: (model) => ({ ...model, looking: false, adding: false, notice: AddNotice.Idle() }),
}).make({
  init: () => fresh,
  update: {
    // While a lookup or an add runs, what is typed is put back: the request is for the old values.
    ChangedField: ($, { name, value }) =>
      $.model.looking || $.model.adding
        ? $.model
        : $.evolve({ form: AddValidation.change(name, value), notice: () => AddNotice.Idle() }),
    LeftField: ($, { name }) => $.evolve({ form: AddValidation.blur(name) }),
    // Closing keeps what was typed, unless it is being sent, but not its errors.
    // The answer goes too: the page may have changed by the next opening, which starts on step 1.
    ClosedDialog: ($) =>
      $.model.adding || $.model.looking
        ? $.model
        : $.evolve({
            form: ({ values }) => AddValidation.init(values),
            step: "address",
            resolved: () => null,
            notice: () => AddNotice.Idle(),
          }).emit(AddFormEvents.Closed()),
    SubmittedAddress: ($) => {
      if ($.model.looking) return $.model;
      const form = AddValidation.submit($.model.form);
      const { url } = AddValidation.validate(form).fields;
      // Only what this step shows counts: a kept name that breaks a rule is for step 2 to say.
      return url._tag === "Invalid"
        ? $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef }))
        : $.evolve({ form: () => form, looking: true, notice: () => AddNotice.Idle() }).run(
            LookUpAddress.make({ url: url.value.trim() }),
          );
    },
    // The answer fills the name with what the server suggests; what was chosen before goes,
    // as the address may be another one now.
    SucceededLookup: ($, { url, resolved }) =>
      $.evolve({
        looking: false,
        step: "details",
        resolved: () => resolved,
        kind: () => null,
        height: () => null,
        subtitles: () => [],
        category: () => null,
        form: () => AddValidation.init({ url, fileName: suggestedNameOf(resolved) }),
      }),
    FailedLookup: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ looking: false }).emit(AddFormEvents.LostSession())
        : $.evolve({ looking: false, notice: () => AddNotice.Refused({ reason }) }),
    ClickedBack: ($) =>
      $.model.adding
        ? $.model
        : $.evolve({ step: "address", resolved: () => null, notice: () => AddNotice.Idle() }),
    ChoseKind: ($, { kind }) => $.evolve({ kind: () => kind }),
    ChoseHeight: ($, { height }) => $.evolve({ height: () => height }),
    ToggledSubtitle: ($, { lang, auto }) =>
      $.evolve({
        subtitles: (chosen) => toggleSubtitle(chosen, { lang, auto }),
      }),
    ChoseCategory: ($, { category }) => $.evolve({ category: () => category }),
    SubmittedForm: ($) => {
      const resolved = $.model.resolved;
      if (resolved === null || $.model.adding) return $.model;
      const form = AddValidation.submit($.model.form);
      return Option.match(AddValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef })),
        onSome: ({ url, fileName = "" }) => {
          const media = mediaOf($.model, resolved, url);
          return $.evolve({ form: () => form, adding: true, notice: () => AddNotice.Idle() }).run(
            AddJob.make({
              url,
              fileName,
              category: sentCategory($.model, $.props.categories, { resolved, media, fileName }),
              engine: resolved.engine,
              media: resolved.engine === "ytdlp" ? media : null,
            }),
          );
        },
      });
    },
    SucceededAddJob: ($, { job }) =>
      $.evolve({
        form: () => blank,
        step: "address",
        looking: false,
        resolved: () => null,
        kind: () => null,
        height: () => null,
        subtitles: () => [],
        category: () => null,
        adding: false,
        notice: () => AddNotice.Idle(),
      }).emit(AddFormEvents.Added({ job })),
    FailedAddJob: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ adding: false }).emit(AddFormEvents.LostSession())
        : $.evolve({ adding: false, notice: () => AddNotice.Refused({ reason }) }),
  },
  view: (h, model) => {
    const titleId = h.id("add-title");
    const resolved = model.step === "details" ? model.resolved : null;
    const { fields } = AddValidation.validate(model.form);
    const url = fields.url.value.trim();
    const { categories } = h.props;
    return modalDialog(h, {
      titleId,
      // Drawn in the header below, so it stays in sight while the body scrolls.
      title: null,
      open: h.props.open,
      onClose: AddFormMessage.ClosedDialog(),
      className: resolved === null ? "add-dialog" : "add-dialog add-dialog-wide",
    }).children(
      h.div
        .class("add-head")
        .children(
          dialogTitle(h, titleId, titleOf({ ...model, resolved }), AddFormMessage.ClosedDialog()),
          resolved === null
            ? null
            : h.p
                .class("mt-1 truncate font-mono text-xs text-slate-600 dark:text-slate-400")
                .attrs({ title: url, "data-address": "" })
                .children(url),
        ),
      h.form
        .ref(AddFormRef)
        .class("add-form")
        .attrs({ novalidate: "", "aria-labelledby": titleId })
        .on(
          "submit",
          resolved === null ? AddFormMessage.SubmittedAddress() : AddFormMessage.SubmittedForm(),
        )
        .children(
          h.div.class("add-body @container space-y-4").children(
            resolved === null
              ? addressField(h, model)
              : takeForm(h, {
                  resolved,
                  url,
                  media: mediaOf(model, resolved, url),
                  fileName: nameField(fields.fileName),
                  category:
                    categories === null
                      ? null
                      : {
                          categories,
                          chosen: categoryOf(model, categories, {
                            resolved,
                            media: mediaOf(model, resolved, url),
                            fileName: fields.fileName.value,
                          }),
                          onChoose: (category) => AddFormMessage.ChoseCategory({ category }),
                        },
                  disabled: model.adding,
                  onKind: (kind) => AddFormMessage.ChoseKind({ kind }),
                  onHeight: (height) => AddFormMessage.ChoseHeight({ height }),
                  onSubtitle: (subtitle) => AddFormMessage.ToggledSubtitle(subtitle),
                }),
            // Always in the dialog, so screen readers hear what appears in it.
            liveRegion(h, "status").children(
              AddNotice.match(model.notice, {
                Idle: () => null,
                Refused: ({ reason }) => Notice(h, "danger").children(reason),
              }),
            ),
          ),
          // Each button keeps its own element: one reused as another (Cancel as the next step's
          // submit) would take the click's default action, and submit the form as it closes.
          dialogActions(h, "add-foot").children(
            resolved === null
              ? null
              : button(h, {
                  kind: "text",
                  key: "back",
                  label: "Back",
                  disabled: model.adding,
                  onClick: AddFormMessage.ClickedBack(),
                  className: "mr-auto",
                }),
            button(h, {
              kind: "text",
              key: "cancel",
              label: "Cancel",
              onClick: AddFormMessage.ClosedDialog(),
            }),
            resolved === null
              ? button(h, {
                  kind: "icon-text",
                  tone: "primary",
                  type: "submit",
                  key: "continue",
                  label: "Continue",
                  busyLabel: "Looking it up…",
                  icon: "next",
                  busy: model.looking,
                })
              : button(h, {
                  kind: "icon-text",
                  tone: "primary",
                  type: "submit",
                  key: "download",
                  label: downloadLabel(mediaOf(model, resolved, url), resolved),
                  busyLabel: "Adding…",
                  icon: "download",
                  busy: model.adding,
                }),
          ),
        ),
    );
  },
});

/** The add dialog with its Layers. The root provides the Eden client. */
export const AddForm = AddFormNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(AddJob.layer, LookUpAddress.layer).pipe(Layer.provide(JobsApi.layer)),
  ),
);
