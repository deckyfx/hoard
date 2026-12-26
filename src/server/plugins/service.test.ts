import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { Plugins } from "../ports/Plugins.ts";
import { packageOf, type PluginGitHub, programOf, startPluginGitHub } from "./plugins.testing.ts";
import { readAddress } from "./release.ts";
import { pluginsLayer } from "./service.ts";

const SOURCE = "someone/plugin-player";

let site: PluginGitHub;
const root = mkdtempSync(join(tmpdir(), "hoard-plugins-"));
let folder = "";

beforeAll(async () => {
  site = await startPluginGitHub();
});
beforeEach(() => {
  folder = join(root, crypto.randomUUID());
  site.github.redirects.clear();
  site.market(null);
});
afterAll(async () => {
  await site.github.close();
  rmSync(root, { recursive: true, force: true });
});

/** Runs `use` over the plugins as a start of Hoard finds them. */
const start = <A, E>(use: (plugins: Plugins["Service"]) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Plugins.use(use).pipe(Effect.provide(pluginsLayer({ folder, hosts: site.hosts }))),
  );

/** The failure of `use`, as its tag and reason. */
const refused = <A, E extends { readonly _tag: string }>(
  use: (plugins: Plugins["Service"]) => Effect.Effect<A, E>,
) =>
  start((plugins) =>
    use(plugins).pipe(
      Effect.flip,
      Effect.map((error) => ({ tag: error._tag, reason: "reason" in error ? error.reason : null })),
    ),
  );

/** Installs a release as a person does: they see it first. */
const get = (plugins: Plugins["Service"], source: string, tag: string) =>
  plugins
    .preview(`https://github.com/${source}/releases/tag/${tag}`)
    .pipe(Effect.flatMap(({ digest }) => plugins.install(source, tag, digest)));

/** What is on disk, without the plugins' own files. */
const folders = () => readdirSync(folder).toSorted();

describe("what was pasted", () => {
  test("a repository, however it is written", () => {
    for (const text of [
      "someone/plugin",
      " https://github.com/someone/plugin/ ",
      "github.com/someone/plugin",
      "https://github.com/someone/plugin.git",
      "https://www.github.com/someone/plugin/releases",
      "https://github.com/someone/plugin/releases/latest",
      "https://github.com/someone/plugin?tab=readme-ov-file#use",
    ]) {
      expect(readAddress(text)).toEqual({ source: "someone/plugin", tag: null });
    }
  });

  test("one of its releases", () => {
    expect(readAddress("https://github.com/someone/plugin/releases/tag/v1.2.0")).toEqual({
      source: "someone/plugin",
      tag: "v1.2.0",
    });
  });

  test("nothing else", () => {
    for (const text of [
      "",
      "plugin",
      "https://github.com/someone",
      "https://gitlab.com/someone/plugin",
      "https://github.com.evil.test/someone/plugin",
      "https://github.com/../plugin",
      "https://github.com/someone/plugin/releases/tag/nightly",
      "https://github.com/someone/plugin/pull/3",
      "ftp://github.com/someone/plugin",
      "../../etc",
    ]) {
      expect(readAddress(text)).toBeNull();
    }
  });
});

describe("installing", () => {
  test("a preview says what it is and keeps nothing", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    expect(await start((plugins) => plugins.preview(`https://github.com/${SOURCE}`))).toEqual({
      source: SOURCE,
      tag: "v1.0.0",
      latest: true,
      id: "player",
      name: "Player",
      version: "1.0.0",
      description: "Finds the player's video.",
      match: ["player.test"],
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      installed: null,
      added: ["player.test"],
    });
    expect(existsSync(folder)).toBe(false);
  });

  test("is used at once, and still after a restart", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    const claimed = await start((plugins) =>
      Effect.gen(function* () {
        expect(plugins.claim("https://player.test/e/1")).toBeNull();
        const installed = yield* get(plugins, SOURCE, "v1.0.0");
        expect(installed).toMatchObject({ id: "player", version: "1.0.0", source: SOURCE });
        expect(yield* plugins.sites).toEqual({ match: ["player.test"] });
        return plugins.claim("https://player.test/e/1");
      }),
    );
    expect(claimed).toEqual({
      id: "player",
      name: "Player",
      script: join(folder, "player", "plugin.js"),
    });
    expect(folders()).toEqual(["player"]);
    expect(await start((plugins) => plugins.list)).toMatchObject([{ version: "1.0.0" }]);
  });

  test("an update keeps the old version, to go back to and forth", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    site.publish(SOURCE, packageOf("1.1.0", { match: ["player.test", "two.test"] }));
    await start((plugins) =>
      Effect.gen(function* () {
        yield* get(plugins, SOURCE, "v1.0.0");
        yield* plugins.setEnabled("player", false);
        expect(yield* plugins.preview(SOURCE)).toMatchObject({
          version: "1.1.0",
          installed: "1.0.0",
          added: ["two.test"],
        });
        // It was turned off, and an update does not turn it on.
        expect(yield* get(plugins, SOURCE, "v1.1.0")).toMatchObject({
          version: "1.1.0",
          previousVersion: "1.0.0",
          enabled: false,
        });
      }),
    );
    await start((plugins) =>
      Effect.gen(function* () {
        expect(yield* plugins.goBack("player")).toMatchObject({
          version: "1.0.0",
          previousVersion: "1.1.0",
          enabled: false,
        });
        expect(yield* plugins.goBack("player")).toMatchObject({ version: "1.1.0" });
      }),
    );
    expect(folders()).toEqual([".previous", "player"]);
  });

  test("a chosen older release can be installed", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    site.publish(SOURCE, packageOf("2.0.0"));
    const address = `https://github.com/${SOURCE}/releases/tag/v1.0.0`;
    expect(await start((plugins) => plugins.preview(address))).toMatchObject({
      tag: "v1.0.0",
      latest: false,
    });
  });

  test("a program that does not run leaves the version there in use", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    site.publish(SOURCE, packageOf("1.1.0"), { program: `throw new Error("broken")` });
    await start((plugins) => get(plugins, SOURCE, "v1.0.0"));
    const failure = await refused((plugins) => get(plugins, SOURCE, "v1.1.0"));
    expect(failure.tag).toBe("PluginRefused");
    expect(failure.reason).toStartWith("The plugin does not run here");
    expect(await start((plugins) => plugins.list)).toMatchObject([
      { version: "1.0.0", previousVersion: null },
    ]);
    expect(folders()).toEqual(["player"]);
  });

  test("a program that says it is something else is refused", async () => {
    site.publish(SOURCE, packageOf("1.0.0"), {
      program: programOf(packageOf("1.0.0", { match: ["player.test", "bank.test"] })),
    });
    expect((await refused((plugins) => get(plugins, SOURCE, "v1.0.0"))).reason).toStartWith(
      "The plugin's program and its package.json disagree",
    );
  });

  test("a release that changed after it was shown is refused", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    const { digest } = await start((plugins) => plugins.preview(SOURCE));
    site.publish(SOURCE, packageOf("1.0.0", { match: ["player.test", "bank.test"] }));
    const { reason } = await refused((plugins) => plugins.install(SOURCE, "v1.0.0", digest));
    expect(reason).toBe("This release has changed since it was shown. Look at it again.");
    expect(existsSync(folder)).toBe(false);
  });

  test("a release whose tag is not its version is refused", async () => {
    site.publish(SOURCE, packageOf("1.0.0"), { tag: "v9.0.0" });
    const { reason } = await refused((plugins) => get(plugins, SOURCE, "v9.0.0"));
    expect(reason).toBe("Release v9.0.0 holds version 1.0.0, so it is not used.");
  });

  test("what is not there, or is no plugin, is told plainly", async () => {
    expect(await refused((plugins) => plugins.preview("someone/else"))).toEqual({
      tag: "PluginRefused",
      reason: "No plugin found there: the repository has no such release with a package.json.",
    });
    expect((await refused((plugins) => plugins.preview("https://a.test/x/y"))).reason).toStartWith(
      "That is not a GitHub repository",
    );
    const other = JSON.parse(JSON.stringify(packageOf("1.0.0")));
    delete other.hoard;
    site.publish(SOURCE, other, { tag: "v1.0.0", program: "" });
    expect((await refused((plugins) => plugins.preview(SOURCE))).reason).toStartWith(
      "This is not a Hoard plugin",
    );
  });

  test("another plugin cannot take its name or its sites", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    site.publish("mallory/plugin", packageOf("9.0.0"));
    site.publish("mallory/other", packageOf("9.0.0", { id: "other", name: "Other" }));
    await start((plugins) => get(plugins, SOURCE, "v1.0.0"));
    expect((await refused((plugins) => get(plugins, "mallory/plugin", "v9.0.0"))).reason).toBe(
      `${SOURCE} is installed under the same name (player). Remove it first.`,
    );
    expect((await refused((plugins) => plugins.preview("mallory/other"))).reason).toBe(
      "Player is already used for player.test. Remove it first.",
    );
  });

  test("two changes do not run at once", async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    const results = await start((plugins) =>
      Effect.flatMap(plugins.preview(SOURCE), ({ digest }) =>
        Effect.all(
          [1, 2].map(() =>
            plugins
              .install(SOURCE, "v1.0.0", digest)
              .pipe(Effect.match({ onSuccess: () => "installed", onFailure: ({ _tag }) => _tag })),
          ),
          { concurrency: "unbounded" },
        ),
      ),
    );
    expect(results.toSorted()).toEqual(["PluginBusy", "installed"]);
  });
});

describe("what is installed", () => {
  const install = async () => {
    site.publish(SOURCE, packageOf("1.0.0"));
    await start((plugins) => get(plugins, SOURCE, "v1.0.0"));
  };

  test("turned off, it is not used, also after a restart", async () => {
    await install();
    await start((plugins) => plugins.setEnabled("player", false));
    await start((plugins) =>
      Effect.gen(function* () {
        expect(plugins.claim("https://player.test/")).toBeNull();
        expect(yield* plugins.sites).toEqual({ match: [] });
        yield* plugins.setEnabled("player", true);
        expect(plugins.claim("https://player.test/")).not.toBeNull();
      }),
    );
  });

  test("removed, nothing of it is left", async () => {
    await install();
    site.publish(SOURCE, packageOf("1.1.0"));
    await start((plugins) =>
      Effect.gen(function* () {
        yield* get(plugins, SOURCE, "v1.1.0");
        yield* plugins.remove("player");
        expect(plugins.claim("https://player.test/")).toBeNull();
      }),
    );
    expect(await start((plugins) => plugins.list)).toEqual([]);
    expect((await refused((plugins) => plugins.remove("player"))).tag).toBe("PluginNotFound");
  });

  test("a stop in the middle of an update leaves the old version", async () => {
    await install();
    mkdirSync(join(folder, ".previous"));
    renameSync(join(folder, "player"), join(folder, ".previous", "player"));
    mkdirSync(join(folder, ".new-abc"));
    expect(await start((plugins) => plugins.list)).toMatchObject([{ version: "1.0.0" }]);
    expect(existsSync(join(folder, ".new-abc"))).toBe(false);
  });

  test("a stop once an update is in place keeps the version it replaced to go back to", async () => {
    await install();
    for (const version of ["1.1.0", "1.2.0"]) {
      site.publish(SOURCE, packageOf(version));
      await start((plugins) => get(plugins, SOURCE, `v${version}`));
    }
    // As it is then: 1.1.0 put aside, and the version before that still there.
    renameSync(join(folder, ".previous", "player"), join(folder, ".swap-player"));
    cpSync(join(folder, "player"), join(folder, ".previous", "player"), { recursive: true });
    expect(await start((plugins) => plugins.list)).toMatchObject([
      { version: "1.2.0", previousVersion: "1.1.0" },
    ]);
    expect(folders()).toEqual([".previous", "player"]);
  });

  test("an update whose earlier version cannot be kept changes nothing", async () => {
    await install();
    for (const version of ["1.1.0"]) {
      site.publish(SOURCE, packageOf(version));
      await start((plugins) => get(plugins, SOURCE, `v${version}`));
    }
    site.publish(SOURCE, packageOf("1.2.0"));
    chmodSync(join(folder, ".previous"), 0o500);
    try {
      await start((plugins) =>
        Effect.gen(function* () {
          expect((yield* Effect.flip(get(plugins, SOURCE, "v1.2.0")))._tag).toBe(
            "PluginUnavailable",
          );
          expect(yield* plugins.list).toMatchObject([{ version: "1.1.0" }]);
        }),
      );
      expect(folders()).toEqual([".previous", "player"]);
    } finally {
      chmodSync(join(folder, ".previous"), 0o700);
    }
    expect(await start((plugins) => plugins.list)).toMatchObject([{ version: "1.1.0" }]);
  });

  test("a folder that cannot be tidied still starts, with what is in place", async () => {
    await install();
    site.publish(SOURCE, packageOf("1.1.0"));
    await start((plugins) => get(plugins, SOURCE, "v1.1.0"));
    cpSync(join(folder, "player"), join(folder, ".swap-player"), { recursive: true });
    chmodSync(join(folder, ".previous"), 0o500);
    try {
      expect(await start((plugins) => plugins.list)).toMatchObject([{ version: "1.1.0" }]);
    } finally {
      chmodSync(join(folder, ".previous"), 0o700);
    }
  });

  test("a change still waiting to be finished refuses another, and loses no version", async () => {
    await install();
    site.publish(SOURCE, packageOf("1.1.0"));
    await start((plugins) => get(plugins, SOURCE, "v1.1.0"));
    cpSync(join(folder, "player"), join(folder, ".swap-player"), { recursive: true });
    const stored = () =>
      ["player", ".swap-player", ".previous/player"].map((name) =>
        ["package.json", "install.json"].map((file) =>
          readFileSync(join(folder, name, file), "utf8"),
        ),
      );
    const before = stored();
    chmodSync(join(folder, ".previous"), 0o500);
    site.publish(SOURCE, packageOf("1.2.0"));
    try {
      await start((plugins) =>
        Effect.gen(function* () {
          for (const change of [get(plugins, SOURCE, "v1.2.0"), plugins.goBack("player")]) {
            expect(yield* Effect.flip(change)).toMatchObject({
              _tag: "PluginUnavailable",
              reason: expect.stringContaining("restart Hoard"),
            });
          }
          expect(yield* plugins.list).toMatchObject([{ version: "1.1.0" }]);
        }),
      );
      expect(folders()).toEqual([".previous", ".swap-player", "player"]);
      expect(stored()).toEqual(before);
    } finally {
      chmodSync(join(folder, ".previous"), 0o700);
    }
  });

  test("a leftover that cannot be removed does not stop another from being put back", async () => {
    await install();
    renameSync(join(folder, "player"), join(folder, ".swap-player"));
    mkdirSync(join(folder, ".new-stuck", "inside"), { recursive: true });
    chmodSync(join(folder, ".new-stuck"), 0o500);
    try {
      expect(await start((plugins) => plugins.list)).toMatchObject([{ version: "1.0.0" }]);
    } finally {
      chmodSync(join(folder, ".new-stuck"), 0o700);
    }
  });

  test("a stop while going back loses neither version, and turns nothing on", async () => {
    const [at, before, aside] = ["player", ".previous/player", ".swap-player"].map(
      (name) => () => join(folder, name),
    ) as [() => string, () => string, () => string];
    await install();
    site.publish(SOURCE, packageOf("1.1.0"));
    await start((plugins) =>
      Effect.andThen(get(plugins, SOURCE, "v1.1.0"), plugins.setEnabled("player", false)),
    );
    // Stopped with the version in use put aside: it is put back.
    renameSync(at(), aside());
    expect(await start((plugins) => plugins.list)).toMatchObject([
      { version: "1.1.0", previousVersion: "1.0.0", enabled: false },
    ]);
    // Stopped with the earlier one in its place: the other becomes the one to go back to.
    await start((plugins) => plugins.goBack("player"));
    renameSync(before(), aside());
    expect(await start((plugins) => plugins.list)).toMatchObject([
      { version: "1.0.0", previousVersion: "1.1.0", enabled: false },
    ]);
    expect(folders()).toEqual([".previous", "player"]);
  });

  test("going back that cannot be stored leaves the version in use", async () => {
    await install();
    site.publish(SOURCE, packageOf("1.1.0"));
    await start((plugins) => get(plugins, SOURCE, "v1.1.0"));
    chmodSync(join(folder, ".previous"), 0o500);
    try {
      await start((plugins) =>
        Effect.gen(function* () {
          expect((yield* Effect.flip(plugins.goBack("player")))._tag).toBe("PluginUnavailable");
          expect(yield* plugins.list).toMatchObject([{ version: "1.1.0" }]);
        }),
      );
      expect(folders()).toEqual([".previous", "player"]);
    } finally {
      chmodSync(join(folder, ".previous"), 0o700);
    }
    expect(await start((plugins) => plugins.list)).toMatchObject([
      { version: "1.1.0", previousVersion: "1.0.0" },
    ]);
  });

  test("a folder copied in by hand is used, and a broken one does not stop Hoard", async () => {
    mkdirSync(join(folder, "player"), { recursive: true });
    writeFileSync(join(folder, "player", "package.json"), JSON.stringify(packageOf("0.0.1")));
    writeFileSync(join(folder, "player", "plugin.js"), "");
    mkdirSync(join(folder, "broken"));
    expect(await start((plugins) => plugins.list)).toMatchObject([
      { id: "player", version: "0.0.1", source: null },
    ]);
  });
});

describe("the market", () => {
  const entry = { id: "a", source: "someone/a", name: "A", description: "For a." };

  test("is the list as it is now", async () => {
    site.market({ plugins: [entry] });
    expect(await start((plugins) => plugins.market())).toEqual({ plugins: [entry], current: true });
  });

  test("is kept until it is asked for afresh, and kept when GitHub does not answer", async () => {
    const newer = { ...entry, id: "b", name: "B" };
    site.market({ plugins: [entry] });
    await start((plugins) =>
      Effect.gen(function* () {
        yield* plugins.market();
        site.market({ plugins: [entry, newer] });
        expect((yield* plugins.market()).plugins).toEqual([entry]);
        expect(yield* plugins.market(true)).toEqual({ plugins: [entry, newer], current: true });
        site.market(null);
        expect(yield* plugins.market(true)).toEqual({ plugins: [entry, newer], current: false });
      }),
    );
  });

  test("is the list Hoard came with when there is no other, or it is broken", async () => {
    const [without, broken] = [
      await start((plugins) => plugins.market()),
      (site.market({ plugins: [{ id: "../x" }] }), await start((plugins) => plugins.market())),
    ];
    for (const market of [without, broken]) {
      expect(market.current).toBe(false);
      expect(market.plugins.map(({ id }) => id)).toContain("stb-f4");
    }
  });
});
