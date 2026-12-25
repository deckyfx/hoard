/**
 * Runs in every page while "Capture downloads" is on: tells the service worker
 * which keys were held at each click, so a held key can leave a download to the
 * browser. A click without one counts too: it undoes one with a key, in whatever page.
 */
const page = globalThis as typeof globalThis & { hoardClicks?: () => boolean };

const onClick = (event: MouseEvent): void => {
  // A page's own scripts do not decide.
  if (!event.isTrusted) return;
  const keys = (["alt", "ctrl", "shift", "meta"] as const).filter((key) => event[`${key}Key`]);
  try {
    // Rejects, or throws, once the extension was updated under the page.
    chrome.runtime.sendMessage({ clicked: keys }).catch(() => undefined);
  } catch {
    removeEventListener("click", onClick, true);
  }
};

// Pages already open get the script a second time when the switch is turned on again.
if (page.hoardClicks?.() !== true) {
  page.hoardClicks = () =>
    (chrome.runtime as { readonly id?: string } | undefined)?.id !== undefined;
  addEventListener("click", onClick, true);
}
