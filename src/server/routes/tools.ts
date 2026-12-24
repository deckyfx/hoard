import { Effect, Schema } from "effect";
import { t } from "elysia";

import { ToolId, ToolNotFound, type UpdatedTool } from "../../domain/Tools.ts";
import { Jobs } from "../ports/Jobs.ts";
import { Tools } from "../ports/Tools.ts";
import type { Access } from "./access.ts";

const decodeId = Schema.decodeUnknownOption(ToolId);

/**
 * The tool a path names, or {@link ToolNotFound}. Read by hand after the
 * caller is checked, as a params schema would answer 422 to a request without a caller.
 */
const toolOf = (id: string): Effect.Effect<ToolId, ToolNotFound> =>
  Effect.fromOption(decodeId(id)).pipe(Effect.mapError(() => new ToolNotFound({ id })));

const updateBody = t.Object({
  /** The version the admin confirmed; refused with 409 when the newest is now another. */
  version: t.Optional(t.String({ pattern: "^[\\w.+-]{1,100}$" })),
  /** Restart the running yt-dlp downloads once the update is in use, so they take it at once. */
  restartRunning: t.Optional(t.Boolean()),
});

const ejsBody = t.Object({ engine: t.Union([t.Literal("quickjs"), t.Literal("deno")]) });

/**
 * The programs Hoard runs, under `/api`, for the admin session only; a key gets 401.
 *
 * - `GET /api/tools`: each program's name, role, version, status, source and
 *   the last check for updates
 * - `POST /api/tools/:id/check`: asks GitHub for the newest release (kept 10
 *   minutes); 422 when the program is not updated from here, 409 while
 *   another action on it runs, 502 when GitHub cannot be asked
 * - `POST /api/tools/:id/update` `{version?, restartRunning?}`: installs the
 *   newest release (installs Deno the first time) and answers the program and
 *   how many running yt-dlp downloads were restarted (aria2 uses none of these); 409 also when `version` is no
 *   longer the newest, 502 when the download fails, does not match its
 *   checksum or does not run
 * - `DELETE /api/tools/:id/override`: uses the image's copy again (removes Deno)
 * - `GET /api/tools/ejs`, `PUT /api/tools/ejs` `{engine}`: the runtime yt-dlp
 *   runs YouTube's challenge code in; 409 for Deno while it is not installed or does not run
 */
export const toolRoutes = (access: Access) =>
  access
    .guarded("admin")
    .get("/tools", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Tools.use((tools) => tools.list),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/tools/ejs", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Tools.use((tools) => tools.ejs),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .put(
      "/tools/ejs",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Tools.use((tools) => tools.setEjs(body.engine)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: ejsBody },
    )
    .post("/tools/:id/check", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        toolOf(params.id).pipe(Effect.flatMap((id) => Tools.use((tools) => tools.check(id)))),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post(
      "/tools/:id/update",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Effect.gen(function* () {
            const id = yield* toolOf(params.id);
            const tool = yield* Tools.use((tools) => tools.update(id, body.version));
            const restarted =
              body.restartRunning === true
                ? yield* Jobs.use((jobs) => jobs.restartRunning("ytdlp"))
                : 0;
            const updated: UpdatedTool = { tool, restarted };
            return updated;
          }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: updateBody },
    )
    .delete("/tools/:id/override", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        toolOf(params.id).pipe(
          Effect.flatMap((id) => Tools.use((tools) => tools.removeUpdate(id))),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
