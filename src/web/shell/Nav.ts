/**
 * The sidebar's navigation: its sections as data, and the view that draws
 * them. Each section's heading is a disclosure button that folds its links;
 * the collapsed icon rail ignores folding and shows every link.
 */
import type { Html } from "effect/ui/html";

import type { Category } from "../../domain/Category.ts";
import { CATEGORY_LOOK } from "../../ui/categoryLook.ts";
import { nativeHints } from "../../ui/IconButton.ts";
import { icon, type IconName } from "../../ui/icons.ts";
import { FOCUS } from "../../ui/tokens.ts";
import { type DownloadsView, VIEWS } from "../downloads/list.ts";
import { sortOf, sortSearch } from "../downloads/sort.ts";
import { AppRoute } from "../routes.ts";

/** One link of the navigation. */
export interface NavItem {
  /** Unique in the navigation. */
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  readonly href: string;
  /** `null` while not known yet, or for a page with nothing to count. */
  readonly count: number | null;
  /** The page shown, or `"area"` for a link to the group of pages the shown one is in. */
  readonly current: boolean | "area";
}

/** A group of links under a heading that folds them. */
export interface NavSection {
  /** Unique in the navigation; the stored fold state names sections by it. */
  readonly key: string;
  readonly heading: string;
  /** A plain heading that never folds. */
  readonly fixed?: boolean;
  readonly items: ReadonlyArray<NavItem>;
}

/** A group of settings pages, each with a line on what it is for. */
export interface SettingsSection extends NavSection {
  readonly items: ReadonlyArray<NavItem & { readonly hint: string }>;
}

/** What the navigation counts. */
export interface NavCounts {
  readonly views: Readonly<Record<DownloadsView, number>> | null;
  readonly keys: number | null;
  /** The categories in their order, each with how many downloads it has; `null` while not known. */
  readonly categories: ReadonlyArray<Category & { readonly count: number }> | null;
}

/** The pages of the settings area. `/keys` keeps the address the extension links to. */
const SETTINGS_ROUTES: ReadonlySet<AppRoute["_tag"]> = new Set([
  "Settings",
  "Speed",
  "SpeedLimit",
  "Categories",
  "Capture",
  "Keys",
  "Tools",
  "Plugins",
  "PluginMarket",
  "About",
]);

/** Whether `route` is a settings page, where the sidebar shows the settings' own menu. */
export const inSettings = (route: AppRoute): boolean => SETTINGS_ROUTES.has(route._tag);

/** The downloads' navigation: its views, and the categories that have downloads. */
export const downloadSections = (route: AppRoute, counts: NavCounts): ReadonlyArray<NavSection> => {
  // A view keeps the sort chosen, so moving between views keeps the order. Unfinished always
  // opens as the queue, and the queue's order goes no further than Unfinished.
  const sort = route._tag === "Downloads" ? sortOf(route.search) : null;
  const searchOf = (view: DownloadsView) => {
    const kept = view === "unfinished" || sort === null || sort.sort === "queue" ? null : sort;
    const { sort: key, dir } = sortSearch(view, kept?.sort ?? "added", kept?.dir ?? "desc");
    return view === "unfinished" || key === undefined
      ? { view, dir: view === "unfinished" ? ("desc" as const) : dir }
      : { view, sort: key, dir };
  };
  const category = route._tag === "Downloads" ? route.search.category : undefined;
  // An empty category stays only while it is the one shown.
  const filled = (counts.categories ?? []).filter(({ id, count }) => count > 0 || id === category);
  return [
    {
      key: "downloads",
      heading: "Downloads",
      items: VIEWS.map(({ view, label, icon }) => ({
        key: view,
        label,
        icon,
        href: AppRoute.Downloads.href({ search: searchOf(view) }),
        count: counts.views?.[view] ?? null,
        current: route._tag === "Downloads" && route.search.view === view && category === undefined,
      })),
    },
    ...(filled.length === 0
      ? []
      : [
          {
            key: "categories",
            heading: "Categories",
            items: filled.map(({ id, name, icon, count }) => ({
              key: `category:${id}`,
              label: name,
              icon: CATEGORY_LOOK[icon].icon,
              href: AppRoute.Downloads.href({ search: { ...searchOf("all"), category: id } }),
              count,
              current: id === category,
            })),
          },
        ]),
  ];
};

/** The settings area's menu, and what the Settings page lists. A new page is one more entry here. */
export const settingsSections = (
  route: AppRoute,
  counts: Pick<NavCounts, "keys">,
): ReadonlyArray<SettingsSection> => [
  {
    key: "settings-general",
    heading: "General",
    fixed: true,
    items: [
      {
        key: "speed",
        label: "Speed & queue",
        hint: "How fast downloads go, and how many run at once",
        icon: "limit",
        href: AppRoute.Speed.href(),
        count: null,
        current: route._tag === "Speed" || route._tag === "SpeedLimit",
      },
      {
        key: "categories",
        label: "Categories",
        hint: "What kinds of files there are, and the folder each goes to",
        icon: "categories",
        href: AppRoute.Categories.href(),
        count: null,
        current: route._tag === "Categories",
      },
      {
        key: "capture",
        label: "Browser capture",
        hint: "Which downloads the browser extension takes over",
        icon: "download",
        href: AppRoute.Capture.href(),
        count: null,
        current: route._tag === "Capture",
      },
    ],
  },
  {
    key: "settings-access",
    heading: "Access",
    fixed: true,
    items: [
      {
        key: "keys",
        label: "API keys",
        hint: "What the browser extension and scripts sign in with",
        icon: "key",
        href: AppRoute.Keys.href(),
        count: counts.keys,
        current: route._tag === "Keys",
      },
    ],
  },
  {
    key: "settings-system",
    heading: "System",
    fixed: true,
    items: [
      {
        key: "tools",
        label: "Tools",
        hint: "The programs Hoard downloads with, and their updates",
        icon: "tools",
        href: AppRoute.Tools.href(),
        count: null,
        current: route._tag === "Tools",
      },
      {
        key: "plugins",
        label: "Plugins",
        hint: "Programs that find the video on sites Hoard can't read by itself",
        icon: "plugin",
        href: AppRoute.Plugins.href(),
        count: null,
        current: route._tag === "Plugins",
      },
      {
        key: "plugin-market",
        label: "Plugin market",
        hint: "Plugins to install with a click",
        icon: "market",
        href: AppRoute.PluginMarket.href(),
        count: null,
        current: route._tag === "PluginMarket",
      },
      {
        key: "about",
        label: "About",
        hint: "Which Hoard this server runs",
        icon: "about",
        href: AppRoute.About.href(),
        count: null,
        current: route._tag === "About",
      },
    ],
  },
];

/** What the navigation draws, and the messages it sends. */
export interface NavOptions<M> {
  readonly sections: ReadonlyArray<NavSection>;
  /** The collapsed icon rail: no fold buttons, every link shown. */
  readonly rail: boolean;
  /** Keeps ids apart between the sidebar and the drawer. */
  readonly prefix: string;
  /** The folded sections, by key. */
  readonly folded: ReadonlyArray<string>;
  readonly onToggleSection: (section: string) => M;
  readonly onFollowLink: M | null;
}

/** A link that also sends `onFollow` when followed: in the drawer, the drawer closes. */
export const followed = <M, L extends { on: (event: "click", message: M) => L }>(
  link: L,
  onFollow: M | null,
): L => (onFollow === null ? link : link.on("click", onFollow));

/** How a link is drawn: in the rail or not, and what following it also sends. */
export type LinkOptions<M> = Pick<NavOptions<M>, "rail" | "onFollowLink">;

/** A link of the navigation; in the rail, its label is a tooltip. */
export const navLink = <M>(h: Html.H<M>, item: NavItem, options: LinkOptions<M>) => {
  const rail = options.rail;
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
      "aria-current": item.current === "area" ? "true" : item.current ? "page" : undefined,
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
  return h.div
    .class("contents")
    .children(
      followed(link, options.onFollowLink),
      hint === undefined
        ? null
        : h.span.class("hint hint-side").attrs({ id: hint, popover: "hint" }).children(item.label),
    );
};

/**
 * A section's heading. In the rail it is for screen readers only; elsewhere
 * it holds the button that folds the section, its chevron before the label.
 */
const heading = <M>(h: Html.H<M>, section: NavSection, options: NavOptions<M>, folded: boolean) => {
  const id = h.id(options.prefix, `section-${section.key}`);
  if (options.rail) return h.h2.class("sr-only").attr("id", id).children(section.heading);
  if (section.fixed === true) {
    return h.h2
      .class(
        "mb-1 px-2.5 py-1 text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-500",
      )
      .attr("id", id)
      .children(section.heading);
  }
  return h.h2
    .class("mb-1")
    .attr("id", id)
    .children(
      h.button
        .class(
          `flex min-h-7 w-full items-center gap-1.5 rounded-md px-2.5 text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase hover:bg-slate-900/5 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-white/6 dark:hover:text-slate-300 pointer-coarse:min-h-10 ${FOCUS}`,
        )
        .attrs({
          type: "button",
          "aria-expanded": `${!folded}`,
          "aria-controls": h.id(options.prefix, `links-${section.key}`),
        })
        .on("click", options.onToggleSection(section.key))
        .children(
          h.span
            .class(
              `flex motion-safe:transition-transform motion-safe:duration-200 ${folded ? "-rotate-90 rtl:rotate-90" : ""}`,
            )
            .children(icon(h, "fold", { size: "size-3.5" })),
          section.heading,
        ),
    );
};

/** The navigation: each section's heading and links. The one part of the sidebar that scrolls. */
export const navigation = <M>(h: Html.H<M>, options: NavOptions<M>) =>
  h.nav
    .class("mt-4 flex-1 space-y-4 overflow-y-auto")
    .attrs({ "aria-label": "Sections", id: options.prefix === "side" ? "sidebar-nav" : undefined })
    .children(
      options.sections.map((section, index) => {
        const folded =
          !options.rail && section.fixed !== true && options.folded.includes(section.key);
        // A folded section still shows the link to the page you are on.
        const hidden = (item: NavItem) => folded && !item.current;
        const shown = section.items.some((item) => !hidden(item));
        return h.div.key(section.key).children(
          heading(h, section, options, folded),
          options.rail && index > 0
            ? h.hr
                .class("mx-2 mb-2 border-slate-200 dark:border-slate-800")
                .attr("aria-hidden", "true")
            : null,
          h.ul
            .class("space-y-0.5")
            .attrs({
              id: h.id(options.prefix, `links-${section.key}`),
              "aria-labelledby": h.id(options.prefix, `section-${section.key}`),
              hidden: shown ? undefined : "",
            })
            .children(
              section.items.map((item) =>
                // Hidden while its section is folded.
                h.li
                  .key(item.key)
                  .attr("hidden", hidden(item) ? "" : undefined)
                  .children(navLink(h, item, options)),
              ),
            ),
        );
      }),
    );
