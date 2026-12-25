/**
 * The Tools page's Commands: checking for updates, updating (or installing
 * Deno), going back to the image's copy, and the EJS choice. Each refetches
 * the list, so every card shows the server's state.
 */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { EjsEngine, ToolId } from "../../domain/Tools.ts";
import { ToolsMessage } from "./components/model.ts";
import { GetEjs } from "./queries/GetEjs.ts";
import { ListTools } from "./queries/ListTools.ts";
import { ToolsApi } from "./services/ToolsApi.ts";

/** Asks the server to check GitHub for the program's newest release. */
export class CheckTool extends Command.Service<CheckTool>()("tools/CheckTool", {
  args: { id: ToolId },
  success: ToolsMessage,
  invalidates: () => [ListTools],
}) {
  /** Runs through {@link ToolsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ToolsApi;
      return ({ id }) =>
        api.check(id).pipe(
          Effect.match({
            onSuccess: (tool) => ToolsMessage.SucceededCheck({ tool }),
            onFailure: ({ status, reason }) => ToolsMessage.FailedCheck({ id, status, reason }),
          }),
        );
    }),
  );
}

/** Installs the program's newest release, when it is still the one confirmed. */
export class UpdateTool extends Command.Service<UpdateTool>()("tools/UpdateTool", {
  args: { id: ToolId, version: Schema.NullOr(Schema.String), restartRunning: Schema.Boolean },
  success: ToolsMessage,
  invalidates: () => [ListTools, GetEjs],
}) {
  /** Runs through {@link ToolsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ToolsApi;
      return ({ id, version, restartRunning }) =>
        api.update(id, version, restartRunning).pipe(
          Effect.match({
            onSuccess: (updated) => ToolsMessage.SucceededUpdate({ id, updated }),
            onFailure: ({ status, reason }) => ToolsMessage.FailedUpdate({ id, status, reason }),
          }),
        );
    }),
  );
}

/** Uses the image's copy again, or removes Deno (which puts EJS back on QuickJS-NG). */
export class RemoveUpdate extends Command.Service<RemoveUpdate>()("tools/RemoveUpdate", {
  args: { id: ToolId },
  success: ToolsMessage,
  invalidates: () => [ListTools, GetEjs],
}) {
  /** Runs through {@link ToolsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ToolsApi;
      return ({ id }) =>
        api.removeUpdate(id).pipe(
          Effect.match({
            onSuccess: (tool) => ToolsMessage.SucceededRemoveUpdate({ tool }),
            onFailure: ({ status, reason }) =>
              ToolsMessage.FailedRemoveUpdate({ id, status, reason }),
          }),
        );
    }),
  );
}

/** Saves the EJS runtime. */
export class SaveEjs extends Command.Service<SaveEjs>()("tools/SaveEjs", {
  args: { engine: EjsEngine },
  success: ToolsMessage,
  invalidates: () => [GetEjs],
}) {
  /** Runs through {@link ToolsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ToolsApi;
      return ({ engine }) =>
        api.setEjs(engine).pipe(
          Effect.match({
            onSuccess: (setting) => ToolsMessage.SucceededSaveEjs({ setting }),
            onFailure: ({ status, reason }) => ToolsMessage.FailedSaveEjs({ status, reason }),
          }),
        );
    }),
  );
}

/** Asks for the saved EJS choice again, after it could not be read. */
export class RecheckEjs extends Command.Service<RecheckEjs>()("tools/RecheckEjs", {
  invalidates: () => [GetEjs],
}) {
  /** Nothing to run: the invalidation is the work. */
  static readonly layer = this.toLayer(() => Effect.void);
}
