/**
 * Keyboard behaviour of the page's toolbars and menus, as the HTML
 * `focusgroup` attribute gives it, for browsers that lack it, and the menu
 * behaviour no browser gives by itself.
 *
 * The views mark a toolbar with `focusgroup="toolbar wrap"` and a menu with
 * `focusgroup="menu nomemory"` on the element inside its popover. Where the
 * browser has `focusgroup`, it moves focus with the arrow keys and keeps one
 * tab stop; elsewhere {@link installFocusgroupFallback} does, with listeners
 * on the document, so rows that render later need nothing.
 *
 * Opening a menu from the keyboard moves focus to its first item in every
 * browser; opening it with the pointer leaves focus on the trigger.
 */

/** Items a group moves between: its own enabled controls, not those of a nested group. */
const itemsOf = (group: Element): ReadonlyArray<HTMLElement> =>
  [...group.querySelectorAll<HTMLElement>("button, a[href], input")].filter(
    (item) =>
      item.closest("[focusgroup]") === group &&
      !(item instanceof HTMLButtonElement && item.disabled) &&
      item.closest("[hidden]") === null,
  );

/** What {@link tabStop} knows of one control of a toolbar. */
export interface StopCandidate {
  /** Enabled, shown and rendered: Tab can land on it. `aria-disabled` keeps it reachable. */
  readonly reachable: boolean;
  /** It held the toolbar's tab stop last. */
  readonly holds: boolean;
}

/**
 * Which control keeps a toolbar's single tab stop: the one that held it, if
 * Tab can still reach it, or else the first that Tab can reach. `-1` when
 * none can. A control that was removed is simply not in the list, so the
 * stop moves on and the toolbar never drops out of the Tab order.
 */
export const tabStop = (candidates: ReadonlyArray<StopCandidate>): number => {
  const held = candidates.findIndex((candidate) => candidate.holds && candidate.reachable);
  return held >= 0 ? held : candidates.findIndex((candidate) => candidate.reachable);
};

/** The toolbar's controls, reachable or not. */
const controlsOf = (group: Element): ReadonlyArray<HTMLElement> =>
  [...group.querySelectorAll<HTMLElement>("button, a[href], input")].filter(
    (item) => item.closest("[focusgroup]") === group,
  );

/** Marks the control that holds a toolbar's tab stop. */
const STOP = "data-tabstop";

/** Gives a toolbar exactly one reachable tab stop, keeping the one it had when it can. */
const settleToolbar = (group: Element): void => {
  const controls = controlsOf(group);
  const reachable = new Set(itemsOf(group).filter((item) => item.getClientRects().length > 0));
  const stop = tabStop(
    controls.map((item) => ({ reachable: reachable.has(item), holds: item.hasAttribute(STOP) })),
  );
  controls.forEach((item, index) => {
    item.tabIndex = index === stop ? 0 : -1;
    item.toggleAttribute(STOP, index === stop);
  });
};

/** The tokens of a group's `focusgroup` attribute. */
const tokensOf = (group: Element): ReadonlyArray<string> =>
  (group.getAttribute("focusgroup") ?? "").split(/\s+/);

/** The step a key takes in a group, or `null` when the group leaves the key alone. */
const stepFor = (group: Element, key: string): "first" | "last" | 1 | -1 | null => {
  if (key === "Home") return "first";
  if (key === "End") return "last";
  const tokens = tokensOf(group);
  if (tokens.includes("menu") || tokens.includes("block")) {
    return key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : null;
  }
  const rtl = getComputedStyle(group).direction === "rtl";
  if (key === "ArrowRight") return rtl ? -1 : 1;
  if (key === "ArrowLeft") return rtl ? 1 : -1;
  return null;
};

/** Focuses the first enabled item of the menu in `popover`, if it holds one. */
const enterMenu = (popover: Element): void => {
  const group = popover.querySelector('[focusgroup~="menu"]');
  if (group !== null) itemsOf(group)[0]?.focus();
};

/**
 * Installs the behaviour on `document`. Safe to call once per page; it
 * returns a function that removes it again.
 */
export const installFocusgroupFallback = (document: Document): (() => void) => {
  const native = "focusGroup" in HTMLElement.prototype;
  /** Whether the latest input was a key press, so a menu that opens now was opened from the keyboard. */
  let keyboard = false;

  const onKeyDown = (event: KeyboardEvent) => {
    keyboard = true;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    // ArrowDown on a closed menu's trigger opens it; on an open one, enters it.
    const menuId = target.getAttribute("popovertarget");
    if (event.key === "ArrowDown" && menuId !== null && target.hasAttribute("aria-haspopup")) {
      const popover = document.getElementById(menuId);
      if (popover === null) return;
      event.preventDefault();
      if (popover.matches(":popover-open")) enterMenu(popover);
      else target.click();
      return;
    }

    if (native) return;
    const group = target.closest("[focusgroup]");
    if (group === null) return;
    // In a text field, the arrows move the caret.
    if (target instanceof HTMLInputElement && event.key !== "ArrowDown" && event.key !== "ArrowUp")
      return;
    const step = stepFor(group, event.key);
    if (step === null) return;
    const items = itemsOf(group);
    const current = items.indexOf(target);
    if (current < 0 || items.length === 0) return;
    const next =
      step === "first"
        ? 0
        : step === "last"
          ? items.length - 1
          : (current + step + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  };

  const onPointerDown = () => {
    keyboard = false;
  };

  // `toggle` does not bubble, so this listens in the capture phase.
  const onToggle = (event: Event) => {
    const popover = event.target;
    if (!(popover instanceof HTMLElement) || !(event instanceof ToggleEvent)) return;
    if (event.newState !== "open") return;
    const group = popover.querySelector('[focusgroup~="menu"]');
    // Native `focusgroup` infers these roles; without it they are set here, never in the markup.
    if (!native && group !== null) {
      group.setAttribute("role", "menu");
      for (const item of itemsOf(group))
        if (!item.hasAttribute("role")) item.setAttribute("role", "menuitem");
    }
    if (keyboard) enterMenu(popover);
  };

  // One tab stop per toolbar: the item focused last keeps it.
  const onFocusIn = (event: FocusEvent) => {
    if (native) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const group = target.closest('[focusgroup~="toolbar"]');
    if (group === null || !itemsOf(group).includes(target)) return;
    for (const item of controlsOf(group)) item.toggleAttribute(STOP, item === target);
    settleToolbar(group);
  };

  // Controls come and go, and get disabled or hidden, as jobs change: after
  // each change every toolbar is settled again, so its stop stays reachable.
  let pending = false;
  const settleAll = () => {
    pending = false;
    for (const group of document.querySelectorAll('[focusgroup~="toolbar"]')) settleToolbar(group);
  };
  const observer = native
    ? null
    : new MutationObserver(() => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(settleAll);
      });
  observer?.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["disabled", "hidden", "class", "style"],
  });
  if (!native) settleAll();

  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("toggle", onToggle, true);
  document.addEventListener("focusin", onFocusIn, true);
  return () => {
    observer?.disconnect();
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("toggle", onToggle, true);
    document.removeEventListener("focusin", onFocusIn, true);
  };
};
