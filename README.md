# Hoard

Self-hosted download manager (tentative name).

Needs Bun 1.5.0 or newer: `bun check`, `bun lint` and `bun fmt` are built in.
Hoard has no TLS of its own. Beyond this machine, put it behind an HTTPS proxy.

```sh
bun install
cp .env.example .env   # then set HOARD_SECRET
src/scripts/fetch-aria2.sh
bun run dev      # http://127.0.0.1:3000
bun check
bun lint
bun fmt
bun test
bun run build    # ./dist/hoard
```

## End-to-end test

`bun run e2e` drives the real thing: a headless Chromium loads the built
extension, which sends a download from a login-protected fixture site to the
compiled `dist/hoard`, which runs aria2. It checks cookie and referer
hand-over, pause, resume, a restart mid-download, a byte-for-byte match,
cancel, a refused 30 MB body without a key, key revocation closing a live
stream, and that no cookie or key leaks into the server log.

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
