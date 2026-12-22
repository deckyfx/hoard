/** The add dialog: an address, an optional file name and tags, and the server's answer. */
import { Html } from "effect/ui/html";

import { LIMITS } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { dialogTitle } from "../../shared/parts.ts";
import { DIALOG, ERROR, FAILURE, HINT, INPUT, LABEL } from "../../shared/styles.ts";
import {
  AddValidation,
  DownloadsMessage,
  type FieldName,
  type H,
  type Model,
  Notice,
} from "./model.ts";

/** Root of the add form, to focus its first invalid field. */
export const AddFormRef = Html.ref("AddForm", "form");

/** One labelled field with its hint and error. */
const field = (
  h: H,
  model: Model,
  name: typeof FieldName.Type,
  label: string,
  hint: string | null,
  attributes: Readonly<Record<string, string | undefined>>,
  onInput: (value: string) => DownloadsMessage,
) => {
  const state = AddValidation.validate(model.form).fields[name];
  const describedBy = [hint === null ? null : h.id(`${name}-hint`), h.id(`${name}-error`)]
    .filter((id) => id !== null)
    .join(" ");
  return h.div.class("min-w-0 space-y-1.5").children(
    h.label.class(LABEL).attr("for", h.id(name)).children(label),
    h.input
      .class(INPUT)
      .attrs({
        ...attributes,
        id: h.id(name),
        name,
        readonly: model.adding ? "" : undefined,
        "aria-invalid": state._tag === "Invalid" ? "true" : undefined,
        "aria-describedby": describedBy,
      })
      .value(state.value)
      .on("input", ({ value }) => onInput(value))
      .on("blur", DownloadsMessage.LeftField({ name })),
    hint === null
      ? null
      : h.p
          .class(`text-xs ${HINT}`)
          .attr("id", h.id(`${name}-hint`))
          .children(hint),
    h.p
      .class(ERROR)
      .attr("id", h.id(`${name}-error`))
      .children(state._tag === "Invalid" ? state.errors[0] : null),
  );
};

/** The dialog. It stays in the page, closed, so its live region is ready before it speaks. */
export const addDialog = (h: H, model: Model) =>
  h.dialog
    .class(`${DIALOG} add-dialog`)
    .attr("aria-labelledby", h.id("add-title"))
    .modal(model.addOpen)
    .on("cancel", DownloadsMessage.ClosedAddDialog())
    .on("close", DownloadsMessage.ClosedAddDialog())
    .children(
      dialogTitle(h, h.id("add-title"), "Add a download", DownloadsMessage.ClosedAddDialog()),
      h.form
        .ref(AddFormRef)
        .class("mt-4 space-y-4")
        .attrs({ novalidate: "", "aria-labelledby": h.id("add-title") })
        .on("submit", DownloadsMessage.SubmittedAddForm())
        .children(
          field(
            h,
            model,
            "url",
            "Address",
            null,
            {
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
            (value) => DownloadsMessage.ChangedUrl({ value }),
          ),
          field(
            h,
            model,
            "fileName",
            "File name (optional)",
            "Left empty, the name comes from the address.",
            {
              type: "text",
              autocomplete: "off",
              spellcheck: "false",
              autocapitalize: "none",
              enterkeyhint: "go",
              maxlength: String(LIMITS.fileNameLength),
              placeholder: "file.iso",
            },
            (value) => DownloadsMessage.ChangedFileName({ value }),
          ),
          field(
            h,
            model,
            "tags",
            "Tags (optional)",
            "Separate tags with commas, such as linux, iso.",
            {
              type: "text",
              autocomplete: "off",
              spellcheck: "false",
              autocapitalize: "none",
              enterkeyhint: "go",
              placeholder: "linux, iso",
            },
            (value) => DownloadsMessage.ChangedTags({ value }),
          ),
          // Always in the dialog, so screen readers hear what appears in it.
          h.div.attr("role", "status").children(
            Notice.match(model.notice, {
              Idle: () => null,
              Refused: ({ reason }) => h.p.class(FAILURE).children(reason),
            }),
          ),
          h.div.class("sheet-actions flex flex-wrap justify-end gap-2 pt-2").children(
            button(h, {
              kind: "text",
              label: "Cancel",
              onClick: DownloadsMessage.ClosedAddDialog(),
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
