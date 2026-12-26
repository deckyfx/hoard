/** The options page's About card: the extension's version and, when it answers, the server's. */
import type { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { projectLink } from "../../../ui/ProjectLink.ts";
import { HINT } from "../../../ui/tokens.ts";
import { type Connection, serverVersion } from "../../shared/connection.ts";
import { versionNote } from "../../shared/versions.ts";
import { settingsCard } from "./rows.ts";

/** One version's line: what it is, and its number or why there is none. */
const line = <M>(h: Html.H<M>, key: string, name: string, value: string, muted: boolean) =>
  h.div
    .key(key)
    .class(
      "flex items-baseline justify-between gap-6 border-t border-slate-200 py-4 first-of-type:border-t-0 dark:border-slate-800",
    )
    .children(
      h.dt.class("text-[0.9375rem] font-semibold").children(name),
      h.dd.class(muted ? HINT : "font-mono text-sm tabular-nums").children(value),
    );

/** Why the server's version is not shown. */
const missing = (connection: Connection | null): string =>
  connection === null
    ? "Checking…"
    : connection._tag === "NoServer"
      ? "No server set"
      : "Not connected";

/**
 * The versions card. `connection` is `null` while the server is being asked.
 * Before 1.0 the extension and the server are released together, so a
 * difference gets a note.
 */
export const versionsCard = <M>(
  h: Html.H<M>,
  titleId: string,
  extension: string,
  connection: Connection | null,
) => {
  const server = connection === null ? null : serverVersion(connection);
  const note = server === null ? null : versionNote(extension, server);
  return settingsCard(h, "About", titleId).children(
    h.dl
      .class("pb-1")
      .children(
        line(h, "extension", "Extension", `v${extension}`, false),
        line(
          h,
          "server",
          "Server",
          server === null ? missing(connection) : `v${server}`,
          server === null,
        ),
      ),
    note === null ? null : Notice(h, "warning", { className: "mb-5" }).key("note").children(note),
    h.p.key("project").class("pb-4").children(projectLink(h)),
  );
};
