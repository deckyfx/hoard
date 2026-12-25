import { t } from "elysia";

import { CAPTURE_LIMITS } from "../../domain/Capture.ts";
import { Settings } from "../ports/Settings.ts";
import type { Access } from "./access.ts";

const list = t.Array(t.String({ maxLength: 1000 }), { maxItems: CAPTURE_LIMITS.entries });

/** The rules as sent. Only the outer bounds: `captureProblem` says what is wrong inside them. */
const rulesBody = t.Object({
  fileTypes: list,
  mimeTypes: list,
  minimumKB: t.Integer({ minimum: 0, maximum: CAPTURE_LIMITS.minimumKB }),
  neverSites: list,
  pageSites: list,
});

/** `GET /api/capture` answers what extensions take over from the browser, to any caller: they copy it. */
export const captureReadRoute = (access: Access) =>
  access.guarded().get("/capture", async ({ request, set, status }) => {
    const result = await access.authorize({ request, set }, "caller", () =>
      Settings.use((settings) => settings.captureRules),
    );
    return result.ok ? result.value : status(result.code, result.body);
  });

/**
 * `PUT /api/capture` replaces the rules and answers them as kept, for the
 * admin session only; 422 `CaptureRulesRefused` says what is wrong with them.
 */
export const captureRoutes = (access: Access) =>
  access.guarded("admin").put(
    "/capture",
    async ({ request, set, body, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Settings.use((settings) => settings.setCaptureRules(body)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    },
    { body: rulesBody },
  );
