/** What the scripts in pages and the service worker say to each other. Types only. */

/** How the button on videos looks. */
export interface ButtonLook {
  /** Only the round icon. */
  readonly small: boolean;
  /** Seen all the time, not only with the pointer over the video. */
  readonly always: boolean;
}

/** From a page. */
export type PageMessage =
  /** The keys held at a click. */
  | { readonly clicked: ReadonlyArray<string> }
  /** Asks for the {@link ButtonLook}, or `null` for no button on this page. */
  | { readonly look: true }
  /** The button on a video was pressed; `src` is what the video plays, which may be no address. */
  | { readonly download: { readonly src: string } }
  /** From the popup, never a page: forget the streams of the tab with this id. */
  | { readonly clearStreams: number };
