/** The downloads page's top bar and a phone's floating Add button. */
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { brandMark } from "../../shared/parts.ts";
import { searchField, separator } from "../../shell/Panel.ts";
import { DownloadsMessage, type H, type Model } from "../components/model.ts";
import {
  type BulkFacts,
  moreMenu,
  refreshButton,
  runAllButtons,
  withSelectedMenu,
} from "./BulkActions.ts";

/**
 * The Add control shown in this layout: the top bar's Add URL, or a phone's
 * floating button. Focus goes back to it when the add dialog closes, since
 * the floating button is gone while the dialog is open.
 */
export const AddButtonRef = Html.ref("AddButton", "button");

/** The search field, for the `/` and Ctrl+K shortcuts. */
export const SearchRef = Html.ref("Search", "input");

/** What opens the add dialog, as a button with words or a phone's filled icon. */
const ADD = {
  ref: AddButtonRef,
  tone: "primary",
  label: "Add URL",
  icon: "add",
  attrs: { "aria-keyshortcuts": "n", "aria-haspopup": "dialog" },
  onClick: DownloadsMessage.ClickedAdd(),
} as const;

/**
 * The top bar after the drawer button. Wide: Add URL with its words, Resume
 * all and Pause all, With selected while rows are ticked, Refresh and the
 * search field. Phone: the mark, search as an icon that opens a field across
 * the bar (with Close and More beside it), Select, Refresh and the More menu;
 * With selected waits in the selection bar.
 */
export const topBarItems = (h: H, model: Model, facts: BulkFacts, refreshing: boolean) => {
  const search = searchField(h, {
    label: "Search downloads",
    value: model.query,
    onInput: (value) => DownloadsMessage.ChangedQuery({ value }),
    ref: SearchRef,
  });
  if (!model.compact) {
    return [
      button(h, { ...ADD, kind: "icon-text", key: "add-url", className: "add-url" }),
      separator(h),
      runAllButtons(h, facts),
      withSelectedMenu(h, model, facts),
      h.div.class("flex-1"),
      refreshButton(h, refreshing),
      search,
    ];
  }
  if (model.searchOpen || model.query !== "") {
    return [
      h.div.class("search-open").children(search),
      button(h, {
        kind: "icon",
        ghost: true,
        key: "close-search",
        label: "Close search",
        icon: "close",
        onClick: DownloadsMessage.ClosedSearch(),
      }),
      // More stays: its actions work on what the search shows.
      moreMenu(h, model, facts),
    ];
  }
  // A phone: Add is the floating button; the bar keeps the mark, search, Select and Refresh.
  return [
    h.span
      .class("flex min-w-0 flex-1 items-center gap-2")
      .children(
        brandMark(h, "size-7"),
        h.span.class("text-base font-semibold tracking-tight").children("Hoard"),
      ),
    button(h, {
      kind: "icon",
      ghost: true,
      key: "open-search",
      label: "Search downloads",
      icon: "search",
      attrs: { "aria-keyshortcuts": "/ Control+K Meta+K" },
      onClick: DownloadsMessage.ClickedSearch(),
    }),
    button(h, {
      kind: "icon",
      ghost: true,
      key: "select",
      label: "Select",
      icon: "select",
      pressed: model.selecting,
      onClick: DownloadsMessage.ClickedSelect(),
    }),
    refreshButton(h, refreshing),
    moreMenu(h, model, facts),
  ];
};

/**
 * A phone's Add: a floating button at the bottom end, above the status bar
 * and the home bar. It steps aside in selection mode and under a dialog.
 */
export const addFab = (h: H) =>
  button(h, { ...ADD, kind: "icon", filled: true, key: "add-fab", className: "fab" });
