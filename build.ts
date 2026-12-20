import tailwind from "bun-plugin-tailwind";
import { rm } from "node:fs/promises";

/**
 * Compiles the server and web UI into one executable: bytecode compiled ahead
 * of time, minified, on a Bun runtime stripped of symbols.
 *
 * The runtime is stripped before compiling because `strip` on a finished
 * executable destroys the program appended to it.
 */
const base = "./dist/bun-stripped";
await Bun.write(base, Bun.file(process.execPath), { mode: 0o755 });
await Bun.$`strip ${base}`;

const result = await Bun.build({
  entrypoints: ["./src/server/index.ts"],
  compile: { outfile: "./dist/hoard", executablePath: base },
  plugins: [tailwind],
  bytecode: true,
  minify: true,
  target: "bun",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
await rm(base);

if (!result.success) {
  for (const log of result.logs) console.error(log.message);
  process.exit(1);
}

console.log("Built ./dist/hoard");
