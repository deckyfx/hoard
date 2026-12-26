# Hoard

Self-hosted download manager (tentative name).

Needs Bun 1.5.0 or newer: `bun check`, `bun lint` and `bun fmt` are built in.
Hoard has no TLS of its own. Beyond this machine, put it behind an HTTPS proxy.

```sh
bun install
cp .env.example .env   # optional: local paths; HOARD_SECRET may stay empty
src/scripts/fetch-tools.sh   # aria2, yt-dlp, ffmpeg and qjs into .tools/, checksum-verified
bun run dev      # http://127.0.0.1:3000; the setup key is in its log and in data/setup-key
bun check
bun lint
bun fmt
bun test
bun run build    # ./dist/hoard
```

## First start, admin and API keys

On the first start Hoard prints a setup key (also in `data/setup-key`, readable by
its owner only). Open `/setup` in a browser, paste the key, choose a username and a
password, and optionally make the first API key for the extension. With Docker that
is `docker compose up -d`, `docker compose logs hoard`, then `/setup`; see
`deploy/README.md`. The secret that encrypts stored cookies is made on first start
too, in `data/secret.key` (set `HOARD_SECRET` to bring your own, 32 characters or more). Keep it with the database: Hoard refuses to start, and says why, when it cannot decrypt the stored cookies with the secret it has, because the secret is missing, obsolete or a different one (see `deploy/README.md`). Wrong setup keys get no back-off by design: the key's 192 random bits are the protection.

The dashboard signs in with a username and password; the extension and scripts
use API keys, made on the dashboard. The command line stays for recovery and
scripts:

```sh
bun src/server/index.ts admin set owner   # asks for the password twice, without echo
```

The password is read from the terminal, or from stdin when that is not a
terminal; never pass it as an argument. Running `admin set` again resets the
password and signs that admin out everywhere, which is also the way back in
after a forgotten password. `admin list` and `admin remove <username>` manage
admins; the last one cannot be removed.

Keys can also be made without the dashboard, for scripts:
`key create <name>` prints the secret once, `key list` and `key delete <name>`
(`key revoke` is gone: a key is deleted, not kept as revoked).
Every key may use the jobs API; only a signed-in admin manages keys. Deleting a
key, signing out or resetting a password never touches a job: its downloads
carry on, keep the key's name as who added them, and only the key's open progress
streams close, at once when the dashboard deletes it, within 5 s from the command line.

### Quick reference

- `hoard help` lists the commands: `serve` (the default), `key`, `admin` and `healthcheck`.
- Health: `GET /api/health` answers `{"status":"ok","name":"hoard","version":"0.1.0"}` without
  a key. The version comes from `package.json`, the one place it is set; the extension build
  writes the same number into its manifest.
  `hoard healthcheck` asks `127.0.0.1` on `SERVER_PORT` (default 3000), prints nothing and exits 0
  when it answers, else exits 1 with one line saying why. It needs no secret and makes no files;
  the Docker image runs it as its `HEALTHCHECK`.
- Add a download with an API key; only `url` is required (`fileName`, `category`,
  `referer`, `userAgent` and `cookies` are optional):
  `curl -X POST http://127.0.0.1:3000/api/jobs -H "Authorization: Bearer hk_..." -H "Content-Type: application/json" -d '{"url":"https://example.org/file.iso"}'`
- A page of a streaming site (YouTube and others) goes to yt-dlp instead of aria2 with
  `"engine":"ytdlp"`, optionally with what to take: `"media":{"kind":"video","maxHeight":720}`
  (`maxHeight` is `null` for the best, or 1080, 720 or 480) or `{"kind":"audio","maxHeight":null}`
  for the sound only. Video takes H.264 and AAC first and is saved as MP4; where a site has no
  H.264 at that height (YouTube above 1080p) it is saved as MKV. Sound is saved as the site serves
  it, M4A first, with cover art and tags. The server turns these choices into yt-dlp's options;
  no option is ever taken from a client. A yt-dlp job goes `resolving` (looking the page up),
  `downloading`, `post-processing` (merging, tagging), `done`. If putting the file together
  fails after everything arrived, the job is paused with the reason and keeps what it fetched:
  Resume redoes only that step. In the dashboard, Add URL asks for the address, looks it up, and
  offers what the page has (see the lookup below).
  `curl -X POST http://127.0.0.1:3000/api/jobs -H "Authorization: Bearer hk_..." -H "Content-Type: application/json" -d '{"url":"https://www.youtube.com/watch?v=...","engine":"ytdlp","media":{"kind":"audio","maxHeight":null}}'`
- `"engine":"auto"` lets Hoard decide when the job starts: it looks the address up, and a page
  with a video goes to yt-dlp with the best video and its sound, anything else to aria2.
  `media` may also name subtitles to embed in a video:
  `"subtitles":[{"lang":"en","auto":false}]` (at most 20; `auto` for the site's automatic
  captions; where a language has both, yt-dlp takes the site's own track, so a lookup offers
  automatic ones only for other languages). With subtitles, a cap of 1080p or below keeps MP4,
  Best or a taller cap gives MKV.
- Look an address up without adding a job: `POST /api/jobs/resolve` with `url` (and the optional
  `referer`, `userAgent` and `cookies`) answers `engine`: `ytdlp` for a page, with its title,
  channel, length, thumbnail, heights with the estimated size and container of each (`qualities`,
  from yt-dlp's sizes of the formats a download would take; `null` when the site does not say),
  what Audio only would save, its subtitles and a file name; or `aria2` for a file, with `file`:
  its host, size, type and whether it resumes, from one request for its first byte through the
  same guard as a download. An address yt-dlp knows nothing about (or a yt-dlp that cannot
  start) is answered as a file, as an `auto` job treats it. A playlist is refused (422). At most
  2 of these lookups run at once; another gets 429. An `auto` job's own lookup is not one of
  them: the download slots bound those. Each is stopped after 45 s, the file's request after 10 s.
  An `auto` job whose lookup runs out of time still downloads the address, but only when its
  Content-Type shows a file; a web page, or an address that does not say, fails the job.
  The dashboard's Add URL and everything the extension sends ("Download with Hoard", "Send this
  page", "Send page to Hoard") show the same form from it.
- Categories: `GET /api/categories` lists them, with any key. `POST /api/jobs/<id>/category` with
  `{"category":"music"}` puts a download in another one. See "Categories" below.
- Remove a job, in any state: `DELETE /api/jobs/<id>`, with any key or as the admin. An
  unfinished job is stopped and its partial files are deleted. A finished job's file is kept
  unless you add `?deleteFile=true`. See "Removing jobs" below.
- Move a waiting download in the queue: `POST /api/jobs/<id>/move` with `{"before":"<other id>"}`,
  or `{"before":null}` for the end. See "The queue" below.
- What happened to a download: click its name, or **Details…** in its menu, for its facts and its
  log (its newest 200 entries, deleted with it), or `GET /api/jobs/<id>/log`.
- Download speed limit and how many downloads run at once: the dashboard's
  **Settings → Speed & queue**, or the admin's session through `GET`/`PATCH /api/settings`.
- Hosts on a private address need `ALLOWED_HOSTS`, and the Docker specifics are in
  `deploy/README.md`.

### Removing jobs

`DELETE /api/jobs/<id>[?deleteFile=true]` answers `{"removed":true,"file":...}`, where `file`
says what happened: `partial-deleted` (an unfinished job: stopped, partial files deleted),
`kept` (a finished job, file left alone), `deleted`, or `missing` (deleting was asked but the
file was already gone, which is not an error: the job is removed anyway). A job that finishes
while it is being stopped counts as finished. Hoard deletes a finished file only when its name
is one plain file name inside the download folder or its category's folder there, looked up in the real path, and
it is a regular file: a link (wherever it points), a folder, or a name with `..` or a path is
refused with 409 and the job is left as it was. No such job is 404.

There is no cancelled state any more: Remove takes a job off the list, and the `cancel` route
is gone. Jobs cancelled with an earlier release are deleted when the database migrates (their
partial files were deleted when they were cancelled).

In the dashboard, Remove is in each row's menu and in With selected; Clear list… removes every
job the view shows. Each asks first, with "Also delete the file(s) from the server" unticked,
and the report afterwards counts what happened to the files.

File handling works as in other download managers. Two downloads never share a file name: when
the name is taken in the folder it goes to, by another download or by any other file, the new
one is saved as `name (1).ext`, then `name (2).ext`, and so on. `deleteFile` deletes the file
under the job's stored name and does not check that it is unchanged; if you renamed or replaced
it by hand, that is the file deleted, and if it is gone, nothing is. A crash at an unlucky
moment, or a file Hoard cannot delete (the log says why), leaves a finished file to delete by
hand: the job is removed first, so it never points at a name a later download could take. A download that completes in the instant
it is removed may lose its file even without `deleteFile`. A download restarted by "apply"
that cannot start again at once (say its host does not resolve for a moment) fails rather
than waiting.

### Categories

Every download is in one category: Video, Music, Images, Documents, Compressed, Programs, Other,
or one you add under **Settings → Categories**. The file's extension decides, also for
a page saved with yt-dlp: with `mp4` in a category of yours, its MP4 videos go there. When no
category has the extension, a page is Video or Music by what is taken from it, and anything else
is Other. The
form that adds a download shows the suggestion, which for a name without an extension it knows
comes from the Content-Type its lookup found, and lets you pick another one; a category you pick is
kept, whatever the file turns out to be. `category` in the API is a category's id; without it the
name decides.

A category has a name, a picture, its file extensions and a folder. An extension belongs to one
category only. The seven built-in ones can be changed but not deleted, and Other has no
extensions. Deleting one of yours moves its downloads to Other in the list; their files stay where
they are.

**Sort downloads into folders**, on that same page and on by default, puts a finished file in its
category's folder inside the download folder, such as `Music/song.mp3`. An empty folder means the
download folder itself. The folder is made when it is first needed, and is chosen as the download
finishes. Turning the switch or changing a category's folder moves nothing that is already there.

**Category…** in a download's menu changes it later. With sorting on, a finished file moves along
(and gets a counter when its name is taken there); if the file is gone, only the category changes.
A file that cannot be moved keeps its category, with 409 and the reason.

Only the signed-in admin changes categories: `POST /api/categories`, `PUT /api/categories/<id>`
and `DELETE /api/categories/<id>`.

Categories replace the tags of earlier versions. When the database migrates, each download gets a
category from its file name and its tags are dropped; files stay where they are.

### The queue

Three downloads run at once unless you choose another number, 1 to 9, under
**Settings → Speed & queue** (`simultaneousDownloads`). The others wait and start in order. A
higher number starts waiting ones at once; a lower one stops nothing, and no other starts until
fewer run than it allows.

A new download, and one that is resumed, goes to the end of the queue. The dashboard's
**Unfinished** view lists the queue in order: what runs, what waits (numbered), then what is
paused or failed. Drag a waiting download, or use Move to top, Move up and Move down in its menu.
Only waiting downloads move (409 for the others). The order is one for everybody and survives a
restart; downloads that were running then wait at the place they had.

### Speed limit

The limit applies to each download on its own, in bytes per second, from 1 KiB/s to 10 GiB/s,
or off. It is not a total across downloads: aria2 runs one process per download and takes the
limit on its command line, so a per-download limit is exact, while a total would need aria2's
RPC to rebalance running downloads. A change reaches a download when it starts or resumes;
`POST /api/settings/apply` restarts the running ones at once, and they continue from their
partial files. Its answer, `{"restarted":n}`, is the number of running downloads that were
stopped and rescheduled; it comes back before aria2 has relaunched them. Each one takes the
limit stored at the moment it starts again; if the settings cannot be read then, the last value
read is used and a warning is logged. A download whose server cannot resume (no range
requests) starts over from the first byte, as it would after a pause. All three routes are for the signed-in admin only (an API key gets 401), and a
change carries the dashboard's `Origin`:

```sh
curl -b "hoard_session=..." -H "Origin: http://127.0.0.1:3000" -H "Content-Type: application/json" \
  -X PATCH http://127.0.0.1:3000/api/settings -d '{"downloadSpeedLimit":262144}'
```

A low limit makes the restart check easy: start a large download, stop and start Hoard, and
watch it continue from where it was. In the dashboard the limit is set under
**Settings → Speed & queue** (`/settings/speed`), or from the Limit control on the floating
total-speed card; the status bar shows it while one is set.

Behind a proxy, forward the browser's own host with its port (nginx
`$http_host`, not `$host`); see `deploy/README.md`.

### Upgrading to key deletion

Keys revoked with an earlier release are deleted when the database migrates, and `revoked_at`
goes; jobs they added keep the key's name and id. A deleted key's id is never given to a new
key, so a job still tells apart a later key with the same name.

### Upgrading from a version with key scopes

Scopes are gone: every key may now use the whole jobs API, and only the admin
manages keys. Back up the configured database (`DATABASE_PATH`, `data/hoard.db`
by default) and the folder it lives in first, with the server stopped: that
folder is not `data/` when `DATABASE_PATH` points elsewhere. Keys that were
read-only can now add and control jobs. Before starting the new version, run
`hoard key list` with the old release, which still shows scopes, and revoke any
restricted key you do not want to gain full job access: the new release cannot
tell them apart afterwards. Keys that had `admin` lose key management: run `admin set <username>` and use
the dashboard instead. All other keys keep working, and the database migrates
itself on the first start.

## Streams on a page

In the extension's settings, **Find streams** lists the HLS (`.m3u8`) and DASH (`.mpd`) videos a page
plays. It is off until you turn it on, and Chrome then asks to let Hoard access all sites. The
extension reads the addresses and headers of what a page loads, never its contents, keeps the list
in memory and sends nothing to the server until you download one.

- The number on the toolbar icon is how many were found. Play the video first: a page usually asks
  for its stream only then. The popup lists each player's main address; the single qualities it loads
  afterwards are under **Other addresses**.
- Downloading one opens the usual window, named after the page. Subtitles inside the stream can be
  embedded; subtitle files the page loaded separately are saved beside the video, such as
  `Film.en.vtt`, where players find them.
- The list starts afresh when the page's address changes, also on sites that show the next video
  without loading a new page. **Clear** empties it by hand; reload the page to find its video again.
- **Catch downloads automatically** in the popup pauses it and forgets what was found.
- Protected streams (DRM) can't be downloaded.

## Capturing Chrome's downloads

In the extension's settings, **Capture downloads** opens the files you download in Chrome in Hoard's
window instead. It is off until you turn it on; Chrome then asks to let Hoard access all sites and
manage downloads. The window can hand a file back: **Let Chrome download it**.

- **What to capture** lists file types, MIME types, a minimum size and sites that are left alone. The
  same rules are in the dashboard, under **Settings → Browser capture**; **Sync from Hoard** copies
  them to a browser, so several browsers can share them. A browser keeps its own copy, and changing
  it there does not change the server's.
- Hold the **Bypass key** (Alt at first) while clicking to let Chrome download the file, or turn on
  **Capture only with the key** for the other way round.
- Hoard asks for the file again by its address. Files a page builds itself, and answers to a form,
  stay with Chrome. A file behind a login needs **Send cookies**.
- **Catch downloads automatically** in the popup pauses it.

## The button on videos

**Download button on videos**, in the extension's settings, puts a Download button on the videos of
every page. It is off until you turn it on, and needs access to all sites.

- On the sites under **Sites looked up for their videos** it sends the page, so the window offers every
  quality and subtitle. Elsewhere it takes the video's own file, or the stream the page plays when
  **Find streams** is on, or else looks the page up.
- **Always show the button** is on at first; without it the button appears when the pointer is over
  the video. **Small button** leaves only the icon. The × hides it until the page is loaded again.
- It is not shown on small videos, in full screen, or on the sites that are never captured.

## Plugins

Some sites hide the video behind a player of their own, which yt-dlp does not know. A plugin is a
small program that finds the video there. **Settings → Plugin market** lists the ones picked by
Hoard's makers ([`market/plugins.json`](market/plugins.json)) with an Install button; **Settings →
Plugins** lists what is installed, installs from any GitHub repository, updates, goes back to the
version before, turns a plugin off and removes it. Nothing updates by itself.

> A plugin runs on your server with Hoard's own rights, and gets the cookies sent for its sites.
> It is not sandboxed. Install only what you trust.

On a page that shows such a player, use **Send page to Hoard** as on any other: the extension looks
for the player among the page's frames and sends its address, with the page as the referer. With
access to all sites it also finds a player inside another site's frame. The player's own address
can be pasted into Add URL as well.

A plugin is a GitHub release with two files. `package.json` says what it is for:

```json
{
  "version": "1.0.0",
  "main": "plugin.js",
  "description": "Finds the video of the example player",
  "hoard": {
    "api": 1,
    "id": "example-player",
    "name": "Example player",
    "match": ["player.example", "*.player.example"]
  }
}
```

The release's tag is `v` and that version. `plugin.js` is one bundled file that Hoard runs with Bun,
once per question. It reads one line of JSON-RPC on its standard input and prints one line back:

| Method    | `params`                                                         | `result`                                                                                                                                                                                         |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `info`    | none                                                             | the `hoard` section and the `version`, the same as in `package.json`                                                                                                                             |
| `resolve` | `url`, `referer`, `userAgent`, `cookies` (each `name` + `value`) | `url`, `kind` (`file`, `hls` or `dash`), and optional `headers`, `title` + `id` (what tells this media from others, the same each time; a stopped download goes on only with the media it began) |

A failure is an `error` with a `message`, which is shown on the download. It has 30 seconds to
answer, and is asked again before each attempt, as such addresses expire. Its requests go through
Hoard's proxy, which refuses addresses in your own network; a plugin that goes around the proxy is
not stopped, as it is not sandboxed. Its folder is `PLUGINS_DIR` (`plugins` on the data volume unless set); a
folder with the two files copied in there by hand is used from the next start.

## The download window

Two switches under **Download window** in the extension's settings, both off until you turn them on:

- **Close when finished** closes the window a moment after its download is done. One that failed
  stays open, and so does one whose subtitle files could not be added.
- **Notify when finished** shows a notification when a download is done or failed. Chrome then asks to
  let Hoard show notifications. It works while the download's window is open; clicking the
  notification opens the dashboard.

## End-to-end test

`bun run e2e` drives the real thing: a headless Chromium loads the built
extension, which sends a download from a login-protected fixture site to the
compiled `dist/hoard`, which runs aria2. It checks cookie and referer
hand-over, pause, resume, a restart mid-download, a byte-for-byte match,
removing a download from the extension's window, a refused 30 MB body without a key, key deletion closing a live
stream while that key's download still completes intact, removing jobs with and
without their files, a speed limit set through the settings API that reaches
aria2 and slows the download (and turning it off and applying it), a download taken over
from Chrome, a stream found on a page and saved with its subtitles, the button on a video, a finished
download that notifies and closes its window, and that no
cookie or key leaks into the server log.

```sh
bun run e2e --build   # builds dist/hoard and dist/extension first
bun run e2e           # uses the builds already in dist/; stops early if one is missing
```

It needs an aria2c (`ARIA2C_PATH`, else `.tools/aria2/aria2c`, else the PATH)
and a Chromium that can load an unpacked extension: `HOARD_E2E_CHROME`, else
the newest one in Playwright's cache. Branded Chrome 137 and newer ignores
`--load-extension`. To get one: `bunx playwright-core install chromium`.
Everything runs in a fresh temporary folder, on free loopback ports, and is
removed at the end (`HOARD_E2E_KEEP=1` keeps the folder). It is not part of
`bun test`. The code is in `src/scripts/e2e/`.

## License

Hoard is free to use, change and share under the [MIT License](LICENSE.txt). The programs it
runs (aria2, yt-dlp, ffmpeg, QuickJS-NG and Deno) keep their own licenses.
