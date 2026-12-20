/** Builds the extension into `dist/extension`, ready to load unpacked. */
import tailwind from "bun-plugin-tailwind";
import { join } from "node:path";

const source = import.meta.dir;
const out = join(source, "../../dist/extension");

/** Files copied as they are. */
const STATIC = [
  "manifest.json",
  "download/index.html",
  "options/index.html",
  "icons/hoard.svg",
  ...[16, 32, 48, 128].map((size) => `icons/icon-${size}.png`),
];

await Bun.$`rm -rf ${out}`;

const results = [
  await Bun.build({
    entrypoints: ["background/index.ts", "download/main.ts", "options/main.ts"].map((file) =>
      join(source, file),
    ),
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

const failed = results.filter((result) => !result.success);
if (failed.length > 0) {
  for (const log of failed.flatMap((result) => result.logs)) console.error(log.message);
  process.exit(1);
}

for (const file of STATIC) await Bun.write(join(out, file), Bun.file(join(source, file)));

console.log("Built dist/extension");
