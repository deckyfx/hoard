# Hoard

Self-hosted download manager (tentative name).

```sh
bun install
cp .env.example .env   # then set HOARD_SECRET
src/scripts/fetch-aria2.sh
bun run dev      # http://127.0.0.1:3000
bun test
bun run build    # ./dist/hoard
```
