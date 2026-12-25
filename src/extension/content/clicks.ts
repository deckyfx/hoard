/**
 * Runs in every page while "Capture downloads" is on: tells the service worker
 * which key was held at a click, so a held key can leave a download to the
 * browser. A click without one is told only after a click with one, which it undoes.
 */
const page = globalThis as typeof globalThis & { hoardClicks?: () => boolean };

let told = false;

const onClick = (event: MouseEvent): void => {
  const keys = (["alt", "ctrl", "shift", "meta"] as const).filter((key) => event[`${key}Key`]);
  if (keys.length === 0 && !told) return;
  told = keys.length > 0;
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
