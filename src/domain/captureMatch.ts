/**
 * Applying the capture rules to a download. It pulls in no Schema, so the
 * extension's service worker stays small.
 */
import type { CaptureRules } from "./Capture.ts";

/** What a new server, and an extension that never synced, start with. */
export const DEFAULT_CAPTURE_RULES: CaptureRules = {
  fileTypes: (
    "0?? 3gp 7z aac ace aif aiff apk appimage arj asf avi bin bz2 cab deb dmg exe flac flv gz gzip " +
    "img iso lzh m4a m4v mkv mov mp3 mp4 mpa mpe mpeg mpg msi msix msu ogg ogv opus pdf pkg ppt pptx " +
    "qt r00 r01 ra rar rm rmvb rpm sea sit sitx tar tgz tif tiff wav webm wma wmv xz z zip zst"
  ).split(" "),
  mimeTypes: [
    "application/octet-stream",
    "application/zip",
    "application/x-msdownload",
    "application/x-rar-compressed",
    "application/x-7z-compressed",
    "application/vnd.rar",
    "application/x-iso9660-image",
  ],
  minimumKB: 0,
  neverSites: ["*.update.microsoft.com", "*.windowsupdate.com", "accounts.google.com"],
  pageSites: (
    "youtube.com youtu.be youtube-nocookie.com vimeo.com twitch.tv x.com twitter.com instagram.com " +
    "tiktok.com douyin.com facebook.com fb.watch reddit.com dailymotion.com soundcloud.com " +
    "bilibili.com rumble.com streamable.com bandcamp.com ted.com nicovideo.jp odysee.com vk.com " +
    "vk.ru vkvideo.ru ok.ru linkedin.com kick.com"
  ).split(" "),
};

/**
 * Whether an address is on one of the sites: `example.com` is that site and
 * everything under it, `*.example.com` only what is under it.
 */
export const onSite = (sites: ReadonlyArray<string>, url: string): boolean => {
  const host = URL.parse(url)?.hostname.toLowerCase().replace(/\.$/, "") ?? "";
  return (
    host !== "" &&
    sites.some((site) =>
      site.startsWith("*.")
        ? host.endsWith(site.slice(1))
        : host === site || host.endsWith(`.${site}`),
    )
  );
};

/** Whether an extension is one of the types, where `?` stands for any one character. */
const isType = (types: ReadonlyArray<string>, extension: string): boolean =>
  types.some(
    (type) =>
      type.length === extension.length &&
      [...type].every((letter, at) => letter === "?" || letter === extension[at]),
  );

/** A download as the browser announces it. */
export interface BrowserDownload {
  /** Its address, after redirects. */
  readonly url: string;
  /** The page it was started from; empty when not known. */
  readonly pageUrl: string;
  /** The name the browser would save it under. */
  readonly fileName: string;
  readonly mimeType: string;
  /** `null` when the server did not say. */
  readonly sizeBytes: number | null;
}

/** Whether the rules take this download over from the browser. */
export const isCaught = (rules: CaptureRules, download: BrowserDownload): boolean => {
  const { url, pageUrl, fileName, mimeType, sizeBytes } = download;
  if (onSite(rules.neverSites, url) || onSite(rules.neverSites, pageUrl)) return false;
  if (sizeBytes !== null && sizeBytes < rules.minimumKB * 1024) return false;
  const extension = /[^./\\]\.([^./\\]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? "";
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return isType(rules.fileTypes, extension) || rules.mimeTypes.includes(type);
};
