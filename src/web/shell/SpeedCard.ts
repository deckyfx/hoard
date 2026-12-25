/**
 * The total speed, floating over the page at the bottom end, above the status
 * bar: a card with the speed, a line of the last minute, what runs and the
 * speed limit's menu, or a round button with the speed alone.
 */
import { Html } from "effect/ui/html";

import { button } from "../../ui/IconButton.ts";
import { FOCUS } from "../../ui/tokens.ts";
import { formatLimit, LIMIT_PRESETS } from "../settings/speedLimit.ts";
import { speedParts } from "../shared/format.ts";
import { menu } from "../shared/Menu.ts";
import { sparkline } from "../shared/Sparkline.ts";

/** What the speed card shows. */
export interface SpeedFacts {
  readonly samples: ReadonlyArray<number>;
  readonly bps: number;
  readonly downloading: number;
  readonly queued: number;
}

/** What the card draws, and the messages it sends. */
export interface SpeedCardOptions<M> {
  readonly speed: SpeedFacts | null;
  readonly open: boolean;
  /** The speed limit of each download: `null` off, `undefined` while not known. */
  readonly limit: number | null | undefined;
  readonly openMenu: string | null;
  readonly onToggle: M;
  readonly onToggleMenu: (menu: string, open: boolean) => M;
  /** A limit chosen from the menu: bytes per second, or `null` for off. */
  readonly onChooseLimit: (bytes: number | null) => M;
  /** Custom… in that menu: the Speed & queue page. */
  readonly onCustomLimit: M;
}

/** The control that opens the card or closes it: the focus goes to the one that took its place. */
export const SpeedToggleRef = Html.ref("SpeedToggle", "button");

/** The card's Limit control: the limit now, opening a menu of Off, the presets and Custom…. */
const limitMenu = <M>(h: Html.H<M>, options: SpeedCardOptions<M>) => {
  const { limit } = options;
  const id = "speed-limit";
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

/** The card, or its round button while closed. */
export const speedCard = <M>(h: Html.H<M>, options: SpeedCardOptions<M>) => {
  const { speed } = options;
  const [value, unit] = speedParts(speed?.bps ?? 0);
  if (!options.open) {
    return h.button
      .key("speed-fab")
      .ref(SpeedToggleRef)
      .class(`speed-float speed-fab tabular-nums ${FOCUS}`)
      .attrs({
        type: "button",
        "aria-expanded": "false",
        "aria-label": `Total speed ${value} ${unit}. Show details`,
        title: "Show the total speed",
      })
      .on("click", options.onToggle)
      .children(
        h.span.class("text-sm leading-none font-semibold").children(value),
        h.span.class("mt-0.5 text-[0.625rem] leading-none").children(unit),
      );
  }
  const titleId = h.id("speed-title");
  const samples = speed?.samples ?? [];
  const [peakValue, peakUnit] = speedParts(Math.max(0, ...samples));
  return h.section
    .key("speed-card")
    .class("speed-float speed-card")
    .attr("aria-labelledby", titleId)
    .children(
      h.div.class("flex items-start justify-between").children(
        h.h2
          .class(
            "text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400",
          )
          .attr("id", titleId)
          .children("Total speed"),
        h.div.class("-mt-2.5 -mr-2.5").children(
          button(h, {
            kind: "icon",
            ghost: true,
            key: "close-speed",
            ref: SpeedToggleRef,
            label: "Shrink the total speed",
            icon: "fold",
            onClick: options.onToggle,
            attrs: { "aria-expanded": "true" },
          }),
        ),
      ),
      h.p
        .class("-mt-1 flex items-baseline gap-1 tabular-nums")
        .children(
          h.span
            .class("text-2xl font-semibold tracking-tight text-slate-950 dark:text-white")
            .children(value),
          h.span.class("text-sm text-slate-500 dark:text-slate-400").children(unit),
        ),
      h.div
        .class("mt-2")
        .children(
          sparkline(h, samples, `Total speed over the last minute, peak ${peakValue} ${peakUnit}`),
        ),
      h.p
        .class("mt-2 text-xs text-slate-500 tabular-nums dark:text-slate-400")
        .children(
          speed === null ? "…" : `${speed.downloading} downloading · ${speed.queued} queued`,
        ),
      limitMenu(h, options),
    );
};
