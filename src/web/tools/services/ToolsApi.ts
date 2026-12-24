import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type {
  EjsEngine,
  EjsSetting,
  ToolId,
  ToolInfo,
  ToolList,
  UpdatedTool,
} from "../../../domain/Tools.ts";
import { type Explain, request } from "../../shared/request.ts";

/** What a refused check, update or removal means: the server words most of them itself. */
const explainTool: Explain = ({ status, error, detail }) => {
  if (error === "ToolBusy") {
    return "Another check or update of this program is running. Try again when it is done.";
  }
  if (error === "ToolVersionChanged") {
    return "A newer release came out meanwhile. Check for updates again.";
  }
  return status === 422 || status === 502 ? detail : null;
};

/** What a refused EJS choice means. */
const explainEjs: Explain = ({ status }) =>
  status === 409 ? "Deno is not installed, or does not run. Install it first." : null;

/** The server's tools routes, for the signed-in admin. */
export class ToolsApi extends Context.Service<
  ToolsApi,
  {
    /** The programs Hoard runs, as the server last read them. */
    readonly list: Effect.Effect<ToolList, ApiError>;
    /** Asks GitHub for the program's newest release; the server keeps the answer 10 minutes. */
    check(id: ToolId): Effect.Effect<ToolInfo, ApiError>;
    /**
     * Installs the newest release, when it is still `version` (any, when
     * `null`); with `restartRunning`, restarts the running downloads after it.
     */
    update(
      id: ToolId,
      version: string | null,
      restartRunning: boolean,
    ): Effect.Effect<UpdatedTool, ApiError>;
    /** Uses the image's copy again; removes Deno. */
    removeUpdate(id: ToolId): Effect.Effect<ToolInfo, ApiError>;
    /** The runtime yt-dlp runs YouTube's challenge code in. */
    readonly ejs: Effect.Effect<EjsSetting, ApiError>;
    setEjs(engine: EjsEngine): Effect.Effect<EjsSetting, ApiError>;
  }
>()("hoard/web/ToolsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    ToolsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.tools.get()),
        check: (id) => request(() => client.api.tools({ id }).check.post(), explainTool),
        update: (id, version, restartRunning) =>
          request(
            () =>
              client.api
                .tools({ id })
                .update.post(version === null ? { restartRunning } : { version, restartRunning }),
            explainTool,
          ),
        removeUpdate: (id) =>
          request(() => client.api.tools({ id }).override.delete(), explainTool),
        ejs: request(() => client.api.tools.ejs.get()),
        setEjs: (engine) => request(() => client.api.tools.ejs.put({ engine }), explainEjs),
      };
    }),
  );
}
