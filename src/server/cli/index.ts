import { parseArgs } from "node:util";

import { Console, Effect, Schema } from "effect";

import { type ApiKeyInfo, Scope } from "../../domain/ApiKey.ts";
import { ApiKeys } from "../ports/ApiKeys.ts";

/** Letters, digits, `.`, `_` and `-`, so a name is safe to print and type. */
const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const USAGE = `Usage:
  hoard key create <name> --scope <scope> [--scope <scope> …]
  hoard key list
  hoard key revoke <name>

Scopes: ${Scope.literals.join(", ")}
Names: letters, digits, ".", "_" and "-", at most 64 characters.`;

/** A parsed `key` command. */
type KeyCommand =
  | { readonly kind: "create"; readonly name: string; readonly scopes: ReadonlyArray<Scope> }
  | { readonly kind: "list" }
  | { readonly kind: "revoke"; readonly name: string }
  | { readonly kind: "invalid"; readonly reason: string };

/** A command that could not be understood. */
const invalid = (reason: string): KeyCommand => ({ kind: "invalid", reason });

/** Reads the arguments after `key`. */
const parseKeyCommand = (args: ReadonlyArray<string>): KeyCommand => {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: { scope: { type: "string", multiple: true } },
      allowPositionals: true,
    });
  } catch (error) {
    return invalid(error instanceof Error ? error.message : String(error));
  }

  const [action, name, ...rest] = parsed.positionals;
  const scopes = parsed.values.scope ?? [];

  if (rest.length > 0) return invalid(`Unexpected argument: ${rest[0]}`);
  if (action === "list") {
    return name === undefined && scopes.length === 0
      ? { kind: "list" }
      : invalid("list takes no arguments");
  }
  if (action !== "create" && action !== "revoke") {
    return invalid(action === undefined ? "Missing command" : `Unknown command: ${action}`);
  }
  if (name === undefined) return invalid(`${action} needs a key name`);
  if (action === "revoke") {
    return scopes.length === 0 ? { kind: "revoke", name } : invalid("revoke takes no --scope");
  }
  if (!KEY_NAME.test(name)) return invalid(`Invalid key name: ${JSON.stringify(name)}`);

  const known = scopes.filter(Schema.is(Scope));
  if (known.length !== scopes.length) {
    return invalid(`Unknown scope: ${scopes.find((scope) => !Schema.is(Scope)(scope))}`);
  }
  if (known.length === 0) return invalid("create needs at least one --scope");
  return { kind: "create", name, scopes: known };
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

/** Keys as an aligned table. */
const formatKeys = (keys: ReadonlyArray<ApiKeyInfo>): string => {
  const rows = [
    ["NAME", "SCOPES", "CREATED", "REVOKED"],
    ...keys.map((key) => [key.name, key.scopes.join(","), key.createdAt, key.revokedAt ?? "-"]),
  ];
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

/**
 * Runs `hoard key <create|list|revoke> …`.
 *
 * `create` writes the secret alone to stdout and everything else to stderr, so
 * it can be captured by a script. A failure sets `process.exitCode` to 1.
 *
 * @param args - Arguments after `key`.
 * @param databasePath - Printed to stderr: a command run from another folder
 * can reach another database than the server's.
 */
export const runKeyCommand = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  databasePath: string,
): Effect.fn.Return<void, never, ApiKeys> {
  const command = parseKeyCommand(args);
  if (command.kind === "invalid") return yield* fail(`${command.reason}\n\n${USAGE}`);

  const keys = yield* ApiKeys;
  yield* Console.error(`Database: ${databasePath}`);

  switch (command.kind) {
    case "create":
      return yield* keys.create(command.name, command.scopes).pipe(
        Effect.matchEffect({
          onFailure: (error) => fail(`A key named "${error.keyName}" already exists.`),
          onSuccess: ({ secret, info }) =>
            Console.error(
              `Created key "${info.name}" (${info.scopes.join(", ")}). The secret is shown only now:`,
            ).pipe(Effect.andThen(Console.log(secret))),
        }),
      );
    case "list": {
      const all = yield* keys.list;
      return yield* Console.log(all.length === 0 ? "No API keys." : formatKeys(all));
    }
    case "revoke":
      return (yield* keys.revoke(command.name))
        ? yield* Console.log(`Revoked key "${command.name}".`)
        : yield* fail(`No active key is named "${command.name}".`);
  }
});
