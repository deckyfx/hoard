/**
 * Runs in every page while "Download button on videos" is on: puts a button on
 * each video, over the page rather than in it, so no page's styles or scripts
 * touch it. The service worker decides what a press downloads.
 */
import type { ButtonLook, PageMessage } from "../shared/pageMessages.ts";

/** Smaller videos are previews and ads, on which a button would only be in the way. */
const SMALLEST = { width: 200, height: 110 } as const;

/** Between the button and the video's edge. */
const GAP = 10;

/** How often videos that came, went or moved without a scroll are looked for. */
const LOOK_MS = 1000;

const STYLE = `
  :host { all: initial; }
  .bar {
    position: fixed; z-index: 2147483647; display: flex; align-items: center; gap: 2px;
    padding: 3px; border-radius: 999px; background: #047857; color: #fff;
    font: 600 13px/1 system-ui, sans-serif; box-shadow: 0 1px 6px rgb(0 0 0 / .45);
    transition: opacity .15s;
  }
  .bar[hidden] { display: none; }
  .bar.away:not(:focus-within) { opacity: 0; pointer-events: none; }
  button {
    all: unset; box-sizing: border-box; display: flex; align-items: center; justify-content: center;
    gap: 6px; min-width: 28px; height: 28px; padding: 0 6px; border-radius: 999px; cursor: pointer;
  }
  button:hover { background: #065f46; }
  button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.25;
    stroke-linecap: round; stroke-linejoin: round; }
  @media (prefers-reduced-motion: reduce) { .bar { transition: none; } }
  @media (forced-colors: active) { .bar { border: 1px solid ButtonBorder; } }
`;

const DOWNLOAD = ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"];
const CLOSE = ["M18 6 6 18", "m6 6 12 12"];

const icon = (paths: ReadonlyArray<string>): SVGSVGElement => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
};

const makeButton = (name: string, paths: ReadonlyArray<string>, onPress: () => void) => {
  const button = document.createElement("button");
  button.type = "button";
  button.title = name;
  button.setAttribute("aria-label", name);
  button.append(icon(paths));
  // A page's own scripts may not press it.
  button.addEventListener("click", (event) => event.isTrusted && onPress());
  return button;
};

/** Whether this script still belongs to the running extension: an update cuts it off. */
const isAlive = (): boolean =>
  (chrome.runtime as { readonly id?: string } | undefined)?.id !== undefined;

/** Asks the worker; `undefined` once the extension was updated under the page. */
const send = async <A>(message: PageMessage): Promise<A | undefined> => {
  try {
    return await chrome.runtime.sendMessage<PageMessage, A>(message);
  } catch {
    return undefined;
  }
};

/** How far up a video's player is looked for. */
const PARENTS = 8;

/** The part two boxes share. */
const shared = (a: DOMRect, b: DOMRect): DOMRect => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return new DOMRect(
    left,
    top,
    Math.max(Math.min(a.right, b.right) - left, 0),
    Math.max(Math.min(a.bottom, b.bottom) - top, 0),
  );
};

const bigEnough = ({ width, height }: DOMRect): boolean =>
  width >= SMALLEST.width && height >= SMALLEST.height;

/**
 * The part of a video its player lets through. A player may park its video out
 * of sight until it plays, as YouTube does: then the player's own box counts.
 */
const boxOf = (video: HTMLVideoElement): DOMRect => {
  let box = video.getBoundingClientRect();
  if (!bigEnough(box)) return box;
  let parent = video.parentElement;
  for (let up = 0; up < PARENTS && parent !== null && parent !== document.body; up += 1) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    const clip = parent.getBoundingClientRect();
    if (overflowX !== "visible" && overflowY !== "visible" && bigEnough(clip)) {
      const part = shared(box, clip);
      const scrolls = /auto|scroll/.test(overflowX + overflowY);
      // Scrolled out of its list, not parked in its player: nowhere to be seen.
      if (scrolls && !bigEnough(part)) return part;
      box = bigEnough(part) ? part : clip;
    }
    parent = parent.parentElement;
  }
  return box;
};

/** Where the video is, when a button on it could be seen; `null` otherwise. */
const placeOf = (video: HTMLVideoElement): DOMRect | null => {
  const box = boxOf(video);
  const seen =
    bigEnough(box) &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < innerHeight &&
    box.left < innerWidth;
  return seen && video.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    ? box
    : null;
};

const start = (): void => {
  const videos = document.getElementsByTagName("video");
  const bars = new Map<HTMLVideoElement, HTMLElement>();
  /** Closed by the user, until the page loads again. */
  const closed = new WeakSet<HTMLVideoElement>();
  const host = document.createElement("hoard-video-button");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STYLE);
  root.adoptedStyleSheets = [sheet];
  // The page's shortcuts and players do not hear what is meant for the button.
  for (const type of [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "dblclick",
    "keydown",
    "keyup",
  ]) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }

  let look: ButtonLook | null = null;
  let pointer = { x: -1, y: -1 };

  const barFor = (video: HTMLVideoElement, { small }: ButtonLook): HTMLElement => {
    const made = document.createElement("div");
    made.className = "bar";
    const press = makeButton("Download with Hoard", DOWNLOAD, () => {
      void send({ download: { src: video.currentSrc || video.src } });
    });
    if (!small) press.append("Download");
    made.append(
      press,
      makeButton("Hide this button", CLOSE, () => {
        closed.add(video);
        draw();
      }),
    );
    root.append(made);
    bars.set(video, made);
    return made;
  };

  const clear = (): void => {
    for (const bar of bars.values()) bar.remove();
    bars.clear();
    host.remove();
  };

  const draw = (): void => {
    const now = look;
    if (now === null) return clear();
    const present = new Set<HTMLVideoElement>(videos);
    for (const [video, bar] of bars) {
      if (present.has(video) && !closed.has(video)) continue;
      bar.remove();
      bars.delete(video);
    }
    for (const video of present) {
      if (closed.has(video)) continue;
      const box = placeOf(video);
      const bar = bars.get(video) ?? (box === null ? null : barFor(video, now));
      if (bar === null) continue;
      bar.hidden = box === null;
      if (box === null) continue;
      bar.style.top = `${Math.max(box.top, 0) + GAP}px`;
      bar.style.right = `${Math.max(document.documentElement.clientWidth - box.right, 0) + GAP}px`;
      const over =
        pointer.x >= box.left &&
        pointer.x <= box.right &&
        pointer.y >= box.top &&
        pointer.y <= box.bottom;
      bar.classList.toggle("away", !now.always && !over);
    }
    if (bars.size > 0 && !host.isConnected) document.documentElement.append(host);
  };

  /** One drawing a frame, however many events ask for it. */
  let waiting = false;
  const drawSoon = (): void => {
    if (waiting || (bars.size === 0 && videos.length === 0)) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      draw();
    });
  };

  /** Reads the settings. */
  const ask = async (): Promise<void> => {
    const next = (await send<ButtonLook | null>({ look: true })) ?? null;
    if (JSON.stringify(next) !== JSON.stringify(look)) clear();
    look = next;
    draw();
  };

  const passive = { capture: true, passive: true } as const;
  addEventListener("scroll", drawSoon, passive);
  addEventListener("resize", drawSoon, passive);
  document.addEventListener(
    "pointermove",
    ({ clientX, clientY }) => {
      pointer = { x: clientX, y: clientY };
      if (look?.always === false) drawSoon();
    },
    passive,
  );
  document.documentElement.addEventListener("pointerleave", () => {
    pointer = { x: -1, y: -1 };
    if (look?.always === false) drawSoon();
  });
  // The settings changed.
  chrome.runtime.onMessage.addListener(() => void ask());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void ask();
  });
  const looking = setInterval(() => {
    if (!isAlive()) {
      // The extension was updated: its new script puts up a button that works.
      clearInterval(looking);
      look = null;
      return clear();
    }
    if (document.visibilityState === "visible") drawSoon();
  }, LOOK_MS);
  void ask();
};

// Pages already open get the script a second time when the switch is turned on again.
const page = globalThis as typeof globalThis & { hoardButton?: () => boolean };
if (page.hoardButton?.() !== true) {
  page.hoardButton = isAlive;
  start();
}
