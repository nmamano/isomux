// window -> its process -> its app, resolved on this computer before every
// action. Windows: GetWindowThreadProcessId on the HWND, the process image
// path, and the AppUserModelID. A packaged process has one from its package
// identity; a packaged app hosted by ApplicationFrameHost.exe carries it in
// the host window's property store. Any other window's AUMID is what the
// program set, so it is kept for the never list only (packaged: false).
// Linux (tests): the driver's list_windows pid and /proc/<pid>/exe.
import { readlinkSync } from "node:fs";
import type { AppIdentity } from "./grants";

export interface WindowResolver {
  resolveWindow(
    windowId: number,
    // popup: Mac only, found above the normal window layer.
  ): Promise<{ pid: number; identity: AppIdentity; popup?: true } | null>;
  // Windows only: brings the window to the front with no activation.
  raiseWindow?(windowId: number): Promise<boolean>;
}

type WindowRecord = {
  window_id: number;
  pid: number;
  app_name?: string;
  layer?: number;
  is_on_screen?: boolean;
};

// Mac: a popup window of an app (Chrome's saved-login list, a context menu)
// is above the normal window layer, and list_windows without a pid lists
// only layer-0 windows. The resolver then asks list_windows {pid} of each
// app with an on-screen window: each call has its own short limit, and the
// whole scan has a fixed budget whatever the number of apps.
export const POPUP_LIST_MS = 1000;
export const POPUP_SCAN_MS = 3000;

// A window of the asked pid's own list that is on screen above layer 0.
export const isPopupOf = (record: WindowRecord, pid: number) =>
  record.pid === pid &&
  typeof record.layer === "number" &&
  record.layer !== 0 &&
  record.is_on_screen === true;

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

export function createResolver(options: {
  platform: NodeJS.Platform;
  // Linux: the driver's list_windows. Windows: only for the app's display
  // name (the driver's app_name); the pid and app come from Windows itself.
  // Mac: with a pid, that pid's on-screen windows on every layer, within
  // timeoutMs.
  listWindows?: (pid?: number, timeoutMs?: number) => Promise<WindowRecord[]>;
  // Windows: installed apps, for the name of a packaged app. The driver
  // names its window after the host, ApplicationFrameHost.exe.
  listApps?: () => Promise<AppIdentity[]>;
  // Mac: a process's executable path (proc_pidpath), or null when it is
  // gone. Tests pass their own.
  pidPath?: (pid: number) => string | null;
  // Mac, tests only: POPUP_SCAN_MS.
  scanMs?: number;
}): WindowResolver {
  if (options.platform === "win32")
    return windowsResolver(options.listWindows, options.listApps);
  if (options.platform === "darwin")
    return macResolver(
      options.listWindows,
      options.pidPath ?? loadPidPath(),
      options.scanMs ?? POPUP_SCAN_MS,
    );
  return {
    async resolveWindow(windowId) {
      const records = (await options.listWindows?.()) ?? [];
      const record = records.find((r) => r.window_id === windowId);
      if (!record || !Number.isSafeInteger(record.pid) || record.pid <= 0)
        return null;
      let exePath: string;
      try {
        exePath = readlinkSync(`/proc/${record.pid}/exe`);
      } catch {
        return null;
      }
      const exeName = baseName(exePath).toLowerCase();
      return {
        pid: record.pid,
        identity: { exePath, exeName, name: baseName(exePath) },
      };
    },
  };
}

// Mac: the app a process belongs to is the innermost *.app folder around
// its executable ("/System/Applications/Messages.app"), or the executable
// itself when it is not in one.
export function appBundle(exePath: string): string {
  const parts = exePath.split("/");
  // The innermost folder named *.app with the executable inside it.
  for (let i = parts.length - 2; i > 0; i--)
    if (/\.app$/i.test(parts[i]) && parts[i].length > 4)
      return parts.slice(0, i + 1).join("/");
  return exePath;
}

// Mac: the driver's list_windows pid, its executable (proc_pidpath), and
// the app bundle around it. The display name is the driver's app_name. A
// window not in the layer-0 list is looked for as a popup of an app with an
// on-screen window (see POPUP_SCAN_MS); the pid whose own list holds it
// decides its app.
function macResolver(
  listWindows:
    ((pid?: number, timeoutMs?: number) => Promise<WindowRecord[]>) | undefined,
  pidPath: (pid: number) => string | null,
  scanMs: number,
): WindowResolver {
  // The pid each popup was last found under: asked first next time, so an
  // action on the same popup costs one call. A hint only: the answer always
  // comes from a fresh list.
  const popupPid = new Map<number, number>();
  const popupIn = async (
    pid: number,
    windowId: number,
  ): Promise<WindowRecord | undefined> => {
    const records = await listWindows!(pid, POPUP_LIST_MS);
    return records.find((r) => r.window_id === windowId && isPopupOf(r, pid));
  };
  // The first pid whose list holds the popup, or undefined when none does
  // within the budget. A failed or late pid counts as not holding it.
  const scan = (pids: number[], windowId: number) =>
    new Promise<WindowRecord | undefined>((resolve) => {
      let left = pids.length;
      if (left === 0) return resolve(undefined);
      const timer = setTimeout(() => resolve(undefined), scanMs);
      const done = (record: WindowRecord | undefined) => {
        left--;
        if (record || left === 0) {
          clearTimeout(timer);
          resolve(record);
        }
      };
      for (const pid of pids)
        popupIn(pid, windowId).then(done, () => done(undefined));
    });
  const findPopup = async (records: WindowRecord[], windowId: number) => {
    if (!listWindows) return undefined;
    const pids = [
      ...new Set(
        records
          .filter((r) => r.is_on_screen === true && Number.isSafeInteger(r.pid))
          .map((r) => r.pid),
      ),
    ];
    const hint = popupPid.get(windowId);
    if (hint !== undefined && pids.includes(hint)) {
      const found = await scan([hint], windowId);
      if (found) return found;
    }
    popupPid.delete(windowId);
    const found = await scan(
      pids.filter((pid) => pid !== hint),
      windowId,
    );
    if (found) popupPid.set(windowId, found.pid);
    return found;
  };
  return {
    async resolveWindow(windowId) {
      const records = (await listWindows?.()) ?? [];
      const ordinary = records.find((r) => r.window_id === windowId);
      const record = ordinary ?? (await findPopup(records, windowId));
      if (!record || !Number.isSafeInteger(record.pid) || record.pid <= 0)
        return null;
      const exe = pidPath(record.pid);
      if (!exe || !exe.startsWith("/")) return null;
      const path = appBundle(exe);
      const exeName = baseName(path).toLowerCase();
      const name =
        typeof record.app_name === "string" && record.app_name
          ? record.app_name.slice(0, 200)
          : baseName(path).replace(/\.app$/i, "");
      return {
        pid: record.pid,
        identity: { exePath: path, exeName, name },
        ...(ordinary ? {} : { popup: true as const }),
      };
    },
  };
}

// proc_pidpath from libproc, through bun:ffi. Loaded only on the Mac.
function loadPidPath(): (pid: number) => string | null {
  const { dlopen, FFIType, ptr } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only on the Mac
    require("bun:ffi") as typeof import("bun:ffi");
  const lib = dlopen("/usr/lib/libproc.dylib", {
    proc_pidpath: {
      args: [FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  });
  // PROC_PIDPATHINFO_MAXSIZE
  const buffer = new Uint8Array(4096);
  return (pid) => {
    const n = lib.symbols.proc_pidpath(pid, ptr(buffer), buffer.length);
    return n > 0 ? new TextDecoder().decode(buffer.subarray(0, n)) : null;
  };
}

// How long one list_windows answers display-name lookups. `apps` resolves
// every window, and each action resolves its window again.
const NAME_LIST_MS = 1000;
// Installed apps change rarely.
const APP_LIST_MS = 60_000;

// Windows through bun:ffi. Loaded only on Windows.
function windowsResolver(
  listWindows?: () => Promise<WindowRecord[]>,
  listApps?: () => Promise<AppIdentity[]>,
): WindowResolver {
  const win = loadWin32();
  let apps: { at: number; list: Promise<AppIdentity[]> } | null = null;
  // A packaged app's name from the installed apps, else its package name
  // ("Microsoft.WindowsCalculator"), never its host's.
  const packagedName = async (aumid: string) => {
    if (listApps && (!apps || Date.now() - apps.at > APP_LIST_MS))
      apps = { at: Date.now(), list: listApps().catch(() => []) };
    const lower = aumid.toLowerCase();
    const found = (await (apps?.list ?? Promise.resolve([]))).find(
      (app) => app.aumid?.toLowerCase() === lower,
    );
    return found?.name || aumid.split("_")[0];
  };
  let cached: { at: number; list: Promise<WindowRecord[]> } | null = null;
  const list = (fresh: boolean) => {
    if (!listWindows) return Promise.resolve([]);
    if (fresh || !cached || Date.now() - cached.at > NAME_LIST_MS)
      cached = { at: Date.now(), list: listWindows().catch(() => []) };
    return cached.list;
  };
  // The driver's name for a window. A window newer than the cached list
  // (one `open` just started) lists again once.
  // The driver lists no popup: it has the name of its process.
  const nameOf = async (windowId: number, pid: number) => {
    const find = (records: WindowRecord[]) =>
      records.find((r) => r.window_id === windowId)?.app_name;
    const before = cached;
    const records = list(false);
    const name = find(await records);
    const reused = before !== null && before.list === records;
    const latest = reused && name === undefined ? await list(true) : undefined;
    return (
      name ??
      find(latest ?? []) ??
      (latest ?? (await records)).find((r) => r.pid === pid)?.app_name
    );
  };
  return {
    raiseWindow: (windowId) => Promise.resolve(win.raise(windowId)),
    async resolveWindow(windowId) {
      const resolved = win.resolve(windowId);
      if (!resolved) return null;
      const name =
        resolved.packaged && resolved.aumid
          ? await packagedName(resolved.aumid)
          : await nameOf(windowId, resolved.pid);
      const exeName = baseName(resolved.exePath).toLowerCase();
      return {
        pid: resolved.pid,
        identity: {
          ...(resolved.aumid ? { aumid: resolved.aumid } : {}),
          packaged: resolved.packaged,
          exePath: resolved.exePath,
          exeName,
          name:
            (typeof name === "string" && name.trim().slice(0, 100)) ||
            baseName(resolved.exePath).replace(/\.exe$/i, ""),
        },
      };
    },
  };
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const VT_LPWSTR = 31;
const S_OK = 0;

// A GUID in its in-memory layout.
function guid(text: string): Uint8Array {
  const hex = text.replace(/[{}-]/g, "");
  const b = new Uint8Array(16);
  const view = new DataView(b.buffer);
  view.setUint32(0, parseInt(hex.slice(0, 8), 16), true);
  view.setUint16(4, parseInt(hex.slice(8, 12), 16), true);
  view.setUint16(6, parseInt(hex.slice(12, 16), 16), true);
  for (let i = 0; i < 8; i++)
    b[8 + i] = parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

// The Windows user32 calls that raise one window (task 0ecdd8dc).
export interface RaiseCalls {
  isIconic(): boolean;
  // ShowWindow(SW_SHOWNOACTIVATE): restores a minimized window, not active.
  showNoActivate(): void;
  // GetWindowLongPtrW(GWL_EXSTYLE).
  exStyle(): number;
  // SetWindowPos(HWND_TOPMOST or HWND_NOTOPMOST) with SWP_NOACTIVATE,
  // SWP_NOMOVE and SWP_NOSIZE. False when it failed.
  setPos(insertAfter: "topmost" | "notopmost"): boolean;
}

// Brings a window to the front of the normal windows without activating it:
// no keys, no clicks, the keyboard focus stays. False when Windows refused.
export function raiseWith(calls: RaiseCalls): boolean {
  if (calls.isIconic()) calls.showNoActivate();
  // Already above every normal window. Taking it out of the topmost band
  // would remove the app's own always-on-top flag.
  if (calls.exStyle() & WS_EX_TOPMOST) return true;
  // Into the topmost band and straight out again: to the top of the normal
  // windows, below the topmost ones (the grant prompt is one). Out again
  // also when going in failed, so no window stays topmost.
  const raised = calls.setPos("topmost");
  const back = calls.setPos("notopmost");
  return raised && back;
}

const WS_EX_TOPMOST = 0x8;
const GWL_EXSTYLE = -20;
const SW_SHOWNOACTIVATE = 4;
const SWP_NOSIZE = 0x1;
const SWP_NOMOVE = 0x2;
const SWP_NOACTIVATE = 0x10;
const HWND_TOPMOST = -1n;
const HWND_NOTOPMOST = -2n;

export function loadWin32(): {
  resolve(
    windowId: number,
  ): { pid: number; exePath: string; aumid?: string; packaged: boolean } | null;
  // The Windows system folder, from Windows (not from the environment).
  system32: string;
  // raiseWith on the window; false when it is not a window.
  raise(windowId: number): boolean;
} {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ffi = require("bun:ffi") as typeof import("bun:ffi");
  const { dlopen, FFIType, CFunction, read, ptr } = ffi;
  const user32 = dlopen("user32.dll", {
    IsWindow: { args: [FFIType.u64], returns: FFIType.i32 },
    GetWindowThreadProcessId: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.u32,
    },
    IsIconic: { args: [FFIType.u64], returns: FFIType.i32 },
    ShowWindow: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i32 },
    GetWindowLongPtrW: {
      args: [FFIType.u64, FFIType.i32],
      returns: FFIType.i64,
    },
    SetWindowPos: {
      args: [
        FFIType.u64,
        FFIType.i64,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.u32,
      ],
      returns: FFIType.i32,
    },
  }).symbols;
  const kernel32 = dlopen("kernel32.dll", {
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.ptr,
    },
    QueryFullProcessImageNameW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    GetApplicationUserModelId: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    GetSystemDirectoryW: {
      args: [FFIType.ptr, FFIType.u32],
      returns: FFIType.u32,
    },
  }).symbols;
  const shell32 = dlopen("shell32.dll", {
    SHGetPropertyStoreForWindow: {
      args: [FFIType.u64, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
  }).symbols;
  const ole32 = dlopen("ole32.dll", {
    PropVariantClear: { args: [FFIType.ptr], returns: FFIType.i32 },
    CoInitializeEx: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  }).symbols;
  ole32.CoInitializeEx(null, 2);

  const sysBuf = new Uint16Array(260);
  const sysLen = kernel32.GetSystemDirectoryW(ptr(sysBuf), sysBuf.length);
  if (sysLen === 0 || sysLen >= sysBuf.length)
    throw new Error("Windows did not say where its system folder is.");
  const system32 = String.fromCharCode(...sysBuf.subarray(0, sysLen));
  // Hosts the windows of packaged (UWP) apps; it sets their AUMID itself.
  const frameHost = (system32 + "\\ApplicationFrameHost.exe").toLowerCase();

  const IID_IPropertyStore = guid("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}");
  // PKEY_AppUserModel_ID: fmtid + pid 5.
  const PKEY_AUMID = new Uint8Array(20);
  PKEY_AUMID.set(guid("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}"), 0);
  new DataView(PKEY_AUMID.buffer).setUint32(16, 5, true);

  const utf16 = (buf: Uint16Array, length: number) =>
    String.fromCharCode(...buf.subarray(0, length));
  const wide = (address: number): string => {
    const chars: number[] = [];
    for (let i = 0; i < 1024; i++) {
      const c = read.u16(address, i * 2);
      if (c === 0) break;
      chars.push(c);
    }
    return String.fromCharCode(...chars);
  };

  // The AUMID a window carries in its property store, if any.
  function windowAumid(hwnd: bigint): string | undefined {
    const out = new BigUint64Array(1);
    const hr = shell32.SHGetPropertyStoreForWindow(
      hwnd,
      ptr(IID_IPropertyStore),
      ptr(out),
    );
    if (hr !== S_OK || out[0] === 0n) return undefined;
    const store = Number(out[0]);
    const vtbl = read.ptr(store, 0);
    type Native<A extends unknown[]> = ((...args: A) => number) & {
      close(): void;
    };
    const getValue = CFunction({
      ptr: read.ptr(vtbl, 5 * 8) as never,
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    }) as unknown as Native<[number, unknown, unknown]>;
    const release = CFunction({
      ptr: read.ptr(vtbl, 2 * 8) as never,
      args: [FFIType.ptr],
      returns: FFIType.u32,
    }) as unknown as Native<[number]>;
    const variant = new Uint8Array(24);
    try {
      if (getValue(store, ptr(PKEY_AUMID), ptr(variant)) !== S_OK)
        return undefined;
      const view = new DataView(variant.buffer);
      if (view.getUint16(0, true) !== VT_LPWSTR) return undefined;
      const text = Number(view.getBigUint64(8, true));
      const value = text ? wide(text) : "";
      return value || undefined;
    } finally {
      ole32.PropVariantClear(ptr(variant));
      release(store);
      getValue.close();
      release.close();
    }
  }

  return {
    system32,
    raise(windowId) {
      if (!Number.isSafeInteger(windowId) || windowId <= 0) return false;
      const hwnd = BigInt(windowId);
      if (!user32.IsWindow(hwnd)) return false;
      return raiseWith({
        isIconic: () => user32.IsIconic(hwnd) !== 0,
        showNoActivate: () => void user32.ShowWindow(hwnd, SW_SHOWNOACTIVATE),
        exStyle: () => Number(user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)),
        setPos: (insertAfter) =>
          user32.SetWindowPos(
            hwnd,
            insertAfter === "topmost" ? HWND_TOPMOST : HWND_NOTOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
          ) !== 0,
      });
    },
    resolve(windowId) {
      if (!Number.isSafeInteger(windowId) || windowId <= 0) return null;
      const hwnd = BigInt(windowId);
      if (!user32.IsWindow(hwnd)) return null;
      const pidOut = new Uint32Array(1);
      user32.GetWindowThreadProcessId(hwnd, ptr(pidOut));
      const pid = pidOut[0];
      if (!pid) return null;
      const handle = kernel32.OpenProcess(
        PROCESS_QUERY_LIMITED_INFORMATION,
        0,
        pid,
      );
      if (!handle) return null;
      try {
        const buf = new Uint16Array(32768);
        const size = new Uint32Array([buf.length]);
        if (
          !kernel32.QueryFullProcessImageNameW(handle, 0, ptr(buf), ptr(size))
        )
          return null;
        const exePath = utf16(buf, size[0]);
        if (!exePath) return null;
        // A packaged process: its package identity names the app, whatever
        // its windows claim.
        let aumid: string | undefined;
        const len = new Uint32Array([1024]);
        const id = new Uint16Array(1024);
        if (kernel32.GetApplicationUserModelId(handle, ptr(len), ptr(id)) === 0)
          aumid = utf16(id, Math.max(0, len[0] - 1)) || undefined;
        let packaged = aumid !== undefined;
        if (!aumid) {
          aumid = windowAumid(hwnd);
          packaged = aumid !== undefined && exePath.toLowerCase() === frameHost;
        }
        // The window must still be this process's: a handle reused in
        // between is refused.
        const again = new Uint32Array(1);
        user32.GetWindowThreadProcessId(hwnd, ptr(again));
        if (again[0] !== pid) return null;
        return { pid, exePath, ...(aumid ? { aumid } : {}), packaged };
      } finally {
        kernel32.CloseHandle(handle);
      }
    },
  };
}
