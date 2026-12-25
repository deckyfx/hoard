/**
 * Keeps the scripts that run in pages registered while a feature needs them,
 * and only then. Chrome drops registrations when the extension updates, so
 * they are checked at every start of the worker.
 */
import { FEATURES_KEY } from "../shared/keys.ts";
import { type Features, NO_FEATURES } from "../shared/featureModel.ts";
import { ALL_SITES } from "../shared/url.ts";

/** Each script, by its file in the build, and when it is needed. */
const SCRIPTS: ReadonlyArray<{
  readonly id: string;
  readonly file: string;
  readonly needed: (features: Features) => boolean;
}> = [
  {
    id: "clicks",
    file: "content/clicks.js",
    needed: ({ downloads, bypassKey }) => downloads && bypassKey !== "none",
  },
  { id: "button", file: "content/button.js", needed: ({ button }) => button },
];

/**
 * Puts scripts into the pages already open; Chrome only adds them to those
 * opened later. Not waited for: a tab that hangs never answers.
 */
const inject = async (files: Array<string>): Promise<void> => {
  for (const { id } of await chrome.tabs.query({ url: [...ALL_SITES], discarded: false })) {
    if (id === undefined) continue;
    chrome.scripting
      .executeScript({
        target: { tabId: id, allFrames: true },
        files,
        // Else it waits for the page to load, which some never finish.
        injectImmediately: true,
      })
      // Pages Chrome keeps extensions out of, such as its Web Store.
      .catch(() => undefined);
  }
};

const follow = async (): Promise<void> => {
  const items = await chrome.storage.local.get<Record<string, Partial<Features>>>(FEATURES_KEY);
  const features = { ...NO_FEATURES, ...items[FEATURES_KEY] };
  const registered = (await chrome.scripting.getRegisteredContentScripts()).map(({ id }) => id);
  const added: Array<string> = [];
  for (const { id, file, needed } of SCRIPTS) {
    if (!needed(features)) {
      if (registered.includes(id)) await chrome.scripting.unregisterContentScripts({ ids: [id] });
    } else if (!registered.includes(id)) {
      await chrome.scripting.registerContentScripts([
        { id, js: [file], matches: [...ALL_SITES], allFrames: true, runAt: "document_start" },
      ]);
      added.push(file);
    }
  }
  if (added.length > 0) await inject(added);
};

/** One change at a time, so two cannot register the same script. */
let changes: Promise<void> = Promise.resolve();

const enqueue = (): void => {
  changes = changes.then(follow).catch(() => undefined);
};

/** Keeps the pages' scripts in step with the features. Call it as the worker starts. */
export const keepContentScripts = (): void => {
  enqueue();
  chrome.storage.local.onChanged.addListener((changed) => {
    if (FEATURES_KEY in changed) enqueue();
  });
};
