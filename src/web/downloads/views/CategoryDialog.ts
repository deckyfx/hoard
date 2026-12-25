/** The dialog that puts one download in another category. */
import type { Category } from "../../../domain/Category.ts";
import type { Job } from "../../../domain/Job.ts";
import { CATEGORY_LOOK } from "../../../ui/categoryLook.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { jobName, waiting } from "../../shared/parts.ts";
import { DownloadsMessage, type H, type Model } from "../components/model.ts";

/** What happens to the download's file. */
const fileNote = (job: Job, sorted: boolean): string => {
  if (job.state === "done") {
    return sorted ? "Its file moves to that category's folder." : "Its file stays where it is.";
  }
  return sorted
    ? "Its file goes to that category's folder once it is finished."
    : "Its file goes to the download folder once it is finished.";
};

/** One category as a radio button, with its picture and its folder. */
const choice = (h: H, category: Category, chosen: boolean, sorted: boolean) => {
  const look = CATEGORY_LOOK[category.icon];
  return h.label
    .key(category.id)
    .class(
      "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-900/5 has-checked:bg-emerald-50 dark:hover:bg-white/5 dark:has-checked:bg-emerald-950/50",
    )
    .children(
      h.input
        .class("size-4 shrink-0 accent-emerald-700 dark:accent-emerald-500")
        .attrs({ type: "radio", name: "category", value: category.id })
        .checked(chosen)
        .on("change", () => DownloadsMessage.ChoseCategory({ category: category.id })),
      h.span
        .class(`file-tile ring-1 ring-inset ${look.tint}`)
        .attr("aria-hidden", "true")
        .children(icon(h, look.icon, { size: "size-4.5" })),
      h.span.class("min-w-0 flex-1 truncate text-sm font-medium").children(category.name),
      sorted && category.folder !== "" && category.folder !== category.name
        ? h.span.class(`truncate ${HINT}`).children(category.folder)
        : null,
    );
};

/** The dialog; it stays in the page, closed, while no download's category is being changed. */
export const categoryDialog = (
  h: H,
  open: Model["categorizing"],
  jobs: ReadonlyArray<Job>,
  categories: ReadonlyArray<Category> | null,
  /** Why the categories could not be listed; `null` while they may still come. */
  unlisted: string | null,
  /** Finished downloads go to their category's folder. */
  sorted: boolean,
) => {
  const titleId = h.id("category-title");
  const noteId = h.id("category-note");
  const known = categories?.some(({ id }) => id === open?.category) === true;
  const job = jobs.find(({ id }) => id === open?.id);
  return modalDialog(h, {
    titleId,
    title: "Category",
    open: open !== null,
    onClose: DownloadsMessage.ClosedCategoryDialog(),
    describedBy: noteId,
  }).children(
    h.form
      .attr("aria-labelledby", titleId)
      .on("submit", DownloadsMessage.SubmittedCategory())
      .children(
        h.p
          .class(`mt-1 break-words ${HINT}`)
          .attr("id", noteId)
          .children(job === undefined ? "" : `${jobName(job)}. ${fileNote(job, sorted)}`),
        h.div
          .class("mt-3 -mx-2 grid gap-0.5")
          .attrs({ role: "radiogroup", "aria-labelledby": titleId })
          .children(
            open === null
              ? null
              : categories?.map((category) =>
                  choice(h, category, category.id === open.category, sorted),
                ),
          ),
        // Always there, so screen readers hear what appears in it.
        liveRegion(h, "status").children(
          open === null || known
            ? null
            : categories !== null
              ? Notice(h, "danger").children("Its category is gone. Pick another one.")
              : unlisted !== null
                ? Notice(h, "danger").children(unlisted)
                : waiting(h, "Loading categories…"),
        ),
        dialogActions(h).children(
          button(h, {
            kind: "text",
            label: "Cancel",
            onClick: DownloadsMessage.ClosedCategoryDialog(),
          }),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Save",
            icon: "save",
            disabled: !known,
          }),
        ),
      ),
  );
};
