/** Pure helpers for addresses, referrers and names. No browser APIs here. */

/** Longest header-like value the server accepts. */
export const MAX_LINE = 8192;

/** Path extensions that name a page or script, not the file it sends. */
const PAGE_EXTENSIONS = new Set(["asp", "aspx", "cgi", "htm", "html", "jsp", "php"]);

/** Parses a URL, or `null` when the text is not one. */
const parse = (text: string): URL | null => URL.parse(text);

/** Whether the server can be asked to download this address. */
export const isDownloadable = (url: string): boolean => {
  const protocol = parse(url)?.protocol;
  return protocol === "http:" || protocol === "https:";
};

/** Whether a host name means this machine. */
export const isLoopback = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "[::1]" ||
  /^127(\.\d{1,3}){3}$/.test(hostname);

/**
 * Whether traffic to this address would cross a network unencrypted: plain
 * `http` to anything but this machine.
 */
export const isInsecureRemote = (url: string): boolean => {
  const parsed = parse(url);
  return parsed !== null && parsed.protocol === "http:" && !isLoopback(parsed.hostname);
};

/** Trims the server address and drops trailing slashes. */
export const normalizeServer = (address: string): string => address.trim().replace(/\/+$/, "");

/**
 * The address of the dashboard's API keys page on a server: the server's own
 * path (a reverse proxy may serve Hoard under one) and then `/keys`. A query
 * or fragment in the server address belongs to some other page, so it is left
 * out.
 *
 * @returns The address, or `null` for anything but `http` and `https`.
 */
export const keysPageUrl = (server: string): string | null => {
  const address = parse(server.trim());
  if (address === null || !isDownloadable(address.href)) return null;
  address.pathname = `${address.pathname.replace(/\/+$/, "")}/keys`;
  address.search = "";
  address.hash = "";
  return address.href;
};

/**
 * The dashboard's address on a server: the server's own address and path, as
 * {@link keysPageUrl} reads it, without a query or fragment.
 *
 * @returns The address, or `null` for anything but `http` and `https`.
 */
export const dashboardUrl = (server: string): string | null => {
  const address = parse(server.trim());
  if (address === null || !isDownloadable(address.href)) return null;
  address.pathname = `${address.pathname.replace(/\/+$/, "")}/`;
  address.search = "";
  address.hash = "";
  return address.href;
};

/**
 * The host permission pattern that covers an address. Match patterns take no
 * port, so none is kept.
 *
 * @returns The pattern, or `null` for anything but `http` and `https`.
 */
export const originPattern = (url: string): string | null => {
  const parsed = parse(url);
  if (parsed === null || !isDownloadable(url)) return null;
  return `${parsed.protocol}//${parsed.hostname}/*`;
};

/** Host permission for every web site, needed to read their cookies. */
export const ALL_SITES: ReadonlyArray<string> = ["http://*/*", "https://*/*"];

/**
 * The `Referer` to send: the origin of the document the link is in, which is
 * all the server keeps. A path or query could hold a session token, so it
 * never leaves the browser. Nothing is sent from https to plain http.
 *
 * @param page - Address of the document the link is in.
 * @param target - Address being downloaded.
 * @returns The header value, or `undefined` when none may be sent.
 */
export const referrerFor = (page: string, target: string): string | undefined => {
  const from = parse(page);
  const to = parse(target);
  if (from === null || to === null || !isDownloadable(page)) return undefined;
  const downgrade =
    from.protocol === "https:" && to.protocol !== "https:" && !isLoopback(to.hostname);
  return downgrade ? undefined : `${from.origin}/`;
};

/** Removes control characters, which the server refuses in any field. */
export const cleanText = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\x00-\x1f]/g, "");

/**
 * A file name taken from the address, when it looks like one. Otherwise empty,
 * so the server can use the name the download itself declares.
 */
export const suggestFileName = (url: string): string => {
  if (!isDownloadable(url)) return "";
  const segment = new URL(url).pathname.split("/").pop() ?? "";
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // A stray `%` is part of the name, not an escape.
  }
  const name = cleanText(decoded).replace(/[/\\]/g, "_").trim();
  const extension = /[^.]\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase();
  return extension === undefined || PAGE_EXTENSIONS.has(extension) ? "" : name;
};

/**
 * Chooses what a right click meant when it hit both a link and a media
 * element: the link when it points at a file, otherwise the media itself.
 */
export const pickTarget = (
  linkUrl: string | undefined,
  srcUrl: string | undefined,
): string | undefined => {
  if (linkUrl === undefined) return srcUrl;
  if (srcUrl === undefined || !isDownloadable(srcUrl)) return linkUrl;
  return suggestFileName(linkUrl) === "" ? srcUrl : linkUrl;
};

/** Splits comma separated tags, without blanks or repeats. At most 32. */
export const parseTags = (text: string): ReadonlyArray<string> =>
  [
    ...new Set(
      cleanText(text)
        .split(",")
        .map((tag) => tag.trim()),
    ),
  ]
    .filter((tag) => tag !== "")
    .slice(0, 32);
