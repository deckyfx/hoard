/**
 * The sidebar: the mark, the navigation (`Nav.ts`), the total speed and
 * a footer with the server's state, the theme and the account. The same view
 * draws the wide sidebar, the collapsed icon rail and the narrow screen's
 * drawer.
 */
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { ApiError } from "../../domain/ApiError.ts";
import type { Health } from "../../domain/Health.ts";
import { button } from "../../ui/IconButton.ts";
import type { IconName } from "../../ui/icons.ts";
import { AppRoute } from "../routes.ts";
import { menu } from "../shared/Menu.ts";
import { brandMark } from "../shared/parts.ts";
import { formatLimit, LIMIT_PRESETS } from "../settings/speedLimit.ts";
import { FOCUS } from "../../ui/tokens.ts";
import type { Theme } from "./Preferences.ts";
import { followed, navigation, type NavSection } from "./Nav.ts";
import { serverState, speedCard, type SpeedFacts } from "./SidebarStatus.ts";

export type { SpeedFacts } from "./SidebarStatus.ts";

/** The theme control's icon and words, by the stored choice. */
export const THEME_LOOK: Readonly<
  Record<Theme, { readonly icon: IconName; readonly label: string }>
> = {
  system: { icon: "themeSystem", label: "System" },
  light: { icon: "themeLight", label: "Light" },
  dark: { icon: "themeDark", label: "Dark" },
};

/** What the sidebar draws, and the messages it sends. */
export interface SidebarOptions<M> {
  readonly sections: ReadonlyArray<NavSection>;
  /** The folded sections, by key; the rail shows every link regardless. */
  readonly folded: ReadonlyArray<string>;
  readonly collapsed: boolean;
  /** Drawn in the drawer: never collapsed, with a Close button and distinct ids. */
  readonly inDrawer: boolean;
  readonly speed: SpeedFacts | null;
  /** The speed limit of each download: `null` off, `undefined` while not known. */
  readonly limit: number | null | undefined;
  readonly health: AsyncResult.AsyncResult<Health, ApiError>;
  readonly theme: Theme;
  readonly username: string;
  readonly openMenu: string | null;
  readonly signingOut: boolean;
  readonly onToggleCollapse: M;
  readonly onCloseDrawer: M;
  readonly onFollowLink: M | null;
  /** A section's heading was pressed: fold it, or unfold it. */
  readonly onToggleSection: (section: string) => M;
  readonly onToggleMenu: (menu: string, open: boolean) => M;
  readonly onChooseTheme: (theme: Theme) => M;
  readonly onSignOut: M;
  /** A limit chosen from the speed card's menu: bytes per second, or `null` for off. */
  readonly onChooseLimit: (bytes: number | null) => M;
  /** Custom… in that menu: the Speed limit page. */
  readonly onCustomLimit: M;
}

/**
 * The speed card's Limit control: the limit now, opening a menu of Off, the
 * presets and Custom…, which goes to the Speed limit page.
 */
const limitMenu = <M>(h: Html.H<M>, options: SidebarOptions<M>, id: string) => {
  const limit = options.limit;
  return h.div.class("mt-2.5 border-t border-slate-900/6 pt-2 dark:border-white/8").children(
    menu(h, {
      id,
      open: options.openMenu === id,
      onToggle: (open) => options.onToggleMenu(id, open),
      placement: "above",
      trigger: {
        kind: "icon-text",
        icon: "limit",
        label: `Limit: ${limit === undefined ? "…" : formatLimit(limit)}`,
        className:
          "min-h-8 w-full justify-start border-0 bg-transparent px-1.5 py-1 text-xs text-slate-600 shadow-none hover:bg-slate-900/5 dark:bg-transparent dark:text-slate-300 dark:hover:bg-white/6 pointer-coarse:min-h-10",
      },
      heading: "Speed limit of each download",
      items: [
        { label: "Off", checked: limit === null, onClick: options.onChooseLimit(null) },
        ...LIMIT_PRESETS.map((bytes) => ({
          label: formatLimit(bytes),
          checked: limit === bytes,
          onClick: options.onChooseLimit(bytes),
        })),
        { label: "Custom…", separated: true, onClick: options.onCustomLimit },
      ],
    }),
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
    navigation(h, {
      sections: options.sections,
      rail,
      prefix,
      folded: options.folded,
      onToggleSection: options.onToggleSection,
      onFollowLink: options.onFollowLink,
    }),
    speedCard(
      h,
      options.speed,
      rail,
      prefix,
      rail ? null : limitMenu(h, options, `${prefix}-limit`),
    ),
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
