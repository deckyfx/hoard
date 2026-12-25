/** The dialog that makes a category or changes one: its name, picture, extensions and folder. */
import { Html } from "effect/ui/html";

import { type Category, CATEGORY_ICONS, CATEGORY_LIMITS, OTHER } from "../../../domain/Category.ts";
import { CATEGORY_LOOK } from "../../../ui/categoryLook.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { field } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT, LABEL } from "../../../ui/tokens.ts";
import {
  CategoriesMessage,
  type CategoriesModel,
  type CategoryDraft,
  type H,
} from "../components/model.ts";
import { fieldsOf } from "../draft.ts";

/** Root of the form, to focus its first invalid field. */
export const CategoryFormRef = Html.ref("CategoryForm", "form");

/** The pictures as radio buttons: each is its tile, named for screen readers and as a tooltip. */
const pictures = (h: H, chosen: CategoryDraft["icon"]) =>
  h.fieldset.class("min-w-0").children(
    h.legend.class(`${LABEL} mb-1.5`).children("Picture"),
    h.div.class("flex flex-wrap gap-2").children(
      CATEGORY_ICONS.map((name) => {
        const look = CATEGORY_LOOK[name];
        const id = h.id("picture", name);
        return h.span
          .key(name)
          .class("relative")
          .children(
            // Over its tile and see-through, so a finger and a screen reader both find it there.
            h.input
              .class("peer absolute inset-0 z-1 size-full cursor-pointer opacity-0")
              .attrs({
                id,
                type: "radio",
                name: "icon",
                value: name,
                "aria-label": look.label,
                title: look.label,
              })
              .checked(name === chosen)
              .on("change", () => CategoriesMessage.ChoseIcon({ icon: name })),
            h.span
              .class(
                `grid size-10 place-items-center rounded-lg ring-1 ring-inset pointer-coarse:size-11 ${look.tint} outline-offset-2 outline-emerald-600 peer-checked:outline-2 peer-focus-visible:outline-3 dark:outline-emerald-400`,
              )
              .children(icon(h, look.icon)),
          );
      }),
    ),
  );

/** A text field of the draft. */
const textField = (
  h: H,
  model: CategoriesModel,
  options: {
    readonly name: "name" | "extensions" | "folder";
    readonly label: string;
    readonly hint: string;
    readonly value: string;
    readonly placeholder: string;
    readonly mono?: boolean;
    readonly required?: boolean;
    readonly maxlength?: number;
    readonly autofocus?: boolean;
  },
) =>
  field(h, {
    name: options.name,
    label: options.label,
    hint: options.hint,
    hintClass: `text-xs ${HINT}`,
    error: model.problem?.field === options.name ? model.problem.reason : null,
    control: (wiring) =>
      h.input
        .class(options.mono === true ? `${INPUT} font-mono` : INPUT)
        .attrs({
          ...wiring,
          name: options.name,
          type: "text",
          autocomplete: "off",
          autocapitalize: options.mono === true ? "none" : undefined,
          autocorrect: options.mono === true ? "off" : undefined,
          spellcheck: "false",
          required: options.required === true ? "" : undefined,
          maxlength: options.maxlength === undefined ? undefined : String(options.maxlength),
          autofocus: options.autofocus === true ? "" : undefined,
          placeholder: options.placeholder,
          readonly: model.saving ? "" : undefined,
        })
        .value(options.value)
        .on("input", ({ value }) => CategoriesMessage.ChangedField({ name: options.name, value }))
        .on("blur", CategoriesMessage.LeftField({ name: options.name })),
  });

/** The form's fields for a draft. */
const fields = (h: H, model: CategoriesModel, draft: CategoryDraft) => [
  textField(h, model, {
    name: "name",
    label: "Name",
    hint: `Up to ${CATEGORY_LIMITS.nameLength} characters.`,
    value: draft.name,
    placeholder: "Comics",
    required: true,
    maxlength: CATEGORY_LIMITS.nameLength,
    autofocus: true,
  }),
  pictures(h, draft.icon),
  draft.id === OTHER
    ? h.p
        .class(HINT)
        .children("This category takes whatever no other one does, so it has no extensions.")
    : textField(h, model, {
        name: "extensions",
        label: "File extensions",
        hint: "Separated by commas or spaces. An extension belongs to one category.",
        value: draft.extensions,
        placeholder: "cbz, cbr",
        mono: true,
      }),
  textField(h, model, {
    name: "folder",
    label: "Folder",
    hint: "One folder inside the download folder, made when it is needed. Left empty, files go to the download folder itself. Files already downloaded stay where they are.",
    value: fieldsOf(draft).folder,
    placeholder: "The download folder",
  }),
];

/** The dialog; it stays in the page, closed, so its live region is ready before it speaks. */
export const categoryDialog = (
  h: H,
  model: CategoriesModel,
  categories: ReadonlyArray<Category>,
) => {
  const { draft } = model;
  const titleId = h.id("category-title");
  // By the saved name: the typed one changes under the reader.
  const name = categories.find(({ id }) => id === draft?.id)?.name;
  return modalDialog(h, {
    titleId,
    title: name === undefined ? "New category" : `Edit ${name}`,
    open: draft !== null,
    onClose: CategoriesMessage.ClosedDialog(),
  }).children(
    h.form
      .ref(CategoryFormRef)
      .class("mt-4 space-y-4")
      .attrs({ novalidate: "", "aria-labelledby": titleId })
      .on("submit", CategoriesMessage.SubmittedCategory())
      .children(
        draft === null ? null : h.div.class("space-y-4").children(fields(h, model, draft)),
        // Always in the dialog, so screen readers hear a refusal as it appears.
        liveRegion(h, "status").children(
          model.notice._tag === "Refused"
            ? Notice(h, "danger").children(model.notice.reason)
            : null,
        ),
        dialogActions(h, "pt-2").children(
          button(h, { kind: "text", label: "Cancel", onClick: CategoriesMessage.ClosedDialog() }),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: draft?.id === null ? "Create category" : "Save changes",
            busyLabel: "Saving…",
            icon: "save",
            busy: model.saving,
          }),
        ),
      ),
  );
};
