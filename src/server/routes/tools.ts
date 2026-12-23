import { Tools } from "../ports/Tools.ts";
import type { Access } from "./access.ts";

/**
 * The programs Hoard runs, under `/api`, for the admin session only; a key gets 401.
 *
 * - `GET /api/tools`: each program's name, role, version, status and source,
 *   as read when the server started
 */
export const toolRoutes = (access: Access) =>
  access.guarded("admin").get("/tools", async ({ request, set, status }) => {
    const result = await access.authorize({ request, set }, "admin", () =>
      Tools.use((tools) => tools.list),
    );
    return result.ok ? result.value : status(result.code, result.body);
  });
