# Deploying Hoard

Hoard ships as a Docker image only: one compiled executable plus aria2.

## Start

```sh
docker build -t hoard:latest .          # from the repository root
cd deploy
cp .env.example .env                    # set HOARD_SECRET
mkdir -p data downloads
sudo chown 1000:1000 data downloads     # the container runs as uid 1000
docker compose up -d
```

If `.env` sets `HOARD_DATA` or `HOARD_DOWNLOADS` to other folders, create those and
`chown` them to uid 1000 instead of `data` and `downloads`.

On another machine, copy `compose.yaml` and `.env` there, build or load the image
on it, and set `HOARD_DATA` and `HOARD_DOWNLOADS` to folders owned by uid 1000.

## Make an admin, then keys

After the first start, make the admin who signs in to the dashboard:

```sh
docker compose exec hoard hoard admin set owner
```

It asks for the password twice without echoing it (at least 8 characters). In a
script, pass it on stdin instead, never as an argument:
`docker compose exec -T hoard hoard admin set owner < password-file`. Running
`admin set` again resets the password and ends that admin's sessions; it is also
the way back in after a forgotten password. `hoard admin list` and
`hoard admin remove <username>` manage admins; the last one cannot be removed.

Then sign in to the dashboard and make a key for each device, such as the
extension. Without the dashboard:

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
matches `X-Forwarded-Host`, or `Host` when that header is absent. The session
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
