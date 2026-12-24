import { Effect } from "effect";
import { t } from "elysia";

import { type AppliedSettings, SPEED_LIMIT } from "../../domain/Settings.ts";
import { Jobs } from "../ports/Jobs.ts";
import { Settings } from "../ports/Settings.ts";
import type { Access } from "./access.ts";

/** The whole settings object: every field must be sent, `null` turns a limit off. */
const settingsBody = t.Object({
  downloadSpeedLimit: t.Union([
    t.Null(),
    t.Integer({ minimum: SPEED_LIMIT.min, maximum: SPEED_LIMIT.max }),
  ]),
});

/**
 * The server's settings under `/api`, for the admin session only; a key gets 401
 * before its body is read.
 *
 * - `GET /api/settings`: the settings now
 * - `PUT /api/settings`: replaces them; downloads take a new speed limit when
 *   they start or resume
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
    .put(
      "/settings",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Settings.use((settings) => settings.set(body)),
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
