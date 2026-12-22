import { Context, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { button } from "../../ui/IconButton.ts";

/** The clipboard refused the text. */
export class ClipboardError extends Schema.TaggedError<ClipboardError>()("ClipboardError", {}) {}

/**
 * Writes text to the system clipboard. Its own service, so tests need no
 * browser.
 */
export class Clipboard extends Context.Service<
  Clipboard,
  { write(text: string): Effect.Effect<void, ClipboardError> }
>()("hoard/web/Clipboard") {
  /**
   * The browser's clipboard. `navigator.clipboard` exists only on HTTPS and
   * localhost, and Hoard may be served over plain HTTP on a home network, so
   * it falls back to the older `execCommand("copy")` there. Both start at
   * once, while the click still allows a copy.
   */
  static readonly layerBrowser = Layer.succeed(Clipboard, {
    write: (text) =>
      Effect.tryPromise({
        try: async () => {
          // A missing API, or a refusal, falls through to the old way.
          const modern = navigator.clipboard?.writeText(text);
          if (modern !== undefined) {
            const ok = await modern.then(
              () => true,
              () => false,
            );
            if (ok) return;
          }
          if (!legacyCopy(text)) throw new Error("Copy refused");
        },
        catch: () => new ClipboardError(),
      }),
  });
}

/**
 * Copies through a hidden field; returns whether the browser says it worked.
 *
 * While a modal dialog is open the rest of the page is inert, and an inert
 * field cannot be focused or selected, so the copy silently misses (and
 * `execCommand` may still answer `true`). The field therefore goes inside the
 * topmost open modal dialog when there is one, else into the body. It is
 * removed afterwards and focus goes back to where it was.
 */
export const legacyCopy = (text: string): boolean => {
  const previous = document.activeElement;
  const modals = document.querySelectorAll("dialog[open]:modal");
  const host = modals.item(modals.length - 1) ?? document.body;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  host.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
};

/** Facts the copy button reacts to. */
export const CopyMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  SucceededCopy: {},
  FailedCopy: {},
  ExpiredFeedback: {},
});

/**
 * Copies the given text. The text stays {@link Redacted} through props, Model
 * and the command's arguments, so nothing logs or prints a key; it is opened
 * only for the call that writes it to the clipboard.
 */
export class CopyText extends Command.Service<CopyText>()("web/CopyText", {
  args: { text: Schema.Redacted(Schema.String) },
  success: CopyMessage,
  // A newer click interrupts an older copy, so a late result cannot replace newer feedback.
  mode: "switch",
}) {
  /** Runs over {@link Clipboard}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const clipboard = yield* Clipboard;
      return ({ text }) =>
        clipboard.write(Redacted.value(text)).pipe(
          Effect.match({
            onSuccess: () => CopyMessage.SucceededCopy(),
            onFailure: () => CopyMessage.FailedCopy(),
          }),
        );
    }),
  );
}

const Feedback = Schema.Literals(["idle", "copied", "failed"]);

/**
 * A Copy button with its own confirmation. The bubble beside it is the live
 * region, outside the button, so screen readers hear the same words people
 * see; it empties after two seconds. The button is never disabled: copying
 * again is harmless, and a failure may be retried.
 */
export const CopyButtonNoDeps = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    /** Redacted, so a secret such as a new API key is never held as plain text. */
    text: Schema.Redacted(Schema.String),
    /** What is copied, such as `command`: the button is named `Copy command`. */
    what: Schema.String,
  }),
  model: Schema.Struct({ feedback: Feedback, round: Schema.Finite }),
  message: CopyMessage,
}).make({
  init: () => ({ feedback: "idle" as const, round: 0 }),
  update: {
    ClickedCopy: ($) => $.run(CopyText.make({ text: $.props.text })),
    SucceededCopy: ($) => $.evolve({ feedback: "copied", round: (n) => n + 1 }),
    FailedCopy: ($) => $.evolve({ feedback: "failed", round: (n) => n + 1 }),
    ExpiredFeedback: ($) => $.evolve({ feedback: "idle" }),
  },
  // Keyed by round, so a second click restarts the wait instead of adding one.
  subscriptions: ({ model }) => [
    model.feedback !== "idle" &&
      Subscription.make("feedback", model.round, () =>
        Stream.fromEffect(Effect.as(Effect.sleep("2 seconds"), CopyMessage.ExpiredFeedback())),
      ),
  ],
  view: (h, model) =>
    h.span.class("relative inline-flex items-center").children(
      // Not colour alone: the glyph turns into a tick while the bubble says so.
      button(h, {
        kind: "icon",
        label: `Copy ${h.props.what}`,
        icon: model.feedback === "copied" ? "check" : "copy",
        tone: model.feedback === "copied" ? "primary" : "neutral",
        onClick: CopyMessage.ClickedCopy(),
      }),
      h.span
        .class(
          `pointer-events-none absolute bottom-full left-1/2 mb-1 -translate-x-1/2 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap shadow transition-opacity motion-reduce:transition-none ${
            model.feedback === "idle" ? "opacity-0" : "opacity-100"
          } ${
            model.feedback === "failed"
              ? "bg-red-700 text-white dark:bg-red-400 dark:text-slate-950"
              : "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
          }`,
        )
        .attr("role", "status")
        .children(
          model.feedback === "copied"
            ? "Copied"
            : model.feedback === "failed"
              ? "Copy failed. Select the text and copy it by hand."
              : null,
        ),
    ),
});

/** The copy button. The entry module provides the {@link Clipboard}. */
export const CopyButton = CopyButtonNoDeps.pipe(Component.provide(CopyText.layer));
