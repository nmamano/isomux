// The apps of this computer that an agent may know of (`apps`), with the
// windows of those the member allowed, and the app of a window.
import type { ComputerApp } from "../shared/computer-protocol";
import { isWindow } from "./fields";
import {
  type AppIdentity,
  appKey,
  type AppList,
  decide,
  type GrantStore,
  neverGrantable,
} from "./grants";
import { isPopupOf, POPUP_LIST_MS, POPUP_SCAN_MS } from "./identity";
import type { ToolResult } from "./mcp";
import { type DesktopCalls, isPopup, type TopWindow } from "./windows-desktop";

// An installed app from the driver's list_apps record. Cua Driver on
// Windows: a packaged app is kind "uwp" with launch_path
// "shell:appsFolder\<AUMID>"; a desktop app is kind "desktop" with its exe
// path in bundle_id (its launch_path can carry arguments). An aumid or path
// field is read too.
export function installedIdentity(
  raw: Record<string, unknown>,
): AppIdentity | null {
  const name = typeof raw.name === "string" ? raw.name.slice(0, 200) : "";
  const fromShell =
    typeof raw.launch_path === "string"
      ? /^shell:appsfolder\\([^\\\s]+![^\\\s]+)$/i.exec(raw.launch_path)?.[1]
      : undefined;
  // PackageFamilyName!AppId: the driver starts it as a packaged app, and its
  // windows resolve to the same packaged AUMID.
  const aumid =
    typeof raw.aumid === "string" && raw.aumid.includes("!")
      ? raw.aumid
      : fromShell;
  let path =
    typeof raw.path === "string"
      ? raw.path
      : raw.kind === "desktop" && typeof raw.bundle_id === "string"
        ? raw.bundle_id
        : "";
  // Cua Driver on the Mac: bundle_id is a bundle id, not a path, and
  // launch_path is the app bundle ("/System/Applications/Messages.app").
  const macBundle =
    typeof raw.launch_path === "string" && /^\/.*\.app$/i.test(raw.launch_path)
      ? raw.launch_path
      : undefined;
  let absolute = /^([a-zA-Z]:\\|\/)/.test(path);
  if (!aumid && !absolute && macBundle) {
    path = macBundle;
    absolute = true;
  }
  if (!aumid && !absolute) return null;
  return {
    ...(aumid ? { aumid, packaged: true } : {}),
    exePath: absolute ? path : "",
    exeName: absolute ? path.split(/[\\/]/).pop()!.toLowerCase() : "",
    name: name || path || aumid!,
  };
}

// The id `apps` gives an app and `open` takes: a packaged app's AUMID, else
// its exe path (an AUMID a desktop window set names nothing open can start).
export const appId = (identity: AppIdentity) =>
  identity.packaged && identity.aumid ? identity.aumid : identity.exePath;

// Of CoreDeps (core.ts), what the list needs.
interface AppListDeps {
  platform?: NodeJS.Platform;
  driver: {
    call(
      name: string,
      args: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<ToolResult>;
  };
  resolveWindow(
    windowId: number,
  ): Promise<{ pid: number; identity: AppIdentity } | null>;
  ownProcess(pid: number): boolean;
  grants: Pick<GrantStore, "grants">;
}

export function createAppList({
  deps,
  never,
  desktop,
  openWindows,
}: {
  deps: AppListDeps;
  never: AppList;
  desktop: DesktopCalls | undefined;
  openWindows: () => TopWindow[];
}) {
  // Mac: the popups of allowed apps (Chrome's saved-login list, a context
  // menu) are above layer 0, so the list with no pid leaves them out. One
  // short read per pid, all within POPUP_SCAN_MS; a failed or late read
  // drops only that pid's popups.
  async function addPopups(pids: Map<number, ComputerApp>): Promise<void> {
    const reads = [...pids].map(async ([pid, app]) => {
      const result = await deps.driver.call(
        "list_windows",
        { pid, on_screen_only: true },
        POPUP_LIST_MS,
      );
      if (result.isError || !Array.isArray(result.structured?.windows)) return;
      return { app, pid, records: result.structured.windows as unknown[] };
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, POPUP_SCAN_MS);
    });
    const answered: Awaited<(typeof reads)[number]>[] = [];
    await Promise.race([
      Promise.all(
        reads.map((read) =>
          read.then(
            (answer) => void answered.push(answer),
            () => {},
          ),
        ),
      ),
      late,
    ]);
    clearTimeout(timer);
    for (const answer of answered) {
      if (!answer) continue;
      const { app, pid, records } = answer;
      for (const raw of records) {
        const r = raw as Record<string, unknown>;
        if (
          !isWindow(r.window_id) ||
          !isPopupOf(r as Parameters<typeof isPopupOf>[0], pid) ||
          app.windows!.some((w) => w.window === r.window_id)
        )
          continue;
        app.windows!.push({
          window: r.window_id,
          title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
        });
      }
    }
  }

  // The process and app of a window that agents may know of. Null when it
  // cannot be resolved, is the companion's own, or its app is never usable.
  async function windowApp(window: unknown) {
    if (!isWindow(window)) return null;
    const resolved = await deps.resolveWindow(window).catch(() => null);
    return !resolved ||
      deps.ownProcess(resolved.pid) ||
      neverGrantable(resolved.identity, never)
      ? null
      : resolved;
  }

  // Windows: the driver lists no untitled window. A popup counts for its own
  // app, which must be allowed too: apps can share a process.
  async function addWindowsPopups(
    pids: Map<number, ComputerApp>,
    allowed: (identity: AppIdentity) => ComputerApp | undefined,
  ): Promise<void> {
    for (const popup of openWindows()) {
      if (!pids.has(popup.pid) || !isPopup(popup)) continue;
      const resolved = await windowApp(popup.window);
      const app = resolved && allowed(resolved.identity);
      if (app?.windows?.every((w) => w.window !== popup.window))
        app.windows.push({ window: popup.window, title: "" });
    }
  }

  async function apps(): Promise<ComputerApp[]> {
    const grants = deps.grants.grants();
    const byKey = new Map<string, ComputerApp>();
    // Each pid with a window of an allowed app, and its app.
    const allowedPids = new Map<number, ComputerApp>();
    const listed = await deps.driver.call("list_windows", {});
    const records = Array.isArray(listed.structured?.windows)
      ? (listed.structured.windows as Record<string, unknown>[])
      : [];
    for (const r of records) {
      if (!isWindow(r.window_id)) continue;
      const resolved = await windowApp(r.window_id);
      if (!resolved) continue;
      const identity = resolved.identity;
      const key = appKey(identity);
      const allowed = decide(identity, grants, never) === "allowed";
      let app = byKey.get(key);
      if (!app) {
        app = {
          app: appId(identity),
          name: identity.name || identity.exeName,
          running: true,
          allowed,
          ...(allowed ? { windows: [] } : {}),
        };
        byKey.set(key, app);
      }
      if (allowed) {
        app.windows!.push({
          window: r.window_id,
          title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
        });
        allowedPids.set(resolved.pid, app);
      }
    }
    if (deps.platform === "darwin") await addPopups(allowedPids);
    if (desktop)
      await addWindowsPopups(allowedPids, (identity) =>
        decide(identity, grants, never) === "allowed"
          ? byKey.get(appKey(identity))
          : undefined,
      );
    // Installed apps that are not running, when the driver lists them.
    try {
      const installed = await deps.driver.call("list_apps", {});
      const list = installed.structured?.apps;
      for (const raw of Array.isArray(list)
        ? (list as Record<string, unknown>[])
        : []) {
        const identity = installedIdentity(raw);
        if (!identity || neverGrantable(identity, never)) continue;
        const key = appKey(identity);
        if (byKey.has(key)) continue;
        byKey.set(key, {
          app: appId(identity),
          name: identity.name,
          running: false,
          allowed: decide(identity, grants, never) === "allowed",
        });
      }
    } catch {
      // The running apps are enough.
    }
    return [...byKey.values()];
  }

  return { apps, windowApp };
}
