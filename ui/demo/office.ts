// The demo office's own settings, its address, update, move and floors.
import type {
  OfficeSettingsReq,
  OfficeSettingsRes,
  AccessSettings,
  EnterpriseViewRes,
  FloorNameRes,
} from "../../shared/contract-shapes.ts";
import type { Floor } from "../../shared/floors.ts";
import type { UpdateStatusWire } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import { demoApps } from "./apps.ts";
import {
  type DemoCall,
  demoInstructions,
  demoInstructionsPut,
  emitEvents,
  NO_ROUTE,
  state,
  users,
} from "./state.ts";

// Why the demo office cannot take a move in, counted as the real server's
// check counts them (server/office-move-in.ts checkMoveInFresh): the lobby
// Receptionist is a seed, every other agent was made here.
function demoNotFreshReasons(): { kind: string; count: number }[] {
  const made = state
    .getAllAgents()
    .filter((a) => a.name !== "Receptionist").length;
  return [
    ...(users.size !== 1
      ? [{ kind: "users", count: Math.max(1, users.size - 1) }]
      : []),
    ...(made > 0 ? [{ kind: "agents", count: made }] : []),
    ...(demoApps.length > 0 ? [{ kind: "apps", count: demoApps.length }] : []),
    ...(state.tasks.length > 0
      ? [{ kind: "tasks", count: state.tasks.length }]
      : []),
  ];
}
// The owner's office switches (GET/PUT /api/office/settings), with the
// values a real office starts with. The Office and Audit log panes draw a
// switch only for a field the server sends.
export const demoOfficeSwitches: Required<
  Omit<OfficeSettingsRes, "name" | "version">
> = {
  memberUsageCap: false,
  memberUsageShare: 80,
  recordTerminals: false,
  providerFallback: false,
  processIsolation: true,
  processIsolationStatus: "on",
  claudeIsomuxLabel: false,
  limitResume: true,
};

// The demo binds loopback-only and has no external-access policy to read.
export const demoOfficeAccess: AccessSettings = {
  externalAccess: false,
  publicOrigin: null,
  hosted: false,
  boundLoopback: true,
};

// The demo office has no Enterprise Contract section (as on Hosted).
export const demoEnterpriseView: EnterpriseViewRes = {
  available: false,
  enabled: false,
  locked: false,
  connected: null,
  problem: null,
};

// The loading check (scripts/loading-check.mjs) gives the elevator floors:
// with floors on, the demo has two floors with fixed ids, reset at each call.
export function setDemoFloors(on: boolean): void {
  const at = Date.now();
  demoFloors = on
    ? [
        {
          id: "demo-floor-design",
          url: "https://design.example.com",
          name: "Design studio",
          addedAt: at,
        },
        {
          id: "demo-floor-ops",
          url: "https://ops.example.com",
          name: "Ops",
          addedAt: at,
        },
      ]
    : null;
}
export let demoFloors: Floor[] | null = null;

export function officeRoutes(call: DemoCall): unknown {
  const { method, path, pathname, route, body } = call;
  // The demo is one office with no server to reach another, so its elevator
  // has no floors and every address answers as unreachable. With the loading
  // check's floors (setDemoFloors), those floors answer their names.
  if (route === "GET /api/floors") return { floors: demoFloors ?? [] };
  if (route === "GET /api/floors/name") {
    const url = new URLSearchParams(path.split("?")[1] ?? "").get("url");
    const floor = demoFloors?.find((f) => f.url === url);
    if (floor) return { name: floor.name } satisfies FloorNameRes;
  }
  if (route === "POST /api/floors" || route === "GET /api/floors/name")
    throw new ApiError(422, "office_unreachable", "office unreachable");
  if (method === "DELETE" && pathname.startsWith("/api/floors/")) {
    const id = decodeURIComponent(pathname.slice("/api/floors/".length));
    const rest = demoFloors?.filter((f) => f.id !== id);
    if (!demoFloors || !rest || rest.length === demoFloors.length)
      throw new ApiError(404, "floor_not_found", "no such floor");
    demoFloors = rest;
    shimEmit({ type: "floors_updated", floors: rest });
    return undefined;
  }
  switch (route) {
    case "GET /api/office/access":
      return demoOfficeAccess;
    case "PUT /api/office/access":
      // No-op in the demo (no bind/origin policy to persist).
      return { signInUrl: null, restartRequired: false };
    // office.{read,set}Instructions - the office pane's text.
    case "GET /api/office/instructions":
      return demoInstructions(state.office.prompt);
    case "PUT /api/office/instructions":
      return demoInstructionsPut(body, state.office.prompt, (text) => {
        emitEvents(
          state.setOfficeSettings(
            text,
            state.office.envFile,
            state.office.name,
          ),
        );
        return state.office.prompt;
      });
    // office.getSettings - the settings modal reads the optimistic-concurrency
    // version on open (production requires it back on the PUT). The demo is
    // single-writer so conflicts can't happen: serve a fixed token and let the
    // PUT below ignore it.
    case "GET /api/office/settings":
      return {
        name: state.office.name,
        version: "demo-version",
        ...demoOfficeSwitches,
      };
    // Settings > Move office (task 78733adf): the demo office has no move
    // and is not new, so the pane shows its two cards with nothing to run.
    // The demo office is no copy.
    case "GET /api/copy-setup":
      return { rows: [], members: [], setAside: [], cut: [] };
    case "GET /api/office/move":
      return { state: "none" };
    case "GET /api/office/move-in":
      return {
        phase: "none",
        blocker: {
          code: "office_not_fresh",
          message: "This office already has agents of its own.",
          extra: { reasons: demoNotFreshReasons() },
        },
      };
    case "POST /api/office/move/code":
      throw new ApiError(
        403,
        "demo",
        "The demo office cannot move. Install Isomux to move an office.",
      );
    // office.updateInfo
    case "GET /api/office/update":
      return {
        managed: false,
        serviceKind: null,
        busyAgents: 0,
        status: demoUpdateStatus,
        ownFiles: null,
      };
    // office.checkForRelease
    case "POST /api/office/update/check":
      demoUpdateStatus = { ...demoUpdateStatus, checkedAt: Date.now() };
      shimEmit({ type: "update_status", ...demoUpdateStatus });
      return { status: demoUpdateStatus };
    // office.enterprise.get
    case "GET /api/office/enterprise":
      return demoEnterpriseView;
    // office.setSettings - set + broadcast office_settings_updated; no body
    // (204-like). Mirrors the retired update_office_settings handleCommand:
    // name === undefined preserves the current name (a stale tab), else it sets
    // or clears. The demo has no env validation, so every save succeeds (the
    // version guard is production-only; the demo ignores b.version).
    case "PUT /api/office/settings": {
      const b = (body ?? {}) as OfficeSettingsReq;
      const name =
        b.name === undefined
          ? state.office.name
          : b.name && b.name.trim()
            ? b.name.trim()
            : null;
      emitEvents(
        state.setOfficeSettings(
          state.office.prompt,
          state.office.envFile,
          name,
        ),
      );
      // Omitted preserves, as on the real server.
      for (const key of [
        "memberUsageCap",
        "memberUsageShare",
        "recordTerminals",
        "providerFallback",
        "processIsolation",
        "claudeIsomuxLabel",
        "limitResume",
      ] as const) {
        if (b[key] !== undefined)
          (demoOfficeSwitches as Record<typeof key, boolean | number>)[key] =
            b[key];
      }
      if (b.processIsolation !== undefined)
        demoOfficeSwitches.processIsolationStatus = b.processIsolation
          ? "on"
          : "turned_off";
      return undefined;
    }
  }
  return NO_ROUTE;
}

// The demo office runs its latest release, and a check finds nothing newer.
const demoRelease = "v2026.12.1";
export let demoUpdateStatus: UpdateStatusWire = {
  mode: "release",
  updateAvailable: false,
  current: { release: demoRelease, version: demoRelease },
  latest: { tag: demoRelease, publishedAt: null, url: null },
  securityUpdate: null,
  apply: { kind: "host" },
  checkedAt: Date.now() - 12 * 60_000,
};
