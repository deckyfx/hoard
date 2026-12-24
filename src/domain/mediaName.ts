/** The extensions of what yt-dlp saves, and of the video and sound files sites name. */
const MEDIA_EXTENSION =
  /\.(?:mp4|m4v|mkv|webm|mov|avi|flv|3gp|ts|m4a|mp3|opus|ogg|oga|aac|flac|wav|weba|mka)$/i;

/**
 * A media file's name without its extension: the one saved follows the formats
 * taken. Only a media extension is one, so `release.v1` keeps its `.v1`, and
 * the forms and the engine, which both do this, agree on a name.
 */
export const withoutMediaExtension = (name: string): string =>
  name.replace(MEDIA_EXTENSION, "") || name;
