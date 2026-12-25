/**
 * The sidebar: the mark, the navigation (`Nav.ts`), which alone scrolls, and
 * a footer with the Settings link, the server's state, the theme and the
 * account. In the settings area the navigation is the settings' own menu,
 * under a link back to the downloads. The same view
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
import { FOCUS } from "../../ui/tokens.ts";
import type { Theme } from "./Preferences.ts";
import { followed, navigation, navLink, type NavSection } from "./Nav.ts";
import { serverState } from "./SidebarStatus.ts";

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
  /** A settings page shows: the navigation is the settings' menu. */
  readonly inSettings: boolean;
  /** Where Settings goes: a page on a wide window, the list of pages in the drawer. */
  readonly settingsHref: string;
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
}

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
    options.inSettings
      ? h.div
          .key("back")
          .class("mt-4")
          .children(
            navLink(
              h,
              {
                key: "back",
                label: "Back to downloads",
                icon: "back",
                href: AppRoute.Downloads.href(),
                count: null,
                current: false,
              },
              { rail, onFollowLink: options.onFollowLink },
            ),
          )
      : null,
    navigation(h, {
      sections: options.sections,
      rail,
      prefix,
      folded: options.folded,
      onToggleSection: options.onToggleSection,
      onFollowLink: options.onFollowLink,
    }),
    h.div.class("mt-2 space-y-1 border-t border-slate-200 pt-2 dark:border-slate-800").children(
      navLink(
        h,
        {
          key: "settings",
          label: "Settings",
          icon: "settings",
          href: options.settingsHref,
          count: null,
          current: options.inSettings ? "area" : false,
        },
        { rail, onFollowLink: options.onFollowLink },
      ),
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
