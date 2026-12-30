// The routes of the page "Finish the copy" (task 63490736); the page's logic is
// in server/office-copy-page.ts.

import { fail, noContent, ok, type RouteHandler } from "../executor";
import type { Identity } from "../../identity/index.ts";
import type { CopyPage, CopyPageViewer } from "../../office-copy-page.ts";

export function copySetupHandlers(deps: {
  page: () => CopyPage;
  /** The caller's member; null for a caller with none. */
  viewer(identity: Identity): CopyPageViewer | null;
}): Record<string, RouteHandler> {
  const noMember = () => fail(403, "forbidden", "This caller has no member.");
  return {
    "copySetup.get": async (ctx) => {
      const viewer = deps.viewer(ctx.identity);
      return viewer ? ok(await deps.page().read(viewer)) : noMember();
    },
    "copySetup.skip": async (ctx) => {
      const viewer = deps.viewer(ctx.identity);
      if (!viewer) return noMember();
      const { id } = (ctx.body ?? {}) as { id?: unknown };
      if (typeof id !== "string" || !id)
        return fail(400, "invalid_request", "The body must be {id}.");
      return (await deps.page().skip(viewer, id))
        ? noContent()
        : fail(404, "not_found", "There is no such row for you.");
    },
  };
}
