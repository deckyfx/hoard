/** The Speed & queue page's cards beside the limit's form: how many downloads run at once, and the speed indicator. */
import { SIMULTANEOUS } from "../../../domain/Settings.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT, INPUT, LABEL } from "../../../ui/tokens.ts";
import { type H, SettingsMessage, SettingsNotice } from "../components/model.ts";

/** 1 to 9. */
const COUNTS = Array.from(
  { length: SIMULTANEOUS.max - SIMULTANEOUS.min + 1 },
  (_, index) => SIMULTANEOUS.min + index,
);

/** The queue: how many downloads run at once, saved as it is chosen. `undefined` while not known. */
export const queueCard = (h: H, atOnce: number | undefined, notice: SettingsNotice) => {
  const headingId = h.id("queue-heading");
  const selectId = h.id("at-once");
  const hintId = h.id("at-once-hint");
  return h.section
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("Queue"),
      h.div.class("mt-4 space-y-1.5").children(
        h.label.class(LABEL).attr("for", selectId).children("Downloads at once"),
        h.div.class("w-24").children(
          h.select
            .class(`${INPUT} pr-8 tabular-nums`)
            .attrs({
              id: selectId,
              name: "at-once",
              "aria-describedby": hintId,
              disabled: atOnce === undefined ? "" : undefined,
            })
            .value(atOnce === undefined ? "" : String(atOnce))
            .on("change", ({ value }) => SettingsMessage.ChoseAtOnce({ count: Number(value) }))
            .children(
              COUNTS.map((count) =>
                h.option.key(String(count)).attr("value", String(count)).children(String(count)),
              ),
            ),
        ),
        h.p
          .class(HINT)
          .attr("id", hintId)
          .children(
            "The others wait in the queue: Unfinished shows it in order, and there you can change the order. A lower number stops nothing that runs; no other download starts until fewer run.",
          ),
      ),
      liveRegion(h, "status").children(
        SettingsNotice.match(notice, {
          Idle: () => null,
          Done: ({ text }) => Notice(h, "success", { className: "mt-3" }).children(text),
          Refused: ({ reason }) =>
            Notice(h, "danger", { className: "mt-3" }).children(`Not saved. ${reason}`),
        }),
      ),
    );
};

/** Whether the total speed floats over the page, in this browser. */
export const indicatorCard = (h: H, shown: boolean) => {
  const headingId = h.id("indicator-heading");
  const boxId = h.id("show-speed");
  const hintId = h.id("show-speed-hint");
  return h.section
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("Speed indicator"),
      h.div.class("mt-4 flex items-start gap-2.5").children(
        h.input
          .class("check mt-0.5 shrink-0")
          .attrs({ id: boxId, type: "checkbox", "aria-describedby": hintId })
          .checked(shown)
          .on("change", ({ checked }) => SettingsMessage.ToggledShowSpeed({ shown: checked })),
        h.div.children(
          h.label.class("text-sm font-medium").attr("for", boxId).children("Show speed indicator"),
          h.p
            .class(HINT)
            .attr("id", hintId)
            .children(
              "The total speed, at the bottom right of every page. This applies to this browser only. When it is hidden, the status bar under the downloads shows the total speed.",
            ),
        ),
      ),
    );
};
