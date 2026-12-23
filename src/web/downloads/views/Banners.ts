/** The banners above the list: the server away, a failed row action, and bulk actions. */
import { button } from "../../../ui/IconButton.ts";
import { Notice, NOTICE_TONE } from "../../../ui/Notice.ts";
import { REPORT_NAMES } from "../batch.ts";
import { DownloadsMessage, type H, type Model } from "../components/model.ts";
import { plural } from "../list.ts";

/** The note for a bulk action whose replies this page can no longer follow. */
export const TRACKING_ENDED =
  "Tracking of the last bulk action ended. Check the list for the outcome.";

/** How a report's tone reads as a notice. */
const REPORT_TONE = { success: "success", partial: "warning", failure: "danger" } as const;

/**
 * A bulk action's report: the short text the live region says, and when more
 * failed than it names, a toggle that opens every failed target with how it
 * ended, so each can be found and checked.
 */
const reportBanner = (h: H, report: NonNullable<Model["report"]>, open: boolean) => {
  const more = report.failures.length > REPORT_NAMES;
  const listId = h.id("report-list");
  return h.div
    .key("report")
    .class("banner")
    .children(
      h.div.class(`${NOTICE_TONE[REPORT_TONE[report.tone]]} space-y-2`).children(
        h.p.attr("data-report", report.tone).children(report.text),
        more
          ? button(h, {
              kind: "text",
              label: open ? "Show fewer" : `Show all ${report.failures.length}`,
              className: "min-h-8 px-2 py-1 text-sm",
              attrs: { "aria-expanded": open ? "true" : "false", "aria-controls": listId },
              onClick: DownloadsMessage.ToggledReport(),
            })
          : null,
        more && open
          ? h.ul
              .class("report-list")
              .attrs({ id: listId, "aria-label": "Every download that didn't succeed" })
              .children(
                report.failures.map((failure, index) =>
                  h.li
                    .key(`${index}`)
                    .children(
                      h.span.class("font-medium").children(failure.name),
                      ` — ${failure.detail}`,
                    ),
                ),
              )
          : null,
      ),
    );
};

/** While a bulk action waits for its answers, the next one waits too: says so, with a way out. */
const pendingBanner = (h: H, batch: NonNullable<Model["batch"]>) =>
  h.div
    .key("pending")
    .class("banner flex flex-wrap items-center gap-x-3 gap-y-1")
    .children(
      h.p
        .class("text-sm text-slate-600 dark:text-slate-300")
        .attr("data-pending", "")
        .children(
          `Waiting for ${plural(
            batch.targets.length - batch.results.length,
            "answer",
          )}; the next bulk action can start after.`,
        ),
      // The operator need not wait out the deadline: what hasn't answered counts as no answer.
      button(h, {
        kind: "text",
        label: "Stop waiting",
        className: "min-h-8 px-2 py-1 text-sm",
        onClick: DownloadsMessage.ClickedStopWaiting(),
      }),
    );

/** Every banner the model calls for, in order. */
export const banners = (h: H, model: Model, unreachable: boolean) => [
  unreachable
    ? Notice(h, "warning", { announce: "status", className: "banner" })
        .key("unreachable")
        .children("Can't reach the server. These may be out of date; trying again…")
    : null,
  model.actionError === null
    ? null
    : h.div
        .key("action-error")
        .class("banner")
        .children(Notice(h, "danger", { announce: true }).children(model.actionError)),
  // Back or forward dropped a bulk action still waiting: its outcome isn't known here.
  model.trackingEnded
    ? h.div
        .key("tracking")
        .class("banner")
        .children(
          Notice(h, "warning", { announce: "alert" })
            .attr("data-tracking", "")
            .children(TRACKING_ENDED),
        )
    : null,
  model.batch === null ? null : pendingBanner(h, model.batch),
  // The live region says it; the banner keeps it in sight.
  model.report === null ? null : reportBanner(h, model.report, model.reportOpen),
];
