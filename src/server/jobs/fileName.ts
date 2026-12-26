/** Longest name kept, in UTF-8 bytes. Leaves room for ` (9999)` and `.aria2`. */
const MAX_BYTES = 200;

/** Path separators, control characters and marks that reorder displayed text. */
const FORBIDDEN = /[/\\\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/**
 * Characters Windows does not allow in a name, as their full-width twins, the
 * way yt-dlp writes them. A share shows a file named with one of the first
 * under a made-up short name, such as `IJCKNC~E.MP4`.
 */
const LOOKALIKES: Readonly<Record<string, string>> = {
  "|": "｜",
  "?": "？",
  ":": "：",
  "*": "＊",
  '"': "＂",
  "<": "＜",
  ">": "＞",
};

/** Names Windows keeps for devices, whatever their extension. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\s*(?:\.|$))/i;

const encoder = new TextEncoder();

/** Splits `name.ext`; an extension is at most 16 characters. */
const splitExtension = (name: string): readonly [stem: string, extension: string] => {
  const extension = /(?<=.)\.[^.]{1,16}$/.exec(name)?.[0] ?? "";
  return [name.slice(0, name.length - extension.length), extension];
};

/** Cuts the stem, on a character boundary, until the name fits. */
const truncate = (name: string): string => {
  if (encoder.encode(name).length <= MAX_BYTES) return name;
  const [stem, extension] = splitExtension(name);
  let room = MAX_BYTES - encoder.encode(extension).length;
  let kept = "";
  for (const character of stem) {
    room -= encoder.encode(character).length;
    if (room < 0) break;
    kept += character;
  }
  return kept + extension;
};

/**
 * Turns any string into a plain, visible file name that stays in its folder,
 * or `null` when nothing is left of it. Windows can show and open it too, as
 * the download folder may be shared.
 */
export const sanitizeFileName = (raw: string): string | null => {
  const clean = raw
    .toWellFormed()
    .replace(FORBIDDEN, "_")
    .replace(/[|?:*"<>]/g, (character) => LOOKALIKES[character] ?? "_")
    // No leading dot: no `..`, no hidden files, nothing named like our own folder.
    .replace(/^[.\s]+/, "");
  const fit = (text: string) => truncate(text).replace(/[.\s]+$/, "");
  let name = fit(clean);
  // Of the name as it ends up: cutting it can leave a device's name.
  if (DEVICE.test(name)) name = fit(`_${name}`);
  return name === "" ? null : name;
};

/** `name (n).ext`, for a name that is already taken. */
export const numberedFileName = (name: string, n: number): string => {
  const [stem, extension] = splitExtension(name);
  return `${stem} (${n})${extension}`;
};
