/**
 * The actions on many downloads at once. Resume all and Pause all act on every
 * job the view shows whose state allows it, and are disabled (still focusable)
 * when none does. With selected appears while rows are ticked and opens a
 * menu of the same actions for those rows, and Remove selected…. Clear list…
 * removes every job the view shows. A phone keeps the first and the last in
 * the top bar's More menu and With selected in its selection bar.
 */
import type { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { menu, type MenuItem } from "../../shared/Menu.ts";
import { eligible } from "../batch.ts";
import { BAR_MENUS, DownloadsMessage, type H, type Model } from "../components/model.ts";
import { plural } from "../list.ts";

/** What the bulk actions draw from. */
export interface BulkFacts {
  /** The jobs the view shows, as searched. */
  readonly shown: ReadonlyArray<Job>;
  /** The ticked ones among them. */
  readonly ticked: ReadonlyArray<Job>;
  /** A bulk action still waits for answers: the next one waits too. */
  readonly pending: boolean;
}

/** Resume all and Pause all, with their words: a commit on many jobs. */
export const runAllButtons = (h: H, { shown, pending }: BulkFacts) =>
  h.div
    .class("flex items-center gap-1.5")
    .attrs({ role: "group", "aria-label": "Every download shown" })
    .children(
      (["resume", "pause"] as const).map((action) => {
        const count = eligible(action, shown).length;
        const verb = action === "resume" ? "Resume" : "Pause";
        return button(h, {
          kind: "icon-text",
          key: `all:${action}`,
          label: `${verb} all`,
          icon: action,
          softDisabled: count === 0 || pending,
          attrs: {
            "aria-description":
              count === 0 ? `Nothing shown can be ${action}d` : plural(count, "download"),
          },
          onClick: DownloadsMessage.ClickedAll({ action }),
        });
      }),
    );

/** The commands of With selected, for the ticked rows. */
const selectedItems = (
  ticked: ReadonlyArray<Job>,
  pending: boolean,
): ReadonlyArray<MenuItem<DownloadsMessage>> => [
  {
    label: "Resume selected",
    icon: "resume",
    disabled: pending || eligible("resume", ticked).length === 0,
    onClick: DownloadsMessage.ClickedSelected({ action: "resume" }),
  },
  {
    label: "Pause selected",
    icon: "pause",
    disabled: pending || eligible("pause", ticked).length === 0,
    onClick: DownloadsMessage.ClickedSelected({ action: "pause" }),
  },
  {
    label: "Remove selected…",
    icon: "remove",
    tone: "danger",
    separated: true,
    disabled: pending,
    onClick: DownloadsMessage.ClickedRemoveSelected(),
  },
];

/** With selected: an icon and words with the count, opening the menu; drawn only while rows are ticked. */
export const withSelectedMenu = (h: H, model: Model, { ticked, pending }: BulkFacts) =>
  ticked.length === 0
    ? null
    : menu(h, {
        id: BAR_MENUS.selected,
        open: model.menuFor === BAR_MENUS.selected,
        onToggle: (open) => DownloadsMessage.ToggledMenu({ id: BAR_MENUS.selected, open }),
        trigger: {
          kind: "icon-text",
          icon: "select",
          label: `With selected (${ticked.length})`,
        },
        heading: plural(ticked.length, "selected download"),
        items: selectedItems(ticked, pending),
      });

/** Clear list…: every job the view shows leaves the list, after a question. */
export const clearListButton = (h: H, { shown, pending }: BulkFacts) =>
  button(h, {
    kind: "icon-text",
    key: "clear-list",
    label: "Clear list…",
    icon: "remove",
    softDisabled: shown.length === 0 || pending,
    attrs: { "aria-haspopup": "dialog" },
    onClick: DownloadsMessage.ClickedClearList(),
  });

/** A phone's More menu in the top bar: Resume all, Pause all and Clear list…. */
export const moreMenu = (h: H, model: Model, { shown, pending }: BulkFacts) =>
  menu(h, {
    id: BAR_MENUS.more,
    open: model.menuFor === BAR_MENUS.more,
    onToggle: (open) => DownloadsMessage.ToggledMenu({ id: BAR_MENUS.more, open }),
    trigger: { kind: "icon", ghost: true, label: "More actions", icon: "more" },
    items: [
      {
        label: "Resume all",
        icon: "resume",
        disabled: pending || eligible("resume", shown).length === 0,
        onClick: DownloadsMessage.ClickedAll({ action: "resume" }),
      },
      {
        label: "Pause all",
        icon: "pause",
        disabled: pending || eligible("pause", shown).length === 0,
        onClick: DownloadsMessage.ClickedAll({ action: "pause" }),
      },
      {
        label: "Clear list…",
        icon: "remove",
        tone: "danger",
        separated: true,
        disabled: pending || shown.length === 0,
        onClick: DownloadsMessage.ClickedClearList(),
      },
    ],
  });

/** Asks for the list now. */
export const refreshButton = (h: H, refreshing: boolean) =>
  button(h, {
    kind: "icon",
    ghost: true,
    key: "refresh",
    label: "Refresh the list",
    icon: "refresh",
    busy: refreshing,
    onClick: DownloadsMessage.ClickedRefresh(),
  });

/**
 * A phone's selection bar, in place of the status bar in selection mode: a way
 * to clear the selection, and With selected with the count; a hint until a
 * card is ticked.
 */
export const selectionBar = (h: H, model: Model, facts: BulkFacts) =>
  h.div.class("selection-bar").children(
    button(h, {
      kind: "icon",
      ghost: true,
      key: "clear-selection",
      label: "Clear selection",
      icon: "close",
      onClick: DownloadsMessage.ClearedSelection(),
    }),
    h.p
      .class("min-w-0 flex-1 truncate text-sm font-medium tabular-nums")
      .attr("aria-live", "polite")
      .children(
        facts.ticked.length === 0
          ? "Select downloads"
          : // With selected shows the count; this says it as it changes.
            h.span.class("sr-only").children(`${facts.ticked.length} selected`),
      ),
    withSelectedMenu(h, model, facts),
  );
