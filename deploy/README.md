# Deploying Hoard

Hoard ships as a Docker image only: one compiled executable plus aria2.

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

An optional `.env` beside `compose.yaml` changes the port (`HOARD_PORT`), the
hosts that may be private (`ALLOWED_HOSTS`) and the concurrency
(`MAX_CONCURRENT`); copy `.env.example` and uncomment what you need. Hoard
starts without it.

On another machine, copy `compose.yaml` there, build or load the image on it
(`HOARD_IMAGE` names another image or tag), and run the same commands.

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

If the secret is gone for good, those cookies are gone with it. Clear them while
Hoard is stopped, and Hoard then starts with the secret it resolves (those
downloads then have no cookies).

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
database wherever you keep it (a volume or a host folder, mounted at `/data`):

```
docker compose stop
docker compose run --rm --no-deps --user root --entrypoint sh hoard -c \
  'apt-get update -qq && apt-get install -y -qq sqlite3 \
   && sqlite3 /data/hoard.db "UPDATE jobs SET cookies = NULL"'
docker compose up -d
```

(The image has no `sqlite3`, so the command installs it in that one throwaway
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

The secret is printed once. `hoard key list` and `hoard key revoke <name>`
manage keys. Every key may use the jobs API; only an admin manages keys.
Revoking a key leaves its downloads running.

## Behind a reverse proxy

Hoard serves plain HTTP. Whether to put TLS in front of it is your choice; over
plain http the key and cookies cross the network unencrypted, so keep that to a
network you trust.

If a proxy sits in front, keep progress events flowing, and pass the address
the browser used: the dashboard's changes are refused unless their `Origin`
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
