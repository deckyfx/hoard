/**
 * Boxed messages: banners, callouts and alerts, in four tones. A notice that
 * appears in answer to something the person did is announced: `status` for
 * news (saved, added), `alert` for a failure that needs attention now. A
 * notice that is simply part of the page (a standing warning) takes no role.
 *
 * Where a message comes and goes, keep an always-present live region around
 * it ({@link liveRegion}), so screen readers hear it appear.
 */
import type { Html } from "effect/ui/html";

import { FAILURE, INFO, SUCCESS, WARNING } from "./tokens.ts";

/** What a notice's colour says. */
export type NoticeTone = "info" | "success" | "warning" | "danger";

/** How a notice is announced, if at all. */
export type NoticeRole = "status" | "alert";

/** The class list of each tone. */
export const NOTICE_TONE: Readonly<Record<NoticeTone, string>> = {
  info: INFO,
  success: SUCCESS,
  warning: WARNING,
  danger: FAILURE,
};

/** The role a tone takes when it is announced: failures interrupt, the rest wait. */
export const announcedAs = (tone: NoticeTone): NoticeRole =>
  tone === "danger" ? "alert" : "status";

/** What {@link Notice} draws besides its text. */
export interface NoticeOptions {
  /** `true` announces it with the tone's role ({@link announcedAs}); a role names it outright. */
  readonly announce?: boolean | NoticeRole;
  /** More classes, such as a margin. */
  readonly className?: string;
}

/**
 * A boxed message. The root is the hole: chain `.children(text)` and any
 * attribute (`id`, `data-*`) onto it.
 */
export const Notice = <M>(h: Html.H<M>, tone: NoticeTone, options: NoticeOptions = {}) => {
  const role =
    options.announce === undefined || options.announce === false
      ? undefined
      : options.announce === true
        ? announcedAs(tone)
        : options.announce;
  return h.p
    .class(
      options.className === undefined
        ? NOTICE_TONE[tone]
        : `${options.className} ${NOTICE_TONE[tone]}`,
    )
    .attr("role", role);
};

/**
 * An always-present live region that a notice appears in. Empty, it takes no
 * room. The root is the hole: chain `.children(notice or null)`.
 */
export const liveRegion = <M>(h: Html.H<M>, role: NoticeRole) => h.div.attr("role", role);
