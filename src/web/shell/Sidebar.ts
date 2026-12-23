/**
 * The sidebar: the mark, the navigation built from data, the total speed and
 * a footer with the server's state, the theme and the account. The same view
 * draws the wide sidebar, the collapsed icon rail and the narrow screen's
 * drawer.
 */
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { ApiError } from "../../domain/ApiError.ts";
import type { Health } from "../../domain/Health.ts";
import { button, nativeHints } from "../../ui/IconButton.ts";
import { icon, type IconName } from "../../ui/icons.ts";
import { type DownloadsView, VIEWS } from "../downloads/list.ts";
import { AppRoute } from "../routes.ts";
import { speedParts } from "../shared/format.ts";
import { menu } from "../shared/Menu.ts";
import { brandMark } from "../shared/parts.ts";
import { sparkline } from "../shared/Sparkline.ts";
import { FOCUS } from "../shared/styles.ts";
import type { Theme } from "./Preferences.ts";

/** One link of the navigation. */
export interface NavItem {
  /** Unique in the navigation. */
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  readonly href: string;
  /** `null` while not known yet. */
  readonly count: number | null;
  readonly current: boolean;
}

/** A group of links; the first needs no heading. */
export interface NavSection {
  readonly key: string;
  readonly heading: string;
  /** Show the heading, or keep it for screen readers only. */
  readonly headingShown: boolean;
  readonly items: ReadonlyArray<NavItem>;
}

/** What the navigation counts. */
export interface NavCounts {
  readonly views: Readonly<Record<DownloadsView, number>> | null;
  readonly activeKeys: number | null;
}

/**
 * The navigation as data. A new group, such as categories or queues, is one
 * more entry here; the view draws whatever is listed.
 */
export const navSections = (route: AppRoute, counts: NavCounts): ReadonlyArray<NavSection> => {
  // A view link keeps the current sort, so moving between views keeps the order.
  const sort = route._tag === "Downloads" ? route.search : null;
  return [
    {
      key: "downloads",
      heading: "Downloads",
      headingShown: false,
      items: VIEWS.map(({ view, label, icon }) => ({
        key: view,
        label,
        icon,
        href: AppRoute.Downloads.href({
          search: { view, sort: sort?.sort ?? "added", dir: sort?.dir ?? "desc" },
        }),
        count: counts.views?.[view] ?? null,
        current: route._tag === "Downloads" && route.search.view === view,
      })),
    },
    {
      key: "manage",
      heading: "Manage",
      headingShown: true,
      items: [
        {
          key: "keys",
          label: "API keys",
          icon: "key",
          href: AppRoute.Keys.href(),
          count: counts.activeKeys,
          current: route._tag === "Keys",
        },
      ],
    },
  ];
};

/** The theme control's icon and words, by the stored choice. */
export const THEME_LOOK: Readonly<
  Record<Theme, { readonly icon: IconName; readonly label: string }>
> = {
  system: { icon: "themeSystem", label: "System" },
  light: { icon: "themeLight", label: "Light" },
  dark: { icon: "themeDark", label: "Dark" },
};

/** What the speed card shows. */
export interface SpeedFacts {
  readonly samples: ReadonlyArray<number>;
  readonly bps: number;
  readonly downloading: number;
  readonly queued: number;
}

/** What the sidebar draws, and the messages it sends. */
export interface SidebarOptions<M> {
  readonly sections: ReadonlyArray<NavSection>;
  readonly collapsed: boolean;
  /** Drawn in the drawer: never collapsed, with a Close button and distinct ids. */
  readonly inDrawer: boolean;
  readonly speed: SpeedFacts | null;
  readonly health: AsyncResult.AsyncResult<Health, ApiError>;
  readonly theme: Theme;
  readonly username: string;
  readonly openMenu: string | null;
  readonly signingOut: boolean;
  readonly onToggleCollapse: M;
  readonly onCloseDrawer: M;
  readonly onFollowLink: M | null;
  readonly onToggleMenu: (menu: string, open: boolean) => M;
  readonly onChooseTheme: (theme: Theme) => M;
  readonly onSignOut: M;
}

/** A link that also sends `onFollow` when followed: in the drawer, the drawer closes. */
const followed = <M, L extends { on: (event: "click", message: M) => L }>(
  link: L,
  onFollow: M | null,
): L => (onFollow === null ? link : link.on("click", onFollow));

/** A link of the navigation; in the rail, its label is a tooltip. */
const navLink = <M>(h: Html.H<M>, item: NavItem, rail: boolean, options: SidebarOptions<M>) => {
  const hint = rail && nativeHints() ? h.id("nav-hint", item.key) : undefined;
  const link = h.a
    .class(
      `nav-link group relative flex min-h-9 items-center gap-3 rounded-lg px-2.5 text-sm font-medium ${FOCUS} ${
        item.current
          ? "bg-white text-slate-950 shadow-xs ring-1 ring-slate-900/6 dark:bg-white/10 dark:text-white dark:ring-white/8"
          : "text-slate-600 hover:bg-slate-900/5 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/6 dark:hover:text-slate-100"
      }`,
    )
    .attrs({
      href: item.href,
      "aria-current": item.current ? "page" : undefined,
      title: rail && hint === undefined ? item.label : undefined,
      interestfor: hint,
    })
    .children(
      h.span
        .class(
          item.current
            ? "text-emerald-600 dark:text-emerald-400"
            : "text-slate-500 group-hover:text-slate-700 dark:text-slate-500 dark:group-hover:text-slate-300",
        )
        .children(icon(h, item.icon, { size: "size-4.5" })),
      h.span.class(rail ? "sr-only" : "flex-1 truncate").children(item.label),
      // A space, so the link reads "Paused 2" rather than "Paused2".
      " ",
      item.count === null
        ? null
        : h.span
            .class(
              rail
                ? "sr-only"
                : `ml-auto text-xs tabular-nums ${
                    item.current
                      ? "text-slate-700 dark:text-slate-200"
                      : "text-slate-500 dark:text-slate-500"
                  }`,
            )
            .children(String(item.count)),
    );
  const clickable = followed(link, options.onFollowLink);
  return h.li
    .key(item.key)
    .children(
      clickable,
      hint === undefined
        ? null
        : h.span.class("hint hint-side").attrs({ id: hint, popover: "hint" }).children(item.label),
    );
};

/** The total speed: a large number, a sparkline of the last minute and what runs. */
const speedCard = <M>(h: Html.H<M>, speed: SpeedFacts | null, rail: boolean, prefix: string) => {
  const [value, unit] = speedParts(speed?.bps ?? 0);
  const titleId = h.id(prefix, "speed-title");
  if (rail) {
    return h.section
      .class("speed-card speed-card-rail")
      .attrs({ "aria-labelledby": titleId, title: `Total speed ${value} ${unit}` })
      .children(
        h.h2.class("sr-only").attr("id", titleId).children("Total speed"),
        h.p
          .class("flex flex-col items-center leading-none tabular-nums")
          .children(
            h.span.class("text-sm font-semibold text-slate-900 dark:text-white").children(value),
            h.span.class("mt-0.5 text-[0.625rem] text-slate-500").children(unit),
          ),
      );
  }
  const peak = Math.max(0, ...(speed?.samples ?? []));
  const [peakValue, peakUnit] = speedParts(peak);
  return h.section
    .class("speed-card")
    .attr("aria-labelledby", titleId)
    .children(
      h.h2
        .class(
          "text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400",
        )
        .attr("id", titleId)
        .children("Total speed"),
      h.p
        .class("mt-1 flex items-baseline gap-1 tabular-nums")
        .children(
          h.span
            .class("text-2xl font-semibold tracking-tight text-slate-950 dark:text-white")
            .children(value),
          h.span.class("text-sm text-slate-500 dark:text-slate-400").children(unit),
        ),
      h.div
        .class("mt-2")
        .children(
          sparkline(
            h,
            speed?.samples ?? [],
            `Total speed over the last minute, peak ${peakValue} ${peakUnit}`,
          ),
        ),
      h.p
        .class("mt-2 text-xs text-slate-500 tabular-nums dark:text-slate-400")
        .children(
          speed === null ? "…" : `${speed.downloading} downloading · ${speed.queued} queued`,
        ),
    );
};

/** Whether the server answers: a dot and words, never colour alone. */
const serverState = <M>(
  h: Html.H<M>,
  result: AsyncResult.AsyncResult<Health, ApiError>,
  rail: boolean,
) => {
  const [tone, text] =
    result._tag === "Initial"
      ? (["bg-slate-400", "Checking server"] as const)
      : result._tag === "Failure"
        ? (["bg-red-600 dark:bg-red-400", "Can't reach the server"] as const)
        : (["bg-emerald-500 dark:bg-emerald-400", "Server up"] as const);
  return h.p
    .class(
      `flex min-h-8 items-center gap-2 px-2.5 text-xs text-slate-600 dark:text-slate-400 ${
        rail ? "justify-center" : ""
      }`,
    )
    .attrs({ role: "status", title: rail ? text : undefined })
    .children(
      h.span
        .class(
          `size-2 shrink-0 rounded-full ${tone} ${result._tag === "Success" ? "server-up" : ""}`,
        )
        .attr("aria-hidden", "true"),
      h.span.class(rail ? "sr-only" : "truncate").children(text),
    );
};

/** The whole sidebar. */
export const sidebar = <M>(h: Html.H<M>, options: SidebarOptions<M>) => {
  const rail = options.collapsed && !options.inDrawer;
  const prefix = options.inDrawer ? "drawer" : "side";
  const themeMenu = `${prefix}-theme`;
  const accountMenu = `${prefix}-account`;
  const look = THEME_LOOK[options.theme];
  return h.div.class(`sidebar-inner ${rail ? "is-rail" : ""}`).children(
    // The mark, the name and the collapse toggle (the Close button in the drawer).
    h.div.class(`flex min-h-11 items-center gap-2.5 ${rail ? "flex-col" : "px-1.5"}`).children(
      followed(
        h.a
          .class(`flex min-w-0 items-center gap-2.5 rounded-lg ${FOCUS}`)
          .attrs({ href: AppRoute.Downloads.href(), "aria-label": "Hoard, all downloads" })
          .children(
            brandMark(h, "size-7"),
            rail ? null : h.span.class("text-base font-semibold tracking-tight").children("Hoard"),
          ),
        options.onFollowLink,
      ),
      h.div.class(rail ? "" : "ml-auto").children(
        options.inDrawer
          ? button(h, {
              kind: "icon",
              ghost: true,
              label: "Close navigation",
              icon: "close",
              onClick: options.onCloseDrawer,
            })
          : button(h, {
              kind: "icon",
              ghost: true,
              key: "collapse",
              label: rail ? "Expand sidebar" : "Collapse sidebar",
              icon: rail ? "expand" : "collapse",
              onClick: options.onToggleCollapse,
              attrs: { "aria-controls": "sidebar", "aria-expanded": rail ? "false" : "true" },
            }),
      ),
    ),
    h.nav
      .class("mt-4 flex-1 space-y-5 overflow-y-auto")
      .attrs({ "aria-label": "Sections", id: options.inDrawer ? undefined : "sidebar-nav" })
      .children(
        options.sections.map((section) =>
          h.div.key(section.key).children(
            h.h2
              .class(
                section.headingShown && !rail
                  ? "mb-1.5 px-2.5 text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-500"
                  : "sr-only",
              )
              .attr("id", h.id(prefix, `section-${section.key}`))
              .children(section.heading),
            section.headingShown && rail
              ? h.hr
                  .class("mx-2 mb-2 border-slate-200 dark:border-slate-800")
                  .attr("aria-hidden", "true")
              : null,
            h.ul
              .class("space-y-0.5")
              .attr("aria-labelledby", h.id(prefix, `section-${section.key}`))
              .children(section.items.map((item) => navLink(h, item, rail, options))),
          ),
        ),
      ),
    speedCard(h, options.speed, rail, prefix),
    h.div.class("mt-2 space-y-1 border-t border-slate-200 pt-2 dark:border-slate-800").children(
      serverState(h, options.health, rail),
      h.div.class(`flex items-center gap-1 ${rail ? "flex-col" : ""}`).children(
        menu(h, {
          id: accountMenu,
          open: options.openMenu === accountMenu,
          onToggle: (open) => options.onToggleMenu(accountMenu, open),
          placement: "above",
          trigger: rail
            ? { kind: "icon", ghost: true, label: options.username, icon: "account" }
            : {
                kind: "icon-text",
                label: options.username,
                icon: "account",
                className:
                  "min-w-0 flex-1 justify-start border-0 bg-transparent px-2.5 shadow-none hover:bg-slate-900/5 dark:bg-transparent dark:hover:bg-white/6 [&>span]:truncate",
              },
          items: [
            {
              label: options.signingOut ? "Signing out…" : "Sign out",
              icon: "signOut",
              onClick: options.onSignOut,
            },
          ],
        }),
        menu(h, {
          id: themeMenu,
          open: options.openMenu === themeMenu,
          onToggle: (open) => options.onToggleMenu(themeMenu, open),
          placement: "above",
          trigger: { kind: "icon", ghost: true, label: `Theme: ${look.label}`, icon: look.icon },
          items: (["system", "light", "dark"] as const).map((theme) => ({
            label: THEME_LOOK[theme].label,
            icon: THEME_LOOK[theme].icon,
            checked: options.theme === theme,
            onClick: options.onChooseTheme(theme),
          })),
        }),
      ),
    ),
  );
};
