/** A line of code, such as a command or a key, shown whole with its copy button. */
import type { Redacted } from "effect";
import type { Html } from "effect/ui/html";

import { CopyButton } from "./CopyButton.ts";

/** What {@link copyable} shows. */
export interface CopyableOptions {
  /** The code's id. */
  readonly id: string;
  readonly text: Redacted.Redacted<string>;
  /** What the copy button names, such as `API key`. */
  readonly what: string;
  /** The id of a label that names the code. */
  readonly labelledBy?: string;
  /** The copy button's key, among other copy buttons. */
  readonly key?: string;
  /** More classes, such as a margin. */
  readonly className?: string;
  /** The code as it is shown: the secret's text, which only this page sees. */
  readonly shown: string;
}

/** The code, wrapped so it can be read and selected by hand too, and its copy button. */
export const copyable = <M>(h: Html.H<M>, options: CopyableOptions) =>
  h.div
    .class(
      `${options.className === undefined ? "" : `${options.className} `}flex items-start gap-2 rounded-lg border border-slate-300 bg-slate-100 p-2 pl-3 dark:border-slate-700 dark:bg-slate-950`,
    )
    .children(
      h.code
        .class("min-w-0 flex-1 self-center font-mono text-sm break-all select-all")
        .attrs({ id: options.id, "aria-labelledby": options.labelledBy })
        .children(options.shown),
      CopyButton(h, {
        ...(options.key === undefined ? {} : { key: options.key }),
        props: { text: options.text, what: options.what },
      }),
    );
