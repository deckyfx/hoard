import { Layer, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { ApiError } from "../../../domain/ApiError.ts";
import { tidyCategory } from "../../../domain/Category.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { ListJobs } from "../../downloads/queries/ListJobs.ts";
import { jobsOf } from "../../downloads/selection.ts";
import { JobsApi } from "../../downloads/services/JobsApi.ts";
import { SaveSettings } from "../../settings/commands.ts";
import { GetSettings } from "../../settings/queries/GetSettings.ts";
import { SettingsApi } from "../../settings/services/SettingsApi.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, settingsLink, topBar, viewHeader } from "../../shell/Panel.ts";
import { DeleteCategory, SaveCategory } from "../commands.ts";
import { draftOf, fieldsOf, NEW_DRAFT, problemOf } from "../draft.ts";
import { categoriesOf, ListCategories } from "../queries/ListCategories.ts";
import { CategoriesApi } from "../services/CategoriesApi.ts";
import { categoryDialog, CategoryFormRef } from "../views/CategoryDialog.ts";
import { categoryTable } from "../views/CategoryTable.ts";
import { deleteDialog } from "../views/DeleteDialog.ts";
import { sortCard } from "../views/SortCard.ts";
import { CategoriesEvents, CategoriesMessage, CategoriesModel, CategoriesNotice } from "./model.ts";

export { CategoriesEvents, CategoriesMessage } from "./model.ts";

const INITIAL: CategoriesModel = {
  draft: null,
  problem: null,
  saving: false,
  deleting: null,
  notice: CategoriesNotice.Idle(),
  sort: null,
  sortChoice: 0,
};

/** Says the sign-in is gone when a query finds it so. */
const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut)
    ? CategoriesMessage.LostSession()
    : undefined;

/** The Categories page, without its Layers, for tests. */
export const CategoriesPageNoDeps = Html.component({
  name: "CategoriesPage",
  model: CategoriesModel,
  message: CategoriesMessage,
  events: CategoriesEvents,
  queries: {
    categories: { query: ListCategories, args: () => ({}), onChange: lostSession },
    settings: { query: GetSettings, args: () => ({}), onChange: lostSession },
    // The question before a delete counts the category's downloads.
    jobs: { query: ListJobs, args: () => ({}), onChange: lostSession },
  },
  // Back and forward bring back no dialog, and nothing in flight.
  restore: () => INITIAL,
}).make({
  init: () => INITIAL,
  update: {
    ClickedNew: ($) =>
      $.evolve({
        draft: () => NEW_DRAFT,
        problem: () => null,
        notice: () => CategoriesNotice.Idle(),
      }),
    ClickedEdit: ($, { id }) => {
      const category = categoriesOf($.queries.categories)?.find((one) => one.id === id);
      return category === undefined
        ? $.model
        : $.evolve({
            draft: () => draftOf(category),
            problem: () => null,
            notice: () => CategoriesNotice.Idle(),
          });
    },
    // Typing only takes this field's error away; leaving the field says what is wrong.
    ChangedField: ($, { name, value }) =>
      $.model.draft === null || $.model.saving
        ? $.model
        : $.evolve({
            draft: (draft) => (draft === null ? null : { ...draft, [name]: value }),
            problem: (problem) => (problem?.field === name ? null : problem),
            notice: () => CategoriesNotice.Idle(),
          }),
    LeftField: ($, { name }) => {
      const { draft, problem } = $.model;
      if (draft === null || problem !== null) return $.model;
      const found = problemOf(draft, categoriesOf($.queries.categories) ?? []);
      // An empty name is no error before Save, and another field's is not this one's to say.
      return found?.field !== name || (name === "name" && draft.name.trim() === "")
        ? $.model
        : $.evolve({ problem: () => found });
    },
    ChoseIcon: ($, { icon }) =>
      $.model.saving
        ? $.model
        : $.evolve({ draft: (draft) => (draft === null ? null : { ...draft, icon }) }),
    // A draft being sent stays, so its answer has a place to show.
    ClosedDialog: ($) =>
      $.model.draft === null || $.model.saving
        ? $.model
        : $.evolve({
            draft: () => null,
            problem: () => null,
            notice: () => CategoriesNotice.Idle(),
          }),
    SubmittedCategory: ($) => {
      const { draft } = $.model;
      if (draft === null || $.model.saving) return $.model;
      const problem = problemOf(draft, categoriesOf($.queries.categories) ?? []);
      if (problem !== null) {
        return $.evolve({ problem: () => problem }).run(
          FormFocusInvalid.make({ ref: CategoryFormRef }),
        );
      }
      return $.evolve({
        problem: () => null,
        saving: true,
        notice: () => CategoriesNotice.Idle(),
      }).run(SaveCategory.make({ id: draft.id, ...tidyCategory(fieldsOf(draft)) }));
    },
    SucceededSaveCategory: ($, { name, created }) =>
      $.evolve({
        draft: () => null,
        saving: false,
        notice: () =>
          CategoriesNotice.Done({ text: created ? `Created ${name}.` : `Saved ${name}.` }),
      }),
    FailedSaveCategory: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ saving: false }).emit(CategoriesEvents.LostSession())
        : $.evolve({ saving: false, notice: () => CategoriesNotice.Refused({ reason }) }),
    ClickedDelete: ($, { id }) => $.evolve({ deleting: id, notice: () => CategoriesNotice.Idle() }),
    ClosedDeleteDialog: ($) => ($.model.deleting === null ? $.model : $.evolve({ deleting: null })),
    ConfirmedDelete: ($) => {
      const category = categoriesOf($.queries.categories)?.find(
        ({ id }) => id === $.model.deleting,
      );
      const next = $.evolve({ deleting: null });
      return category === undefined
        ? next
        : next.run(DeleteCategory.make({ id: category.id, name: category.name }));
    },
    SucceededDeleteCategory: ($, { name }) =>
      $.evolve({
        notice: () =>
          CategoriesNotice.Done({ text: `Deleted ${name}. Its downloads are in Other now.` }),
      }),
    FailedDeleteCategory: ($, { status, reason }) =>
      status === 401
        ? $.emit(CategoriesEvents.LostSession())
        : $.evolve({ notice: () => CategoriesNotice.Refused({ reason }) }),
    ToggledSort: ($, { on }) => {
      const choice = $.model.sortChoice + 1;
      return $.evolve({
        sort: () => on,
        sortChoice: choice,
        notice: () => CategoriesNotice.Idle(),
      }).run(
        SaveSettings.make({ settings: { sortIntoFolders: on } }).pipe(
          Command.match({
            onSuccess: (saved) =>
              CategoriesMessage.SucceededSaveSort({ choice, on: saved.sortIntoFolders }),
            onFailure: ({ status, reason }) =>
              CategoriesMessage.FailedSaveSort({ choice, status, reason }),
          }),
        ),
      );
    },
    // The reply to an earlier change says nothing: a later one is on its way.
    SucceededSaveSort: ($, { choice, on }) =>
      choice === $.model.sortChoice
        ? $.evolve({
            sort: () => null,
            notice: () =>
              CategoriesNotice.Done({
                text: on
                  ? "Saved: new downloads go to their category's folder."
                  : "Saved: new downloads go to the download folder itself.",
              }),
          })
        : $.model,
    FailedSaveSort: ($, { choice, status, reason }) => {
      if (status === 401) return $.emit(CategoriesEvents.LostSession());
      return choice === $.model.sortChoice
        ? $.evolve({ sort: () => null, notice: () => CategoriesNotice.Refused({ reason }) })
        : $.model;
    },
    LostSession: ($) => $.emit(CategoriesEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(CategoriesEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Categories")],
  view: (h, model) => {
    const categories = categoriesOf(h.queries.categories);
    const saved = Option.getOrUndefined(
      Option.map(AsyncResult.value(h.queries.settings), (settings) => settings.sortIntoFolders),
    );
    const deleting = categories?.find(({ id }) => id === model.deleting) ?? null;
    return panel(
      h,
      topBar(
        h,
        CategoriesMessage.ClickedOpenNavigation(),
        settingsLink(h),
        button(h, {
          kind: "icon-text",
          tone: "primary",
          label: "New category",
          icon: "add",
          attrs: { "aria-haspopup": "dialog" },
          onClick: CategoriesMessage.ClickedNew(),
        }),
      ),
      viewHeader(
        h,
        "Categories",
        categories === null
          ? "Loading…"
          : `${categories.length} categories. A download's category comes from its file's extension.`,
      ),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Categories", tabindex: "0" })
        .children(
          h.div.class("settings-grid").children(sortCard(h, model.sort ?? saved)),
          // Inert while a dialog is open, so the dialog's own status is the one heard.
          liveRegion(h, "status")
            .class("banner")
            .children(
              CategoriesNotice.match(model.notice, {
                Idle: () => null,
                Done: ({ text }) => Notice(h, "success").children(text),
                // A refusal of what the dialog holds shows in it.
                Refused: ({ reason }) =>
                  model.draft === null ? Notice(h, "danger").children(reason) : null,
              }),
            ),
          categories !== null
            ? categoryTable(h, categories)
            : AsyncResult.isFailure(h.queries.categories)
              ? h.div.class("p-4").children(
                  Notice(h, "danger", { announce: true }).children(
                    Option.match(AsyncResult.error(h.queries.categories), {
                      onNone: () => "Can't list the categories.",
                      onSome: ({ reason }) => reason,
                    }),
                  ),
                )
              : h.div.class("px-6").children(waiting(h, "Loading categories…")),
        ),
      categoryDialog(h, model, categories ?? []),
      deleteDialog(
        h,
        deleting,
        jobsOf(h.queries.jobs).filter((job) => job.category === model.deleting).length,
      ),
    );
  },
});

/** The Categories page with its Layers. The root provides the Eden client. */
export const CategoriesPage = CategoriesPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      Layer.mergeAll(ListCategories.layer, SaveCategory.layer, DeleteCategory.layer).pipe(
        Layer.provide(CategoriesApi.layer),
      ),
      Layer.mergeAll(GetSettings.layer, SaveSettings.layer).pipe(Layer.provide(SettingsApi.layer)),
      ListJobs.layer.pipe(Layer.provide(JobsApi.layer)),
    ),
  ),
);
