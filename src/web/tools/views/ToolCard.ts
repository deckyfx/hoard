/**
 * One card of the Tools page: what it is for, the program that does it, its
 * version, where it comes from and whether it runs, then its updates: Check
 * for updates, Update, and going back to the image's copy (or Install and
 * Remove for Deno).
 */
import type { View } from "effect/ui";

import {
  TOOL_ENV_VARS,
  type ToolInfo,
  type ToolLatest,
  type ToolRelease,
} from "../../../domain/Tools.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { type H, type ToolAction, ToolsMessage, type ToolNotice } from "../components/model.ts";

/**
 * The UTC day of an ISO 8601 time, so it reads the same in every timezone.
 * Times from GitHub and from the server are always UTC.
 */
export const dayOf = (time: string): string => time.slice(0, 10);

/** Where the program comes from, in words. */
export const sourceText = (tool: ToolInfo): string => {
  switch (tool.source) {
    case "env":
      return `Set by ${TOOL_ENV_VARS[tool.id]}`;
    case "path":
      return "Found on the PATH";
    case "image":
      return "From the Hoard image";
    case "data":
      if (!tool.installed) return "Not installed";
      return tool.updatedAt === null
        ? "Updated from this page"
        : `Updated ${dayOf(tool.updatedAt)}`;
  }
};

/** How a program that does not run is named before its reason. */
const TROUBLE: Readonly<Record<"missing" | "broken", string>> = {
  missing: "Not found.",
  broken: "Does not run.",
};

/** One fact of the card: a term and its value. */
const fact = (h: H, term: string, value: View.Input<ToolsMessage, never>) =>
  h.div.children(
    h.dt.class("text-xs font-medium text-slate-500 dark:text-slate-400").children(term),
    h.dd.class("mt-0.5 text-sm").children(value),
  );

/** A release: its tag and the day it was published. */
const releaseView = (h: H, release: ToolRelease) =>
  h.span
    .attr("data-release", "")
    .children(
      h.span.class("font-mono").children(release.tag),
      ", published ",
      h.time.attr("datetime", release.publishedAt).children(dayOf(release.publishedAt)),
    );

/**
 * What the Release fact says when no `tool.json` names one: the image's aria2
 * is Debian's package; Deno may not be installed; any other copy has no
 * release Hoard knows of.
 */
export const noRelease = (tool: ToolInfo): string =>
  tool.id === "aria2" && tool.source === "image"
    ? "Debian package"
    : tool.installed
      ? "None recorded"
      : "Not installed";

/**
 * Whether `latest` is newer than the copy in use. A copy whose release is
 * unknown counts as older, so an update is offered.
 */
export const isNewer = (latest: ToolLatest, release: ToolRelease | null): boolean =>
  release === null || Date.parse(latest.publishedAt) > Date.parse(release.publishedAt);

/** What a card draws besides its program. */
export interface CardState {
  /** What runs for this program now; `null` when nothing does. */
  readonly action: ToolAction | null;
  readonly notice: ToolNotice | null;
}

/** The Status fact. */
const statusView = (h: H, tool: ToolInfo) => {
  if (!tool.installed) {
    return h.span.class("font-medium text-slate-600 dark:text-slate-300").children("Not installed");
  }
  return tool.status === "ok"
    ? h.span
        .class(
          "inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400",
        )
        .children(icon(h, "done", { size: "size-4" }), "Working")
    : h.span
        .class("font-medium text-red-700 dark:text-red-400")
        .children(tool.status === "missing" ? "Missing" : "Broken");
};

/** What the last check found: a newer release, or that the copy in use is the newest. */
const latestView = (h: H, tool: ToolInfo, latest: ToolLatest) =>
  isNewer(latest, tool.release)
    ? h.p
        .class("text-sm font-medium")
        .attr("data-latest", "")
        .children(
          h.span.class("font-mono").children(latest.version),
          " available, published ",
          h.time.attr("datetime", latest.publishedAt).children(dayOf(latest.publishedAt)),
          ".",
        )
    : h.p.class(HINT).attr("data-latest", "").children("Up to date.");

/** The card's update controls, for a program the Tools page updates. */
const updates = (h: H, tool: ToolInfo, state: CardState) => {
  const busy = state.action !== null;
  const running = (action: ToolAction) => state.action === action;
  const key = (name: string) => `${name}:${tool.id}`;

  if (!tool.installed) {
    return h.div.class("mt-4 space-y-3").children(
      h.p
        .class(HINT)
        .children(
          `${tool.name} is not in the image. Installed from GitHub onto the data volume, it can run YouTube's challenge code instead of QuickJS-NG, when chosen below QuickJS-NG's card.`,
        ),
      h.div.class("flex flex-wrap items-center gap-2").children(
        button(h, {
          kind: "icon-text",
          tone: "primary",
          key: key("install"),
          label: `Install ${tool.name}`,
          busyLabel: "Installing…",
          icon: "download",
          busy: running("update"),
          disabled: busy,
          onClick: ToolsMessage.ClickedUpdate({ id: tool.id, version: null }),
        }),
      ),
    );
  }

  const latest = tool.latest;
  const offer = latest !== null && isNewer(latest, tool.release) ? latest : null;
  return h.div.class("mt-4 space-y-3").children(
    latest === null ? null : latestView(h, tool, latest),
    h.div.class("flex flex-wrap items-center gap-2").children(
      offer === null
        ? null
        : button(h, {
            kind: "icon-text",
            tone: "primary",
            key: key("update"),
            label: `Update to ${offer.version}`,
            busyLabel: "Updating…",
            icon: "download",
            busy: running("update"),
            disabled: busy,
            onClick: ToolsMessage.ClickedUpdate({ id: tool.id, version: offer.version }),
          }),
      button(h, {
        kind: "icon-text",
        key: key("check"),
        label: "Check for updates",
        busyLabel: "Checking…",
        icon: "refresh",
        busy: running("check"),
        disabled: busy,
        onClick: ToolsMessage.ClickedCheck({ id: tool.id }),
      }),
      tool.source !== "data"
        ? null
        : tool.onDemand
          ? button(h, {
              kind: "icon-text",
              tone: "danger",
              key: key("remove"),
              label: `Remove ${tool.name}`,
              busyLabel: "Removing…",
              icon: "remove",
              busy: running("remove"),
              disabled: busy,
              onClick: ToolsMessage.ClickedRemoveUpdate({ id: tool.id }),
            })
          : button(h, {
              kind: "text",
              key: key("revert"),
              label: running("remove") ? "Going back…" : "Use the image's version",
              disabled: busy,
              onClick: ToolsMessage.ClickedRemoveUpdate({ id: tool.id }),
            }),
    ),
    tool.unusedUpdate === null
      ? null
      : Notice(h, "info").children(
          `An update from ${dayOf(tool.unusedUpdate.publishedAt)} (${tool.unusedUpdate.tag}) is older than the image's copy and is not used. `,
          button(h, {
            kind: "text",
            key: key("forget"),
            label: "Remove the older update",
            disabled: busy,
            className: "mt-2",
            onClick: ToolsMessage.ClickedRemoveUpdate({ id: tool.id }),
          }),
        ),
  );
};

/** How the program is updated, for one the Tools page does not update. */
const howUpdated = (h: H, tool: ToolInfo) => {
  if (tool.source === "env") {
    return h.p
      .class(`mt-4 ${HINT}`)
      .children(`Set by ${TOOL_ENV_VARS[tool.id]}, so Hoard does not update it.`);
  }
  // aria2 has no update of its own: the image's copy follows the image. A copy found on the
  // PATH is not the image's.
  return tool.id === "aria2" && tool.source === "image"
    ? h.p.class(`mt-4 ${HINT}`).children("Updated with the Hoard image.")
    : null;
};

/** The card of one program. */
export const toolCard = (h: H, tool: ToolInfo, state: CardState) => {
  const headingId = h.id("tool-heading", tool.id);
  return h.section
    .key(tool.id)
    .class(`${CARD} h-fit p-5`)
    .attrs({ "aria-labelledby": headingId, "data-tool": tool.id })
    .children(
      // What it is for first, then the program that does it: "Streaming sites: yt-dlp".
      h.h2
        .class("flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold")
        .attr("id", headingId)
        .children(
          tool.role,
          h.span.class("sr-only").children(": "),
          h.span
            .class(
              "rounded-md bg-slate-100 px-2 py-0.5 font-mono text-sm font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300",
            )
            .attr("data-tool-name", "")
            .children(tool.name),
        ),
      // The same four columns on every card, so the facts line up from card to card.
      h.dl.class("mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4").children(
        fact(
          h,
          "Version",
          h.span
            .class("font-mono tabular-nums")
            .attr("data-version", "")
            .children(tool.version ?? (tool.installed ? "Unknown" : "None")),
        ),
        fact(h, "Source", sourceText(tool)),
        fact(h, "Release", tool.release === null ? noRelease(tool) : releaseView(h, tool.release)),
        fact(h, "Status", statusView(h, tool)),
      ),
      tool.status === "ok" || !tool.installed
        ? null
        : Notice(h, "danger", { className: "mt-4" }).children(
            h.strong.children(TROUBLE[tool.status]),
            " ",
            tool.reason ?? "",
          ),
      tool.updatable ? updates(h, tool, state) : howUpdated(h, tool),
      // Always in the page, so screen readers hear what appears in it.
      liveRegion(h, "status")
        .class("mt-3 empty:hidden")
        .children(
          state.notice === null ? null : Notice(h, state.notice.tone).children(state.notice.text),
        ),
    );
};
