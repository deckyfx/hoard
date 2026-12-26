import type { PartitionKey, PendingDownload } from "../shared/Settings.ts";
import { pickTarget } from "../shared/url.ts";

/** The fields of a context menu click this module reads. */
export interface MenuClick {
  readonly linkUrl?: string | undefined;
  readonly srcUrl?: string | undefined;
  readonly pageUrl?: string | undefined;
  readonly frameUrl?: string | undefined;
}

/**
 * What to remember about a right click until the user confirms it.
 *
 * @returns `null` when there was nothing to download.
 */
export const handoffFrom = (
  click: MenuClick,
  storeId: string | null,
  partitionKey: PartitionKey | null,
): PendingDownload | null => {
  const url = pickTarget(click.linkUrl, click.srcUrl);
  if (url === undefined) return null;
  return {
    url,
    pageUrl: click.pageUrl ?? "",
    frameUrl: click.frameUrl ?? null,
    storeId,
    partitionKey,
  };
};

/**
 * What to remember about "Send page to Hoard": the frame that was clicked, or
 * the page when it was the page itself.
 *
 * @param page - The page's title and the frames in it, for a player there.
 * @returns `null` when Chrome named neither.
 */
export const pageHandoffFrom = (
  click: MenuClick,
  storeId: string | null,
  partitionKey: PartitionKey | null,
  page: Pick<PendingDownload, "title" | "frames"> = {},
): PendingDownload | null => {
  const url = click.frameUrl ?? click.pageUrl;
  if (url === undefined) return null;
  return {
    kind: "page",
    url,
    pageUrl: click.pageUrl ?? url,
    frameUrl: click.frameUrl ?? null,
    storeId,
    partitionKey,
    ...page,
  };
};
