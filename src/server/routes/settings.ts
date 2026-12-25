import { Effect } from "effect";
import { t } from "elysia";

import { type AppliedSettings, SIMULTANEOUS, SPEED_LIMIT } from "../../domain/Settings.ts";
import { Jobs } from "../ports/Jobs.ts";
import { Settings } from "../ports/Settings.ts";
import type { Access } from "./access.ts";

/** The settings to change; one left out stays as it is. `null` turns the speed limit off. */
const settingsBody = t.Object({
  downloadSpeedLimit: t.Optional(
    t.Union([t.Null(), t.Integer({ minimum: SPEED_LIMIT.min, maximum: SPEED_LIMIT.max })]),
  ),
  simultaneousDownloads: t.Optional(
    t.Integer({ minimum: SIMULTANEOUS.min, maximum: SIMULTANEOUS.max }),
  ),
  sortIntoFolders: t.Optional(t.Boolean()),
});

/**
 * The server's settings under `/api`, for the admin session only; a key gets 401
 * before its body is read.
 *
 * - `GET /api/settings`: the settings now
 * - `PATCH /api/settings`: changes those sent and answers all of them; downloads
 *   take a new speed limit when they start or resume, and waiting ones start at
 *   once when more may run (a lower number stops none)
 * - `POST /api/settings/apply`: stops the running downloads and reschedules
 *   them, to continue from their partial files; answers `restarted`, how many
 *   were stopped and rescheduled, before aria2 has relaunched. Each takes the
 *   limit stored at the moment it starts (the last value read, logged, if the
 *   settings cannot be read then). One whose server cannot resume starts over
 *   from the first byte.
 */
export const settingsRoutes = (access: Access) =>
  access
    .guarded("admin")
    .get("/settings", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Settings.use((settings) => settings.get),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .patch(
      "/settings",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Settings.use((settings) => settings.set(body)).pipe(
            Effect.tap(() => Jobs.use((jobs) => jobs.settingsChanged)),
          ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: settingsBody },
    )
    .post("/settings/apply", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Jobs.use((jobs) => jobs.restartRunning("all")).pipe(
          Effect.map((restarted): AppliedSettings => ({ restarted })),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
