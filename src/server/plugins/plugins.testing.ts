/** Plugins for tests: their files, and a fake GitHub that serves them. */
import type { PluginPackage } from "../../domain/Plugin.ts";
import { type FakeGitHub, startFakeGitHub } from "../tools/tools.testing.ts";
import type { PluginHosts } from "./release.ts";

/** The `package.json` of a plugin for `player.test`. */
export const packageOf = (
  version: string,
  hoard: Partial<PluginPackage["hoard"]> = {},
): PluginPackage => ({
  version,
  main: "plugin.js",
  description: "Finds the player's video.",
  hoard: { api: 1, id: "player", name: "Player", match: ["player.test"], ...hoard },
});

/** A plugin's program: it says what `found` says, and runs `resolve` with `params` for an address. */
export const programOf = ({ version, hoard }: PluginPackage, resolve = "return null"): string => `
const question = JSON.parse(await Bun.stdin.text());
const answer = (rest) => console.log(JSON.stringify({ jsonrpc: "2.0", id: question.id, ...rest }));
const resolve = async (params) => { ${resolve} };
if (question.method === "info") answer({ result: ${JSON.stringify({ ...hoard, version })} });
else await resolve(question.params).then(
  (result) => answer({ result }),
  (error) => answer({ error: { code: -32000, message: error.message } }),
);
`;

/** A fake GitHub with plugins on it. */
export interface PluginGitHub {
  readonly github: FakeGitHub;
  readonly hosts: PluginHosts;
  /** Publishes a release, as the newest one unless told otherwise. */
  publish(
    source: string,
    found: PluginPackage,
    options?: { readonly program?: string; readonly tag?: string; readonly newest?: boolean },
  ): void;
  /** Sets the market's file; `null` takes it away. */
  market(file: object | null): void;
}

export const startPluginGitHub = async (): Promise<PluginGitHub> => {
  const github = await startFakeGitHub();
  const origin = `http://127.0.0.1:${github.port}`;
  const serve = (path: string, body: string) => {
    const file = `/files/${crypto.randomUUID()}`;
    github.files.set(file, { body });
    github.redirects.set(path, `http://localhost:${github.port}${file}`);
  };
  return {
    github,
    hosts: {
      github: {
        ...github.options,
        isRedirect: (url) => github.options.isRedirect(url) || github.options.isDownload(url),
      },
      origin,
      market: `${origin}/market.json`,
    },
    publish: (source, found, options = {}) => {
      const tag = options.tag ?? `v${found.version}`;
      serve(`/${source}/releases/download/${tag}/package.json`, JSON.stringify(found));
      serve(`/${source}/releases/download/${tag}/plugin.js`, options.program ?? programOf(found));
      if (options.newest === false) return;
      // As GitHub does it: to the release's own address first.
      github.redirects.set(
        `/${source}/releases/latest/download/package.json`,
        `${origin}/${source}/releases/download/${tag}/package.json`,
      );
    },
    market: (file) => {
      if (file === null) github.files.delete("/market.json");
      else github.files.set("/market.json", { body: JSON.stringify(file) });
    },
  };
};
