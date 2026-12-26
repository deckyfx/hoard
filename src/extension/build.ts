/** Builds the extension into `dist/extension`, ready to load unpacked. */
import tailwind from "bun-plugin-tailwind";
import { join } from "node:path";

import packageJson from "../../package.json" with { type: "json" };

const source = import.meta.dir;
const out = join(source, "../../dist/extension");

/** Scripts the service worker puts into pages. */
const CONTENT = ["content/button.ts", "content/clicks.ts"];

/** Files copied as they are. The manifest is written below, with the release's version. */
const STATIC = [
  "download/index.html",
  "options/index.html",
  "popup/index.html",
  "icons/hoard.svg",
  ...[16, 32, 48, 128].map((size) => `icons/icon-${size}.png`),
];

await Bun.$`rm -rf ${out}`;

const results = [
  await Bun.build({
    entrypoints: [
      "background/index.ts",
      "download/main.ts",
      "options/main.ts",
      "popup/main.ts",
    ].map((file) => join(source, file)),
    root: source,
    outdir: out,
    target: "browser",
    splitting: true,
    minify: true,
    naming: { entry: "[dir]/[name].[ext]", chunk: "chunks/[name]-[hash].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  }),
  await Bun.build({
    entrypoints: [join(source, "styles.css")],
    root: source,
    outdir: out,
    plugins: [tailwind],
    minify: true,
  }),
];

// Scripts that run in pages are classic ones: no modules, and nothing shared.
for (const file of CONTENT) {
  results.push(
    await Bun.build({
      entrypoints: [join(source, file)],
      root: source,
      outdir: out,
      target: "browser",
      format: "iife",
      minify: true,
    }),
  );
}

const failed = results.filter((result) => !result.success);
if (failed.length > 0) {
  for (const log of failed.flatMap((result) => result.logs)) console.error(log.message);
  process.exit(1);
}

for (const file of STATIC) await Bun.write(join(out, file), Bun.file(join(source, file)));

// `package.json` is the one source of the version, so the extension and the server it is
// released with always carry the same number; Chrome links to its homepage on the extension's page.
const manifest: Record<string, unknown> = await Bun.file(join(source, "manifest.json")).json();
await Bun.write(
  join(out, "manifest.json"),
  `${JSON.stringify({ ...manifest, version: packageJson.version, homepage_url: packageJson.homepage }, null, 2)}\n`,
);

console.log("Built dist/extension");
