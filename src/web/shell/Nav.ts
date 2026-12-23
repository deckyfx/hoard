/**
 * The sidebar's navigation: its sections as data, and the view that draws
 * them. Each section's heading is a disclosure button that folds its links;
 * the collapsed icon rail ignores folding and shows every link.
 */
import type { Html } from "effect/ui/html";

import { nativeHints } from "../../ui/IconButton.ts";
import { icon, type IconName } from "../../ui/icons.ts";
import { FOCUS } from "../../ui/tokens.ts";
import { type DownloadsView, VIEWS } from "../downloads/list.ts";
import { AppRoute } from "../routes.ts";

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

/** A group of links under a heading that folds them. */
export interface NavSection {
  /** Unique in the navigation; the stored fold state names sections by it. */
  readonly key: string;
  readonly heading: string;
  readonly items: ReadonlyArray<NavItem>;
}

/** What the navigation counts. */
export interface NavCounts {
  readonly views: Readonly<Record<DownloadsView, number>> | null;
  readonly keys: number | null;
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
      key: "settings",
      heading: "Settings",
      items: [
        {
          key: "keys",
          label: "API keys",
          icon: "key",
          href: AppRoute.Keys.href(),
          count: counts.keys,
          current: route._tag === "Keys",
        },
        {
          key: "speed-limit",
          label: "Speed limit",
          icon: "limit",
          href: AppRoute.SpeedLimit.href(),
          count: null,
          // `/settings` shows this page until the app replaces the address.
          current: route._tag === "SpeedLimit" || route._tag === "Settings",
        },
        {
          key: "tools",
          label: "Tools",
          icon: "tools",
          href: AppRoute.Tools.href(),
          count: null,
          current: route._tag === "Tools",
        },
        {
          key: "about",
          label: "About",
          icon: "about",
          href: AppRoute.About.href(),
          count: null,
          current: route._tag === "About",
        },
      ],
    },
  ];
};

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

/** A link of the navigation; in the rail, its label is a tooltip. `hidden` while its section is folded. */
const navLink = <M>(h: Html.H<M>, item: NavItem, options: NavOptions<M>, hidden: boolean) => {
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
  return h.li
    .key(item.key)
    .attr("hidden", hidden ? "" : undefined)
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

/** The navigation: each section's heading and links. */
export const navigation = <M>(h: Html.H<M>, options: NavOptions<M>) =>
  h.nav
    .class("mt-4 flex-1 space-y-4 overflow-y-auto")
    .attrs({ "aria-label": "Sections", id: options.prefix === "side" ? "sidebar-nav" : undefined })
    .children(
      options.sections.map((section, index) => {
        const folded = !options.rail && options.folded.includes(section.key);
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
            .children(section.items.map((item) => navLink(h, item, options, hidden(item)))),
        );
      }),
    );
