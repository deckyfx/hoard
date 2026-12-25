/** Clicks on the "finished" notifications, which the download window shows: they open the dashboard. */
import { SETTINGS_KEY } from "../shared/keys.ts";
import { dashboardUrl } from "../shared/url.ts";
import type { Stored } from "./stored.ts";

const onClick = async (id: string): Promise<void> => {
  chrome.notifications.clear(id);
  const items = await chrome.storage.local.get<Stored>(SETTINGS_KEY);
  const url = dashboardUrl(items[SETTINGS_KEY]?.server ?? "");
  if (url !== null) await chrome.tabs.create({ url });
};

const listen = (): void => {
  // There only once the user allowed it.
  const api = (chrome as { readonly notifications?: typeof chrome.notifications }).notifications;
  if (api !== undefined && !api.onClicked.hasListener(onClick)) api.onClicked.addListener(onClick);
};

/** Answers clicks on notifications. Call it as the worker starts. */
export const answerNotifications = (): void => {
  listen();
  chrome.permissions.onAdded.addListener(listen);
};
