/**
 * The bulk actions of the top bar: Resume, Pause | Cancel | Refresh, icon
 * only, in one toolbar with a single tab stop. Each acts on the ticked rows
 * of the current view whose state allows it, and is disabled (still
 * focusable) when none does.
 */
import type { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { separator } from "../../shell/Panel.ts";
import { allows, type JobAction, plural } from "../list.ts";
import { DownloadsMessage, type H } from "./model.ts";

/** The ticked jobs `action` applies to. */
export const eligible = (action: JobAction, ticked: ReadonlyArray<Job>): ReadonlyArray<Job> =>
  ticked.filter((job) => allows(action, job.state));

/** How a bulk button names itself: what it does and to how many. */
const bulkLabel = (verb: string, count: number): string =>
  count === 0 ? `${verb} selected downloads` : `${verb} ${plural(count, "download")}`;

/**
 * The toolbar, given the ticked jobs of the current view. Refresh joins it on
 * a wide screen; on a phone it sits in the selection bar without it.
 */
export const bulkActions = (h: H, ticked: ReadonlyArray<Job>, refreshing: boolean | null) => {
  const bulk = (action: JobAction, verb: string, icon: "resume" | "pause" | "cancel") => {
    const count = eligible(action, ticked).length;
    return button(h, {
      kind: "icon",
      ghost: true,
      key: `bulk:${action}`,
      label: bulkLabel(verb, count),
      icon,
      tone: action === "cancel" ? "danger" : "neutral",
      softDisabled: count === 0,
      onClick: DownloadsMessage.ClickedBulk({ action }),
    });
  };
  return h.div
    .class("flex items-center gap-0.5")
    .attrs({ role: "toolbar", "aria-label": "Selected downloads", focusgroup: "toolbar wrap" })
    .children(
      h.div
        .class("flex items-center gap-0.5")
        .attrs({ role: "group", "aria-label": "Run" })
        .children(bulk("resume", "Resume", "resume"), bulk("pause", "Pause", "pause")),
      separator(h),
      bulk("cancel", "Cancel", "cancel"),
      refreshing === null ? null : separator(h),
      refreshing === null ? null : refreshButton(h, refreshing),
    );
};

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
 * A phone's selection bar, in place of the status bar while rows are ticked:
 * how many, the bulk actions, and a way to clear the selection.
 */
export const selectionBar = (h: H, ticked: ReadonlyArray<Job>) =>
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
      .children(ticked.length === 0 ? "Select downloads" : `${ticked.length} selected`),
    bulkActions(h, ticked, null),
  );
