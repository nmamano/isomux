// The user32 calls the companion makes itself on Windows, where Cua Driver
// has no call for them: the open popup windows of an app (Chrome's
// saved-login list), and a window brought forward with the keyboard focus.
// Loaded only on Windows, through bun:ffi.

export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// One top-level window, as Windows describes it.
export interface TopWindow {
  window: number;
  pid: number;
  className: string;
  title: string;
  visible: boolean;
  // Kept by the compositor and not drawn: another virtual desktop, a
  // suspended app.
  cloaked: boolean;
  minimized: boolean;
  exStyle: number;
  // In physical pixels, without the shadow.
  rect: ScreenRect;
}

export interface DesktopCalls {
  // Every top-level window, front to back.
  topWindows(): TopWindow[];
  // SetWindowTextW. By its documentation it changes the caption of a
  // top-level window of another process too.
  setTitle(window: number, title: string): boolean;
  // The window that has the keyboard focus, 0 when none has.
  foreground(): number;
  // SetForegroundWindow, with this thread joined to the input of the thread
  // that has the foreground now. No key and no click. Windows can refuse:
  // read foreground() after it.
  setForeground(window: number): { joined: boolean; accepted: boolean };
  // Tells the programs that watch windows to look at this one again. Chrome
  // switches the pages of a covered window off, and Windows sends no event
  // when a window comes to the front without the focus. Changes nothing in
  // the window.
  announce(window: number): void;
  cursor(): { x: number; y: number } | null;
  // GetAncestor(GA_ROOTOWNER): the window that a popup belongs to. The window
  // itself when it has no owner, 0 when it is gone.
  rootOwner(window: number): number;
}

const WS_EX_TRANSPARENT = 0x20;
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_LAYERED = 0x80000;

const DESKTOP_CLASSES = new Set(["Progman", "WorkerW"]);
// Untitled windows of Windows itself that are no popup of an app. An agent
// can have a grant for Explorer.
const NO_POPUP_CLASSES = new Set([
  ...DESKTOP_CLASSES,
  "tooltips_class32",
  "Shell_TrayWnd",
  "Shell_SecondaryTrayWnd",
]);

// Cua Driver reads no window without a title, so a popup has this one during
// a read, and none again after it.
export const POPUP_TITLE = "Isomux popup";

const shows = (w: TopWindow) => w.visible && !w.cloaked && !w.minimized;

// An open popup or menu of an app: an untitled window that takes clicks.
export const isPopup = (w: TopWindow) =>
  shows(w) &&
  (w.title === "" || w.title === POPUP_TITLE) &&
  w.rect.right > w.rect.left &&
  w.rect.bottom > w.rect.top &&
  (w.exStyle & WS_EX_TRANSPARENT) === 0 &&
  !NO_POPUP_CLASSES.has(w.className);

export const inRect = (r: ScreenRect, p: { x: number; y: number }) =>
  p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;

export const sameRect = (a: ScreenRect, b: ScreenRect) =>
  a.left === b.left &&
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom;

// The open popups of the window's own process that are in front of it.
// windows: front to back.
export function popupsOver(windows: TopWindow[], window: number): TopWindow[] {
  const at = windows.findIndex((w) => w.window === window);
  return windows
    .slice(0, Math.max(0, at))
    .filter((w) => w.pid === windows[at].pid && isPopup(w));
}

// Whether the member can see the window: not when it does not show or the
// desktop is over it, "covered" when another window is over all of it.
// Overlays (tool windows, windows that clicks go through, layered windows)
// do not count: they can cover a whole screen and be see-through.
export function sightOf(
  windows: TopWindow[],
  window: number,
): "hidden" | "covered" | "in front" {
  const at = windows.findIndex((w) => w.window === window);
  if (at < 0 || !shows(windows[at])) return "hidden";
  const r = windows[at].rect;
  const over = windows
    .slice(0, at)
    .filter(
      (w) =>
        shows(w) &&
        w.rect.left <= r.left &&
        w.rect.top <= r.top &&
        w.rect.right >= r.right &&
        w.rect.bottom >= r.bottom,
    );
  if (over.some((w) => DESKTOP_CLASSES.has(w.className))) return "hidden";
  const overlay = WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_LAYERED;
  return over.some((w) => (w.exStyle & overlay) === 0) ? "covered" : "in front";
}

const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;
const GWL_EXSTYLE = -20;
const GA_ROOTOWNER = 3;
const WM_USER = 0x400;
const PM_NOREMOVE = 0;
// Chrome listens to this event from every process
// (native_window_occlusion_tracker_win.cc).
const EVENT_OBJECT_STATECHANGE = 0x800a;
const OBJID_WINDOW = 0;
const CHILDID_SELF = 0;
// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: every rectangle and the
// pointer in physical pixels, as Cua Driver gives them.
const PER_MONITOR_AWARE_V2 = -4n;

export function loadDesktop(): DesktopCalls {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only on Windows
  const ffi = require("bun:ffi") as typeof import("bun:ffi");
  const { dlopen, FFIType, JSCallback, ptr } = ffi;
  const user32 = dlopen("user32.dll", {
    EnumWindows: {
      args: [FFIType.function, FFIType.i64],
      returns: FFIType.i32,
    },
    IsWindow: { args: [FFIType.u64], returns: FFIType.i32 },
    IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
    IsIconic: { args: [FFIType.u64], returns: FFIType.i32 },
    GetAncestor: {
      args: [FFIType.u64, FFIType.u32],
      returns: FFIType.u64,
    },
    GetWindowThreadProcessId: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.u32,
    },
    GetClassNameW: {
      args: [FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    GetWindowTextW: {
      args: [FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    SetWindowTextW: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
    GetWindowLongPtrW: {
      args: [FFIType.u64, FFIType.i32],
      returns: FFIType.i64,
    },
    GetWindowRect: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
    GetForegroundWindow: { args: [], returns: FFIType.u64 },
    SetForegroundWindow: { args: [FFIType.u64], returns: FFIType.i32 },
    PeekMessageW: {
      args: [FFIType.ptr, FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32],
      returns: FFIType.i32,
    },
    AttachThreadInput: {
      args: [FFIType.u32, FFIType.u32, FFIType.i32],
      returns: FFIType.i32,
    },
    NotifyWinEvent: {
      args: [FFIType.u32, FFIType.u64, FFIType.i32, FFIType.i32],
      returns: FFIType.void,
    },
    GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
    SetThreadDpiAwarenessContext: {
      args: [FFIType.i64],
      returns: FFIType.i64,
    },
  }).symbols;
  const kernel32 = dlopen("kernel32.dll", {
    GetCurrentThreadId: { args: [], returns: FFIType.u32 },
  }).symbols;
  const dwmapi = dlopen("dwmapi.dll", {
    DwmGetWindowAttribute: {
      args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  }).symbols;
  user32.SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2);
  // AttachThreadInput fails for a thread with no message queue, and this
  // process has no window. A look for a message makes the queue; it removes
  // nothing.
  const message = new BigUint64Array(6);
  user32.PeekMessageW(ptr(message), 0n, WM_USER, WM_USER, PM_NOREMOVE);

  const text = new Uint16Array(512);
  const read = (length: number) =>
    String.fromCharCode(...text.subarray(0, Math.max(0, length)));
  const threadOf = (hwnd: bigint) => {
    const pid = new Uint32Array(1);
    const thread = user32.GetWindowThreadProcessId(hwnd, ptr(pid));
    return { thread, pid: pid[0] };
  };
  const rectOf = (hwnd: bigint): ScreenRect => {
    const r = new Int32Array(4);
    if (
      dwmapi.DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS,
        ptr(r),
        r.byteLength,
      ) !== 0
    )
      user32.GetWindowRect(hwnd, ptr(r));
    return { left: r[0], top: r[1], right: r[2], bottom: r[3] };
  };

  return {
    topWindows() {
      const handles: bigint[] = [];
      const each = new JSCallback(
        (hwnd: bigint | number) => {
          handles.push(BigInt(hwnd));
          return 1;
        },
        { args: [FFIType.u64, FFIType.i64], returns: FFIType.i32 },
      );
      try {
        if (each.ptr) user32.EnumWindows(each.ptr, 0n);
      } finally {
        each.close();
      }
      return handles.map((hwnd) => {
        const cloaked = new Uint32Array(1);
        dwmapi.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, ptr(cloaked), 4);
        return {
          window: Number(hwnd),
          pid: threadOf(hwnd).pid,
          className: read(user32.GetClassNameW(hwnd, ptr(text), text.length)),
          title: read(user32.GetWindowTextW(hwnd, ptr(text), text.length)),
          visible: user32.IsWindowVisible(hwnd) !== 0,
          cloaked: cloaked[0] !== 0,
          minimized: user32.IsIconic(hwnd) !== 0,
          exStyle: Number(user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)),
          rect: rectOf(hwnd),
        };
      });
    },
    setTitle(window, title) {
      const wide = new Uint16Array(title.length + 1);
      for (let i = 0; i < title.length; i++) wide[i] = title.charCodeAt(i);
      return user32.SetWindowTextW(BigInt(window), ptr(wide)) !== 0;
    },
    foreground: () => Number(user32.GetForegroundWindow()),
    setForeground(window) {
      const hwnd = BigInt(window);
      const front = BigInt(user32.GetForegroundWindow());
      if (front === hwnd) return { joined: false, accepted: true };
      if (!user32.IsWindow(hwnd)) return { joined: false, accepted: false };
      const me = kernel32.GetCurrentThreadId();
      const { thread } = front ? threadOf(front) : { thread: 0 };
      const joined =
        thread !== 0 &&
        thread !== me &&
        user32.AttachThreadInput(me, thread, 1) !== 0;
      try {
        return { joined, accepted: user32.SetForegroundWindow(hwnd) !== 0 };
      } finally {
        if (joined) user32.AttachThreadInput(me, thread, 0);
      }
    },
    announce: (window) =>
      void user32.NotifyWinEvent(
        EVENT_OBJECT_STATECHANGE,
        BigInt(window),
        OBJID_WINDOW,
        CHILDID_SELF,
      ),
    cursor() {
      const p = new Int32Array(2);
      return user32.GetCursorPos(ptr(p)) ? { x: p[0], y: p[1] } : null;
    },
    rootOwner: (window) =>
      Number(user32.GetAncestor(BigInt(window), GA_ROOTOWNER)),
  };
}
