import { Effect } from "effect";
import { t } from "elysia";

import { Plugins } from "../ports/Plugins.ts";
import type { Access } from "./access.ts";

const previewBody = t.Object({ address: t.String({ maxLength: 500 }) });
const installBody = t.Object({
  source: t.String({ maxLength: 250 }),
  tag: t.String({ maxLength: 100 }),
  digest: t.String({ maxLength: 64 }),
});
const enabledBody = t.Object({ enabled: t.Boolean() });

/**
 * `GET /api/plugins/sites` answers the hosts plugins in use are for, to any
 * caller: the browser extension looks for them on a page it sends.
 */
export const pluginSitesRoute = (access: Access) =>
  access.guarded().get("/plugins/sites", async ({ request, set, status }) => {
    const result = await access.authorize({ request, set }, "caller", () =>
      Plugins.use((plugins) => plugins.sites),
    );
    return result.ok ? result.value : status(result.code, result.body);
  });

/**
 * The site plugins, under `/api`, for the admin session only; a key gets 401.
 *
 * - `GET /api/plugins`: those installed
 * - `GET /api/plugins/market`: the curated list, as last read
 * - `POST /api/plugins/market/refresh`: the curated list, read again now
 * - `POST /api/plugins/preview` `{address}`: what a repository's release is;
 *   runs and keeps nothing
 * - `POST /api/plugins` `{source, tag, digest}`: installs that release, or updates to
 *   it, when it is still what the preview with that digest showed
 * - `PATCH /api/plugins/:id` `{enabled}`: uses it, or stops using it
 * - `POST /api/plugins/:id/previous`: swaps it with the version before it
 * - `DELETE /api/plugins/:id`: deletes it
 *
 * 404 for no such plugin, 409 while another change runs, 422 for something
 * that is not a plugin Hoard takes, 502 when GitHub cannot be asked or the
 * files cannot be stored.
 */
export const pluginRoutes = (access: Access) =>
  access
    .guarded("admin")
    .get("/plugins", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Plugins.use((plugins) => plugins.list),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/plugins/market", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Plugins.use((plugins) => plugins.market()),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post("/plugins/market/refresh", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Plugins.use((plugins) => plugins.market(true)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post(
      "/plugins/preview",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Plugins.use((plugins) => plugins.preview(body.address)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: previewBody },
    )
    .post(
      "/plugins",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Plugins.use((plugins) => plugins.install(body.source, body.tag, body.digest)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: installBody },
    )
    .patch(
      "/plugins/:id",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "admin", () =>
          Plugins.use((plugins) => plugins.setEnabled(params.id, body.enabled)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: enabledBody },
    )
    .post("/plugins/:id/previous", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Plugins.use((plugins) => plugins.goBack(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .delete("/plugins/:id", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        Plugins.use((plugins) => plugins.remove(params.id)).pipe(
          Effect.as({ removed: true } as const),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
