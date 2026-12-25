# Deploying Hoard

Hoard ships as a Docker image only: one compiled executable plus the programs it runs (see
[Tools](#tools)).

## Start

```sh
docker build -t hoard:latest .          # from the repository root
cd deploy
docker compose up -d
docker compose logs hoard               # prints the setup key
```

Open `http://<host>:3000/setup`, paste the setup key, choose a username and a
password, and optionally make the first API key for the browser extension. That
is all: no `.env`, no folders to create, no `chown`, no `docker exec`. The data
and the downloads live in Docker volumes (`hoard-data`, `hoard-downloads`) that
the image makes writable for the container's user.

The key is made at every start while no admin exists, and removed once one does.
The log may have rotated by the time you need it: the same key is in
`/data/setup-key` (`docker compose exec hoard cat /data/setup-key`), readable by
its owner only. A key from an earlier start never works. Until setup is
finished, anyone who can reach the server and has the key can make the admin, so
do it before you expose the port. The key has 192 random bits and that strength is
its protection: a wrong key is refused at once, and there is deliberately no
back-off on it, so nobody without the key can ever delay the person who has it.

An optional `.env` beside `compose.yaml` changes the port (`HOARD_PORT`) and the
hosts that may be private (`ALLOWED_HOSTS`); copy `.env.example` and uncomment
what you need. Hoard starts without it. How many downloads run at once is set in
the dashboard, under **Settings → Speed & queue**.

`build: ..` in `compose.yaml` builds from the repository root, so it works only inside the
repository. On another machine, copy the whole repository there, or load a prebuilt image on
it (`docker save` and `docker load`), name it with `HOARD_IMAGE` and copy `compose.yaml`
alone: an image that is already there is used and nothing is built. Then run the same commands.

### The secret

The secret that encrypts the cookies of unfinished downloads needs no setup
either: on its first start Hoard makes `secret.key` (32 random bytes as hex,
readable by its owner only) in the data folder and keeps using it. Back it up
with the database; without it those cookies cannot be read. To bring your own,
set `HOARD_SECRET` to at least 32 characters; it then wins and no file is made.

#### Forgot HOARD_SECRET / lost secret.key

Hoard never starts on a secret that cannot read the cookies already stored. Before
it starts any download, it tries to decrypt the stored cookies of unfinished
downloads with the secret it resolved: `HOARD_SECRET` when set, else `secret.key`
(made on first start only when no cookies are stored). If any cannot be read, for
example because `secret.key` is obsolete, because `HOARD_SECRET` differs from the
value they were stored with, or because both are gone, Hoard refuses to start and
says how many downloads are affected and whether the secret came from
`HOARD_SECRET` or `secret.key`. It prints no secret and changes nothing: starting
would fail those downloads and clear their cookies for good. Either set
`HOARD_SECRET` to the value they were stored with (or unset one that differs), or
restore the matching `secret.key` beside the database (`/data/secret.key`) from a
backup, then start again. A store with no stored cookies (new, or every download
finished), or whose cookies all decrypt, starts as usual.

The message lists the ids of the downloads it cannot read (at most 20, then "and N
more"; it never prints a secret or a cookie). Use it to tell the two cases apart:

- **Many or all of your downloads with cookies are listed.** That is almost surely the
  wrong secret: set `HOARD_SECRET` or restore `secret.key` as above, and they read again.
- **Only a few are listed, while the others read fine.** Those records are damaged.
- **Damaged records, or a secret that is gone for good.** A damaged record cannot be
  repaired, and a secret that is lost cannot be recovered. Clear the cookies of just
  the listed jobs, or of all jobs. A job whose cookies are cleared resumes without
  them: it works if its site needs none, and fails if the site does.

**Warning: clearing cookies can cost the partial downloads.** A download that needs
its cookies fails when it restarts without them, and Hoard then deletes its partial
files and marks the job failed. If that partial progress matters, copy
`/downloads/.hoard/partial` aside before you restart (it sits in the volume or host
folder mounted at `/downloads`). With the default named volume, this copies it to
`hoard-partial` in the current folder, for a volume or a host folder alike:

```
docker compose stop
docker compose run --rm --no-deps --user root -v "$PWD":/backup --entrypoint sh hoard -c \
  "cp -a /downloads/.hoard/partial /backup/hoard-partial && chown -R $(id -u):$(id -g) /backup/hoard-partial"
```

With a host folder (`HOARD_DOWNLOADS=/srv/hoard/downloads`, as below), you can also
copy it straight from the host, with Hoard stopped:

```
sudo cp -a /srv/hoard/downloads/.hoard/partial ~/hoard-partial
```

Then clear the cookies. Run the update inside the service, so it reaches the
database wherever you keep it (a volume or a host folder, mounted at `/data`). To
clear only the jobs the message lists (put its ids between the quotes; a job id is
letters, digits and dashes, so it is safe to paste):

```
docker compose stop
docker compose run --rm --no-deps --user root --entrypoint sh hoard -c \
  "apt-get update -qq && apt-get install -y -qq sqlite3 \
   && sqlite3 /data/hoard.db \"UPDATE jobs SET cookies = NULL WHERE id IN ('id1','id2')\""
docker compose up -d
```

Start again, and Hoard names any job that is still unreadable. If the secret is gone
for good, clear the cookies of every job instead:

```
docker compose stop
docker compose run --rm --no-deps --user root --entrypoint sh hoard -c \
  'apt-get update -qq && apt-get install -y -qq sqlite3 \
   && sqlite3 /data/hoard.db "UPDATE jobs SET cookies = NULL"'
docker compose up -d
```

(The image has no `sqlite3`, so the commands install it in that one throwaway
container. If you changed `DATABASE_PATH`, use that path instead of
`/data/hoard.db`.)

### Use a folder on the host for downloads

To find finished files in a folder of your choice instead of a volume, create it,
give it to uid 1000 (the container's user), and point `HOARD_DOWNLOADS` at it in
`.env`:

```sh
sudo mkdir -p /srv/hoard/downloads
sudo chown 1000:1000 /srv/hoard/downloads
echo 'HOARD_DOWNLOADS=/srv/hoard/downloads' >> .env
docker compose up -d
```

`HOARD_DATA` does the same for the database, `secret.key` and `setup-key`.

### Existing installs

A deployment that already uses bind mounts and a `HOARD_SECRET` in `.env` keeps
working unchanged: it names its folders and its secret, and Hoard uses them. If
your `.env` has no `HOARD_DATA` and `HOARD_DOWNLOADS` lines and you relied on the
old defaults (`./data` and `./downloads`), add `HOARD_DATA=./data` and
`HOARD_DOWNLOADS=./downloads` before you upgrade, or Hoard will start on new, empty
volumes. A server that already has an admin never shows the setup page.

## Forgot your password

On the server, set a new one; it also ends that admin's sessions:

```sh
docker compose exec hoard hoard admin set owner
```

It asks for the password twice without echoing it (at least 8 characters). In a
script, pass it on stdin instead, never as an argument:
`docker compose exec -T hoard hoard admin set owner < password-file`. The same
command makes an admin on a server set up without the browser page.
`hoard admin list` and `hoard admin remove <username>` manage admins; the last
one cannot be removed.

## API keys

Make a key for each device on the dashboard's API keys page (the setup page can
make the first). Without the dashboard:

```sh
docker compose exec hoard hoard key create laptop
```

The secret is printed once. `hoard key list` and `hoard key delete <name>`
manage keys (`revoke` is gone). Every key may use the jobs API; only an admin
manages keys. Deleting a key leaves its downloads running, and they keep its name
as who added them; its open progress streams close. Keys revoked with an earlier
release are deleted when the database migrates on the first start.

## Folders by category

Finished files go to a folder per category inside the download folder, such as
`Video/` and `Music/`. Hoard makes these folders itself, as the user the container
runs as. To keep every file in the download folder itself, turn off **Sort
downloads into folders** under **Settings → Categories**. Files already there
never move by themselves.

## Removing downloads and their files

Removing a job (`DELETE /api/jobs/<id>`, any key or the admin) stops an unfinished
one and deletes its partial files under `<download folder>/.hoard`. A finished
job's file stays unless `?deleteFile=true` is added. Hoard deletes only a regular
file directly inside the download folder or a category's folder in it (looked up
through the real path, so the download folder itself may be a mount or a link; a
category's folder in it may not be a link); a link, a folder or a name that leads
elsewhere is refused and the job is kept. A file that is already gone is reported
as `missing` and the job is removed anyway. There is no cancel any more; jobs
cancelled with an earlier release are deleted when the database migrates.

As in other download managers, a download whose name is already taken in its
folder is saved as `name (1).ext` (then `(2)`, and so on), so two jobs never
share a file, and "delete the file" deletes the job's stored name, without
checking the file's contents.

## Speed limit

Set the download speed limit in the dashboard under **Settings → Speed & queue**
(`/settings/speed`), or from the Limit control on the floating total-speed card
(`PATCH /api/settings` with the admin's session does the same, see the main
README). It is per
download, not a total, and stored in the database, not in `.env`. Downloads take a
change when they start or resume; "apply" (`POST /api/settings/apply`) restarts
the running ones, which continue from their partial files. Its `restarted` count
is how many running downloads were stopped and rescheduled, counted before aria2
relaunches them; each takes the limit stored when it starts again (the last
value read, with a warning in the log, if the database cannot be read then; Hoard
reads it once at startup, so there always is one). A
download from a server that cannot resume starts over from the first byte.

## Tools

The image holds the programs Hoard runs; Settings, Tools in the dashboard lists each one with its
version and whether it works, read as Hoard starts and again after each update.

- aria2, for direct links, from Debian's packages (linked as `/opt/hoard/tools/aria2/aria2c`):
  it updates with the image.
- yt-dlp (nightly channel), ffmpeg with ffprobe (a dated BtbN/FFmpeg-Builds autobuild, the
  shared build: `bin/` with its `lib/`) and QuickJS-NG's `qjs` (the JavaScript runtime yt-dlp
  runs YouTube's challenge code in), under `/opt/hoard/tools`, each with a `tool.json` naming
  its release. They come from fixed official
  GitHub releases, pinned with their SHA-256 sums as `ARG` lines in the `Dockerfile`; the build
  fails if a download does not match.
  yt-dlp keeps its cache (site player code, solved challenges) in `/data/cache/yt-dlp`, beside
  the database, shared by all jobs. A missing or broken yt-dlp fails only the jobs that need it.

Check for updates on a card asks GitHub for the newest release (yt-dlp nightly, ffmpeg's newest
dated autobuild, QuickJS-NG's latest), kept 10 minutes as GitHub allows 60 unauthenticated calls
an hour. Update downloads it over HTTPS from github.com, checks it against the SHA-256 of the same
release (as `yt-dlp -U` does: this catches a broken download, not a compromised release), runs its
version command and only then uses it, from the next download that starts, with no restart.
Running downloads keep the copy they started with; the dialog can restart them. Updates live on
the data volume in `TOOLS_DIR` (`/data/tools` unless set: `<tool>/<release>/` with a `tool.json`,
and a `current` link), so they outlive the image; the folder must allow running programs, so a
volume mounted `noexec` needs another `TOOLS_DIR`. The copy in use is the variable's, else the
update when it was published no earlier than the image's copy, else the image's: a newer image
quietly wins over an older update. "Use the image's version" goes back. The update in use and
the one before it are kept; older ones are deleted when Hoard starts.

Deno is never in the image. Its card's Install fetches it from `denoland/deno` onto the data
volume the same way; once it runs, the choice between QuickJS-NG's and Deno's cards picks the
runtime for YouTube's challenge code (QuickJS-NG unless chosen). Remove takes it away and goes
back to QuickJS-NG.

To use your own copy instead, set `ARIA2C_PATH`, `YTDLP_PATH`, `FFMPEG_PATH` (the ffmpeg program,
or the folder holding ffmpeg and ffprobe, directly or in `bin/`), `QJS_PATH` or `DENO_PATH`; the
Tools page then says "Set by …" and does not update it. A missing or broken yt-dlp, ffmpeg or qjs is listed with the reason and does
not stop Hoard; a missing aria2 does. For development, `src/scripts/fetch-tools.sh` fetches the same releases,
checked the same way, into `.tools/`.

## Quick reference

- Health: `GET http://<host>:3000/api/health` answers
  `{"status":"ok","name":"hoard","version":"0.1.0"}` with no key. The image checks it itself with `hoard healthcheck` (no curl or wget in the image):
  every 30 s, 3 s to answer, and `docker compose ps` shows `healthy` or `unhealthy`. The command
  prints nothing and exits 0 when the server answers, and exits 1 with one line saying why when it
  does not. It always asks `127.0.0.1` and the port in `SERVER_PORT`, so keep `SERVER_HOST` at the
  image's `0.0.0.0`: bound to one other address, the server would look down to it.
- Add a download from a script, with an API key (see above); only `url` is required, and
  `fileName`, `category`, `referer`, `userAgent` and `cookies` are optional:

  ```sh
  curl -X POST http://localhost:3000/api/jobs \
    -H "Authorization: Bearer hk_..." -H "Content-Type: application/json" \
    -d '{"url":"https://example.org/file.iso"}'
  ```

- `hoard help` lists the commands: `serve` (the default), `key`, `admin` and `healthcheck`.

### Downloading from a private address

Hoard refuses hosts that resolve to private or local addresses, such as a NAS or another
machine on your network. List the host exactly as it appears in the URL (no wildcards; a host
name or an IP address) in `.env`, then recreate the container:

```sh
echo 'ALLOWED_HOSTS=192.168.1.20,nas.lan' >> .env
docker compose up -d
```

Inside the container, `localhost` is the container itself. How to reach the machine Docker runs
on depends on where Docker runs.

- **Docker Desktop (macOS, Windows):** use `host.docker.internal`, both in the URL and in
  `ALLOWED_HOSTS`. The compose network's gateway is inside Docker's own virtual machine, not your
  computer, so it does not reach a server running on your machine.
- **Docker Engine on Linux:** the Docker host is the gateway of the compose network. Find it with
  `docker network inspect deploy_default --format '{{(index .IPAM.Config 0).Gateway}}'` (the
  network is named after the compose project, which is the folder name, `deploy`, unless you set
  `-p`). Use that address, often `172.x.0.1`, both in the URL and in `ALLOWED_HOSTS`.

Either way, the server on the host must listen on that address, not only on `127.0.0.1`.

## Behind a reverse proxy

Hoard serves plain HTTP. Whether to put TLS in front of it is your choice; over
plain http the key and cookies cross the network unencrypted, so keep that to a
network you trust.

If a proxy sits in front, pass the address the browser used and allow the progress
stream to stay open. Hoard sends `X-Accel-Buffering: no` and `Cache-Control: no-cache` on that
stream, which nginx honours; keep `proxy_buffering off` in the proxy anyway, so live progress
does not depend on which Hoard image is running, and so proxies that ignore the header work too.

The dashboard's changes are refused unless their `Origin`
matches `X-Forwarded-Host`, or `Host` when that header is absent. This holds for
the setup page too, which signs the new admin in: without the header it is refused
with 403. The session
cookie is marked `Secure` when the request came over HTTPS, directly or with
`X-Forwarded-Proto: https`. For nginx:

```nginx
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-Host $http_host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_buffering off;
proxy_read_timeout 1h;
```

Use `$http_host`, not `$host`: `$host` drops the port, so on a non-default port
(such as `:8443`) the browser's `Origin` no longer matches and every sign-in and
change is refused with 403. Default ports (80 for http, 443 for https) match
with or without the number. With Caddy, `reverse_proxy` already forwards the
original `Host`.

Serve Hoard at the root of its own host name (a subdomain such as `hoard.example.org`),
not under a path such as `/hoard/`. The dashboard's pages, its calls to the server and its
session cookie all assume the root.

## Upgrading from a version with key scopes

API-key scopes are gone: every key may now use the whole jobs API, and keys are
managed only by the signed-in admin. Before you upgrade, back up the `HOARD_DATA`
folder (`./data` by default) with the container stopped: it is mounted as
`/data`, where the image keeps the database (`DATABASE_PATH=/data/hoard.db`).
Before starting the new version, run `hoard key list` with
the old release, which still shows scopes, and revoke any restricted key you do
not want to gain full job access: the new release cannot tell them apart
afterwards. Then:

- Keys that were read-only can now add, pause, resume and cancel downloads.
  Revoke the ones you do not trust, as above.
- Keys that had `admin` lose key management. Make an admin with
  `hoard admin set <username>`, sign in to the dashboard, and manage keys there.
- Every other key keeps working as it is. The database migrates itself on the
  first start.
