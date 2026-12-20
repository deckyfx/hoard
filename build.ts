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
/** Strips the copy and builds on it. The copy is removed even if either fails. */
const build = async () => {
  try {
    await Bun.$`strip ${base}`;

    return await Bun.build({
      entrypoints: ["./src/server/index.ts"],
      compile: { outfile: "./dist/hoard", executablePath: base },
      plugins: [tailwind],
      bytecode: true,
      minify: true,
      target: "bun",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    });
  } finally {
    await rm(base, { force: true });
  }
};
const result = await build();

if (!result.success) {
  for (const log of result.logs) console.error(log.message);
  process.exit(1);
}

console.log("Built ./dist/hoard");
