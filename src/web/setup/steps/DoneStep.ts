/** Step 4: what was made, and the way into the dashboard. */
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { type H, type Model, SetupMessage } from "../components/model.ts";
import { heading } from "./Progress.ts";

/** The step. */
export const doneStep = (h: H, model: Model) =>
  h.div.children(
    heading(h, "title-done", "Hoard is ready"),
    Notice(h, "success", { className: "mt-4" }).children(
      `You are signed in as ${model.username ?? "the admin"}.`,
    ),
    h.ul
      .class("mt-4 space-y-2 text-sm")
      .children(
        h.li.children(
          "Admin account: ",
          h.strong.class("font-medium").children(model.username ?? ""),
        ),
        h.li.children(
          "Browser key: ",
          model.madeName === null
            ? h.span.class(HINT).children("skipped. Make one any time on the API keys page.")
            : h.strong.class("font-mono font-medium").children(model.madeName),
        ),
      ),
    // The only way on from here, so it says what it does as well as showing it.
    button(h, {
      kind: "icon-text",
      tone: "primary",
      label: "Open the dashboard",
      busyLabel: "Opening…",
      icon: "next",
      busy: model.finishing,
      onClick: SetupMessage.ClickedFinish(),
      className: "mt-6 w-full",
    }),
  );
