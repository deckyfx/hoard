# Hoard

Self-hosted download manager.

## Stack

Bun, Elysia with Eden Treaty, Effect 4.2.1 (pinned), Effect UI, Tailwind.

Effect UI replaces React. Do not use Effect's `HttpApi`; the server API is Elysia.

## Effect

Much existing Effect knowledge is v3. Read `node_modules/effect/AGENTS.md` before writing Effect code, and `node_modules/effect/ai-docs/src/90_ui/index.md` before writing UI code. Every `effect/ui` module is experimental.

Where Effect and the Go-style error rule clash, use Effect. Call the server from the UI only through Eden, converted with `src/client/fromEden.ts`.

## Layout

- `src/domain/`: Schemas and errors shared by server, UI and extension
- `src/client/`: Eden client service and the `fromEden` adapter, shared by UI and extension
- `src/server/`: `app.ts` builds the Elysia app, `index.ts` wires Layers and listens
  - `ports/`: service interfaces; routes and Layers depend on these, not on each other
  - `routes/`, `db/`, `jobs/`, `engines/`, `cli/`
  - `testing.ts`: in-memory Layers for tests of routes and clients
- `src/web/`: Effect UI app; one folder per slice with `services/`, `queries/`, `components/`
- `src/extension/`: Chrome extension

Phase 1 ships only as a Docker image.

## Commands

- `bun check` type checks; `bun run typecheck:effect` adds the Effect diagnostics
- `bun lint` and `bun fmt`; settings are in `bunfig.toml`. Do not add other linters or formatters
- `bun test`
- `bun run build` writes `dist/hoard`
- `src/scripts/fetch-aria2.sh` puts `aria2c` in `.tools/` without installing it
- `bun run dev`: the owner runs this; do not start the server unasked
