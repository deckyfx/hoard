import { LIMITS, type Job } from "../../domain/Job.ts";
import { RESOLVE_TAGS } from "../../domain/Resolve.ts";

/** The host of an address without `www.`, or `null` when it is not one. */
const siteOf = (url: string): string | null =>
  URL.parse(url)
    ?.hostname.toLowerCase()
    .replace(/^www\./, "") || null;

/**
 * A site's name as a tag: `youtube` for `music.youtube.com`, `bbc` for
 * `www.bbc.co.uk`. `null` for an IP address or a name without a dot.
 */
export const siteTag = (url: string): string | null => {
  const host = siteOf(url);
  if (host === null || host.startsWith("[") || /^[\d.]+$/.test(host)) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  const second = labels.at(-2) ?? "";
  // `co.uk` and its like are not the site's name.
  const generic = labels.length > 2 && /^(?:co|com|net|org|gov|edu|ac|or|ne|go)$/.test(second);
  return (generic ? labels.at(-3) : second) || null;
};

/**
 * Tags by how many of the jobs have them, most first; as listed among equals.
 * Spellings that differ by case are one tag, shown as first seen.
 */
const byUse = (jobs: ReadonlyArray<Pick<Job, "tags">>): ReadonlyArray<string> => {
  const uses = new Map<string, { readonly tag: string; jobs: number }>();
  for (const { tags } of jobs) {
    for (const [key, tag] of new Map(tags.map((tag) => [tag.toLowerCase(), tag]))) {
      const use = uses.get(key);
      if (use === undefined) uses.set(key, { tag, jobs: 1 });
      else use.jobs += 1;
    }
  }
  return [...uses.values()].sort((a, b) => b.jobs - a.jobs).map(({ tag }) => tag);
};

/**
 * Tags to offer for an address: those its site's jobs have, then the page's
 * own (its category) and its site's name, then the ones used most. Each once
 * whatever its case, at most {@link RESOLVE_TAGS}.
 *
 * @param pageTags - What the lookup found on the page.
 */
export const suggestTags = (
  url: string,
  pageTags: ReadonlyArray<string>,
  jobs: ReadonlyArray<Pick<Job, "url" | "tags">>,
): ReadonlyArray<string> => {
  const site = siteOf(url);
  const name = siteTag(url);
  const offered = new Map<string, string>();
  for (const tag of [
    ...byUse(jobs.filter((job) => siteOf(job.url) === site)),
    ...pageTags,
    ...(name === null ? [] : [name]),
    ...byUse(jobs),
  ]) {
    // A comma parts tags in the forms, so one that holds it could not be typed back.
    if (tag.includes(",") || tag.trim() === "" || tag.length > LIMITS.tagLength) continue;
    const key = tag.toLowerCase();
    if (!offered.has(key)) offered.set(key, tag);
    if (offered.size === RESOLVE_TAGS) break;
  }
  return [...offered.values()];
};
