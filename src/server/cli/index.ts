import { parseArgs } from "node:util";

import { Console, Effect, Option } from "effect";

import { type ApiKeyInfo, NAME_PATTERN } from "../../domain/ApiKey.ts";
import { type AdminInfo, passwordProblem, usernameProblem } from "../../domain/Auth.ts";
import { Admins } from "../ports/Admins.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";
import type { PasswordReader } from "./password.ts";

/** Key and admin names: letters, digits, `.`, `_` and `-`, so they are safe to print and type. */
const NAME = new RegExp(NAME_PATTERN);

const USAGE = `Usage:
  hoard admin set <username>      create an admin, or reset its password
  hoard admin list
  hoard admin remove <username>
  hoard key create <name>
  hoard key list
  hoard key delete <name>

Every key may use the jobs API; keys are managed by an admin.
"admin set" reads the password from the terminal without echo, or from stdin
when that is not a terminal. Never pass it as an argument.
Names: letters, digits, ".", "_" and "-", at most 64 characters.`;

/** A parsed command: an action and its one optional name. */
type Parsed =
  | { readonly kind: "ok"; readonly action: string; readonly name: string | undefined }
  | { readonly kind: "invalid"; readonly reason: string };

/** Reads `<action> [name]`, refusing options and extra arguments. */
const parseCommand = (args: ReadonlyArray<string>): Parsed => {
  let positionals: ReadonlyArray<string>;
  try {
    ({ positionals } = parseArgs({ args: [...args], options: {}, allowPositionals: true }));
  } catch (error) {
    return { kind: "invalid", reason: error instanceof Error ? error.message : String(error) };
  }
  const [action, name, ...rest] = positionals;
  if (action === undefined) return { kind: "invalid", reason: "Missing command" };
  if (rest.length > 0) return { kind: "invalid", reason: `Unexpected argument: ${rest[0]}` };
  return { kind: "ok", action, name };
};

/** Prints an error and makes the process exit with 1. */
const fail = (message: string): Effect.Effect<void> =>
  Console.error(message).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  );

/** Rows as an aligned table. */
const formatTable = (rows: ReadonlyArray<ReadonlyArray<string>>): string => {
  const widths = rows.reduce<ReadonlyArray<number>>(
    (longest, row) => row.map((cell, column) => Math.max(cell.length, longest[column] ?? 0)),
    [],
  );
  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};

/** Keys as an aligned table. */
const formatKeys = (keys: ReadonlyArray<ApiKeyInfo>): string =>
  formatTable([
    ["NAME", "CREATED", "LAST USED"],
    ...keys.map((key) => [key.name, key.createdAt, key.lastUsedAt ?? "-"]),
  ]);

/** Runs `hoard key <create|list|delete> …`. */
const runKeyCommand = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
): Effect.fn.Return<void, never, ApiKeys> {
  const command = parseCommand(args);
  if (command.kind === "invalid") return yield* fail(`${command.reason}\n\n${USAGE}`);
  const { action, name } = command;
  if (action === "list") {
    if (name !== undefined) return yield* fail(`list takes no arguments\n\n${USAGE}`);
    const all = yield* ApiKeys.use((keys) => keys.list);
    return yield* Console.log(all.length === 0 ? "No API keys." : formatKeys(all));
  }
  // `revoke` is gone, not an alias: a key is deleted now, and saying so avoids
  // the belief that a revoked key is still kept.
  if (action !== "create" && action !== "delete") {
    return yield* fail(`Unknown command: ${action}\n\n${USAGE}`);
  }
  if (name === undefined) return yield* fail(`${action} needs a key name\n\n${USAGE}`);
  const keys = yield* ApiKeys;

  if (action === "delete") {
    return Option.isSome(yield* keys.remove(name))
      ? yield* Console.log(`Deleted key "${name}". Its jobs carry on.`)
      : yield* fail(`No key is named "${name}".`);
  }
  if (!NAME.test(name)) return yield* fail(`Invalid key name: ${JSON.stringify(name)}\n\n${USAGE}`);
  return yield* keys.create(name).pipe(
    Effect.matchEffect({
      onFailure: (error) => fail(`A key named "${error.keyName}" already exists.`),
      onSuccess: ({ secret, key }) =>
        Console.error(`Created key "${key.name}". The secret is shown only now:`).pipe(
          Effect.andThen(Console.log(secret)),
        ),
    }),
  );
});

/** Admins as an aligned table. */
const formatAdmins = (all: ReadonlyArray<AdminInfo>): string =>
  formatTable([
    ["USERNAME", "CREATED", "PASSWORD SET"],
    ...all.map((admin) => [admin.username, admin.createdAt, admin.updatedAt]),
  ]);

/**
 * Runs `hoard admin <set|list|remove> …`.
 *
 * @param args - Arguments after `admin`.
 * @param readPassword - Asks for the password of `set`.
 */
const runAdminCommand = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  readPassword: PasswordReader,
): Effect.fn.Return<void, never, Admins> {
  const command = parseCommand(args);
  if (command.kind === "invalid") return yield* fail(`${command.reason}\n\n${USAGE}`);
  const { action, name } = command;
  const admins = yield* Admins;

  if (action === "list") {
    if (name !== undefined) return yield* fail(`list takes no arguments\n\n${USAGE}`);
    const all = yield* admins.list;
    return yield* Console.log(
      all.length === 0
        ? "No admins. Create one with: hoard admin set <username>"
        : formatAdmins(all),
    );
  }
  if (action !== "set" && action !== "remove") {
    return yield* fail(`Unknown command: ${action}\n\n${USAGE}`);
  }
  if (name === undefined) return yield* fail(`${action} needs a username\n\n${USAGE}`);

  if (action === "remove") {
    return yield* admins.remove(name).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          fail(
            error._tag === "LastAdmin"
              ? `"${name}" is the last admin; removing it would lock everyone out. Set another first.`
              : `No admin is named "${name}".`,
          ),
        onSuccess: () => Console.log(`Removed admin "${name}" and ended their sessions.`),
      }),
    );
  }
  if (usernameProblem(name) !== null) {
    return yield* fail(`Invalid username: ${JSON.stringify(name)}\n\n${USAGE}`);
  }
  const password = yield* Effect.result(readPassword);
  if (password._tag === "Failure") return yield* fail(password.failure);
  const problem = passwordProblem(password.success);
  if (problem !== null) return yield* fail(`${problem}.`);
  return yield* admins.set(name, password.success).pipe(
    Effect.matchEffect({
      onFailure: (error) => fail(`${error.reason}.`),
      onSuccess: (outcome) =>
        Console.log(
          outcome === "created"
            ? `Created admin "${name}". Sign in to the dashboard to make API keys.`
            : `Set a new password for "${name}" and ended their sessions. Their jobs carry on.`,
        ),
    }),
  );
});

/**
 * Runs `hoard key …` or `hoard admin …`.
 *
 * `key create` writes the secret alone to stdout and everything else to
 * stderr, so it can be captured by a script. A failure sets `process.exitCode`
 * to 1.
 *
 * @param args - Arguments after `hoard`, starting with `key` or `admin`.
 * @param databasePath - Printed to stderr: a command run from another folder
 * can reach another database than the server's.
 * @param readPassword - Asks for the password of `admin set`.
 */
export const runCommand = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  databasePath: string,
  readPassword: PasswordReader,
): Effect.fn.Return<void, never, ApiKeys | Admins> {
  const [group, ...rest] = args;
  if (group !== "key" && group !== "admin") {
    return yield* fail(`Unknown command: ${group ?? ""}\n\n${USAGE}`);
  }
  yield* Console.error(`Database: ${databasePath}`);
  return group === "key" ? yield* runKeyCommand(rest) : yield* runAdminCommand(rest, readPassword);
});
