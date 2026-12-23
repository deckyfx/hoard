/** The table of keys, in the downloads table's style; stacked rows when narrow. */
import type { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import { icon } from "../../../ui/icons.ts";
import { HINT } from "../../../ui/tokens.ts";
import { formatDateTime, formatRelative } from "../../shared/format.ts";
import { menu } from "../../shared/Menu.ts";
import { type H, KeysMessage, type KeysModel } from "../components/model.ts";
import { sortKeys } from "../rules.ts";

/** A relative time with the full date as its tooltip, or `Never`. */
const when = (h: H, iso: string | null, now: number) =>
  iso === null
    ? h.span.class(HINT).children("Never")
    : h.time
        .attrs({ datetime: iso, title: formatDateTime(iso) })
        .children(formatRelative(iso, now));

/** A key's state as an icon and a word, as the downloads' status column draws it. */
const keyStatus = (h: H, revoked: boolean) =>
  h.span
    .class(
      `inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap ${
        revoked ? "text-slate-500 dark:text-slate-400" : "text-emerald-700 dark:text-emerald-400"
      }`,
    )
    .children(
      icon(h, revoked ? "revoke" : "done", { size: "size-4" }),
      revoked ? "Revoked" : "Active",
    );

/** The tile at the start of a row. */
const keyTile = (h: H, revoked: boolean) =>
  h.span
    .class(
      `file-tile ring-1 ring-inset ${
        revoked
          ? "bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-400/12 dark:text-slate-400 dark:ring-slate-400/20"
          : "bg-emerald-100 text-emerald-700 ring-emerald-200 dark:bg-emerald-400/12 dark:text-emerald-300 dark:ring-emerald-400/20"
      }`,
    )
    .attr("aria-hidden", "true")
    .children(icon(h, "key", { size: "size-4.5" }));

/** The end of a row: an active key's menu, or when a revoked one was revoked. */
const keyActions = (h: H, key: ApiKeyInfo, menuFor: string | null, now: number) =>
  key.revokedAt === null
    ? h.div.class("flex justify-end").children(
        menu(h, {
          id: `key:${key.id}`,
          open: menuFor === key.name,
          onToggle: (open) => KeysMessage.ToggledMenu({ name: key.name, open }),
          trigger: {
            kind: "icon",
            ghost: true,
            label: `More actions for ${key.name}`,
            icon: "more",
          },
          items: [
            {
              label: "Revoke",
              icon: "revoke",
              tone: "danger",
              onClick: KeysMessage.ClickedRevoke({ name: key.name }),
            },
          ],
        }),
      )
    : h.span
        .class("text-sm whitespace-nowrap text-slate-500 dark:text-slate-400")
        .children(
          "Revoked ",
          h.time
            .attrs({ datetime: key.revokedAt, title: formatDateTime(key.revokedAt) })
            .children(formatRelative(key.revokedAt, now)),
        );

/** One key's row, keyed by its id. */
const keyRow = (h: H, key: ApiKeyInfo, model: KeysModel) => {
  const revoked = key.revokedAt !== null;
  return h.tr
    .key(String(key.id))
    .attr("data-state", revoked ? "revoked" : "active")
    .children(
      h.td.class("c-tile").children(keyTile(h, revoked)),
      h.th
        .class("c-name font-mono text-[0.9375rem] font-medium break-all")
        .attr("scope", "row")
        .children(key.name),
      h.td.class("c-status").attr("data-label", "Status").children(keyStatus(h, revoked)),
      h.td
        .class("c-made")
        .attr("data-label", "Made")
        .children(when(h, key.createdAt, model.now)),
      h.td
        .class("c-used")
        .attr("data-label", "Last used")
        .children(when(h, key.lastUsedAt, model.now)),
      h.td.class("c-actions").children(keyActions(h, key, model.menuFor, model.now)),
    );
};

/** The table. */
export const keyTable = (h: H, keys: ReadonlyArray<ApiKeyInfo>, model: KeysModel) =>
  h.table
    .class("data-table keys")
    .children(
      h.caption.class("sr-only").children("API keys"),
      h.thead.children(
        h.tr.children(
          h.th
            .class("c-tile")
            .attr("scope", "col")
            .children(h.span.class("sr-only").children("Type")),
          h.th.class("c-name").attr("scope", "col").children("Name"),
          h.th.class("c-status").attr("scope", "col").children("Status"),
          h.th.class("c-made").attr("scope", "col").children("Made"),
          h.th.class("c-used").attr("scope", "col").children("Last used"),
          h.th
            .class("c-actions")
            .attr("scope", "col")
            .children(h.span.class("sr-only").children("Actions")),
        ),
      ),
      h.tbody.children(sortKeys(keys).map((key) => keyRow(h, key, model))),
    );
