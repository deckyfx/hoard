# Hoard

Self-hosted download manager (tentative name).

Needs Bun 1.5.0 or newer: `bun check`, `bun lint` and `bun fmt` are built in.
Hoard has no TLS of its own. Beyond this machine, put it behind an HTTPS proxy.

```sh
bun install
cp .env.example .env   # optional: local paths; HOARD_SECRET may stay empty
src/scripts/fetch-aria2.sh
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
`key create <name>` prints the secret once, `key list` and `key revoke <name>`.
Every key may use the jobs API; only a signed-in admin manages keys. Revoking a
key, signing out or resetting a password never touches a job: its downloads
carry on, and only its open progress streams close.

### Quick reference

- `hoard help` lists the commands: `serve` (the default), `key`, `admin` and `healthcheck`.
- Health: `GET /api/health` answers `{"status":"ok","name":"hoard"}` without a key.
  `hoard healthcheck` asks `127.0.0.1` on `SERVER_PORT` (default 3000), prints nothing and exits 0
  when it answers, else exits 1 with one line saying why. It needs no secret and makes no files;
  the Docker image runs it as its `HEALTHCHECK`.
- Add a download with an API key; only `url` is required (`fileName`, `tags`, `referer`,
  `userAgent` and `cookies` are optional):
  `curl -X POST http://127.0.0.1:3000/api/jobs -H "Authorization: Bearer hk_..." -H "Content-Type: application/json" -d '{"url":"https://example.org/file.iso"}'`
- Hosts on a private address need `ALLOWED_HOSTS`, and the Docker specifics are in
  `deploy/README.md`.

Behind a proxy, forward the browser's own host with its port (nginx
`$http_host`, not `$host`); see `deploy/README.md`.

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

## End-to-end test

`bun run e2e` drives the real thing: a headless Chromium loads the built
extension, which sends a download from a login-protected fixture site to the
compiled `dist/hoard`, which runs aria2. It checks cookie and referer
hand-over, pause, resume, a restart mid-download, a byte-for-byte match,
cancel, a refused 30 MB body without a key, key revocation closing a live
stream while that key's download still completes intact, and that no cookie or
key leaks into the server log.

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
