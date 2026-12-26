// The demo's apps.
import { demoAppFixtures } from "../demo-app.ts";
import type { AppWire } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import { demoAgentLive, type DemoCall, NO_ROUTE, users } from "./state.ts";

// The demo apps and their pages are defined in ui/demo-app.ts. This copy
// drops each page and is the one the verbs below change.
// The demo member manages both apps, as an owner does on a real office.
export const demoApps: (AppWire & { canManage: true })[] = demoAppFixtures.map(
  ({ page: _page, ...app }) => ({ ...app, canManage: true }),
);

function demoAppLog(app: Pick<AppWire, "port">): string[] {
  return [
    `Listening on http://0.0.0.0:${app.port}`,
    "GET / 200 3ms",
    "GET /health 200 2ms",
  ];
}

// An app as the client sees it. The fixture names the owner "demo-user"; the
// demo's Maya gets a generated id at boot, and the client matches by id (the
// secrets apps checklist).
function demoAppWire(app: AppWire): AppWire {
  const maya = users.get("maya");
  return maya && app.userId === "demo-user" ? { ...app, userId: maya.id } : app;
}

// Mutate one app and push the same delta the real server would.
function demoAppSet(name: string, patch: Partial<AppWire>): AppWire {
  const i = demoApps.findIndex((a) => a.name === name);
  if (i === -1) throw new ApiError(404, "not_found", "No such app.");
  demoApps[i] = { ...demoApps[i], ...patch };
  const wire = demoAppWire(demoApps[i]);
  shimEmit({ type: "app_upserted", app: wire });
  return wire;
}

export function appRoutes(call: DemoCall): unknown {
  const { method, pathname, route } = call;
  switch (route) {
    // apps.list - the Apps tab fetches on open and polls while it is open.
    case "GET /api/apps":
      // The embed leaves out the apps of the agents it leaves out.
      return demoApps
        .filter(
          (app) =>
            !app.createdByAgentId ||
            demoAgentLive({ agentId: app.createdByAgentId }),
        )
        .map(demoAppWire);
  }
  // apps.logs / apps.{start,stop,restart,archive,unarchive,publish,unpublish} / apps.delete - the name is a path
  // param, so these match by pattern like the cronjob run routes.
  const appLogsMatch = pathname.match(/^\/api\/apps\/([^/]+)\/logs$/);
  if (appLogsMatch && method === "GET") {
    const name = decodeURIComponent(appLogsMatch[1]);
    const app = demoApps.find((a) => a.name === name);
    if (!app) throw new ApiError(404, "not_found", "No such app.");
    return {
      name,
      lines: demoAppLog(app),
    };
  }
  const appVerbMatch = pathname.match(
    /^\/api\/apps\/([^/]+)\/(start|stop|restart|archive|unarchive|publish|unpublish)$/,
  );
  if (appVerbMatch && method === "POST") {
    const name = decodeURIComponent(appVerbMatch[1]);
    const verb = appVerbMatch[2];
    if (verb === "archive" || verb === "unarchive") {
      return demoAppSet(name, { archived: verb === "archive" || undefined });
    }
    if (verb === "publish" || verb === "unpublish") {
      const on = verb === "publish" || undefined;
      return demoAppSet(name, { public: on, sandboxed: on });
    }
    // Starting an app takes it out of the archive, as on the real server.
    return demoAppSet(name, {
      state: verb === "stop" ? "stopped" : "running",
      ...(verb === "stop" ? {} : { restartCount: 0, archived: undefined }),
    });
  }
  const appMatch = pathname.match(/^\/api\/apps\/([^/]+)$/);
  if (appMatch && method === "DELETE") {
    const name = decodeURIComponent(appMatch[1]);
    const i = demoApps.findIndex((a) => a.name === name);
    if (i === -1) throw new ApiError(404, "not_found", "No such app.");
    demoApps.splice(i, 1);
    shimEmit({ type: "app_deleted", name });
    return undefined;
  }
  return NO_ROUTE;
}
