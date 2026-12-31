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

// One key press: a character, or a named key of parseKeys (keys.ts) with its
// modifiers (ctrl, alt, shift), pressed in their order and released in the
// other one.
export type KeyStroke =
  { text: string } | { key: string; modifiers?: string[] };

// One KEYBDINPUT. A character has vk 0 and one UTF-16 unit in scan.
export interface KeyEvent {
  vk: number;
  scan: number;
  flags: number;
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
  // Whether Ctrl, Alt, Shift or a Windows key is down now: it would join the
  // keys sent.
  modifierHeld(): boolean;
  // Real key presses, in one SendInput call: they go to the window that has
  // the keyboard focus, whatever it is. False when Windows took only a part
  // of them or none; the keys that were still down are then released.
  sendKeys(strokes: KeyStroke[]): boolean;
}

const KEYEVENTF_EXTENDEDKEY = 0x1;
const KEYEVENTF_KEYUP = 0x2;
const KEYEVENTF_UNICODE = 0x4;

const VK_SHIFT = 0x10;
const VK_CONTROL = 0x11;
const VK_MENU = 0x12;
const VK_LWIN = 0x5b;
const VK_RWIN = 0x5c;

const VIRTUAL_KEYS: Record<string, number> = {
  shift: VK_SHIFT,
  ctrl: VK_CONTROL,
  alt: VK_MENU,
  tab: 0x09,
  return: 0x0d,
  escape: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  delete: 0x2e,
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0x70 + i]),
  ),
};
// Without the flag these are keys of the number pad, and with Num Lock on
// Windows drops a Shift that is held with them.
const EXTENDED_KEYS = new Set([
  "pageup",
  "pagedown",
  "end",
  "home",
  "left",
  "up",
  "right",
  "down",
  "delete",
]);

// The key events of the strokes, in order. scanOf: the scan code of a virtual
// key.
export function keyEvents(
  strokes: KeyStroke[],
  scanOf: (vk: number) => number,
): KeyEvent[] {
  const event = (key: string, up: boolean): KeyEvent => {
    // A letter or a digit is its own virtual key.
    const vk = VIRTUAL_KEYS[key] ?? key.toUpperCase().charCodeAt(0);
    return {
      vk,
      scan: scanOf(vk),
      flags:
        (EXTENDED_KEYS.has(key) ? KEYEVENTF_EXTENDEDKEY : 0) |
        (up ? KEYEVENTF_KEYUP : 0),
    };
  };
  return strokes.flatMap((stroke) => {
    if ("text" in stroke)
      return stroke.text.split("").flatMap((unit) => {
        const scan = unit.charCodeAt(0);
        return [
          { vk: 0, scan, flags: KEYEVENTF_UNICODE },
          { vk: 0, scan, flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP },
        ];
      });
    const keys = [...(stroke.modifiers ?? []), stroke.key];
    return [
      ...keys.map((key) => event(key, false)),
      ...keys.reverse().map((key) => event(key, true)),
    ];
  });
}

// The key-ups of the keys that are down after the first `sent` events, last
// pressed first.
export function releaseEvents(events: KeyEvent[], sent: number): KeyEvent[] {
  const down: KeyEvent[] = [];
  for (const event of events.slice(0, sent)) {
    if ((event.flags & KEYEVENTF_KEYUP) === 0) down.push(event);
    else
      down.splice(
        down.findLastIndex((d) => d.vk === event.vk && d.scan === event.scan),
        1,
      );
  }
  return down
    .reverse()
    .map((event) => ({ ...event, flags: event.flags | KEYEVENTF_KEYUP }));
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

// A window of Chrome, another Chromium browser or an Electron app, by the
// driver's own rule (hybrid_chromium.rs). There it sends a click by element to
// a point; in others it can press the element with no point.
export const isChromiumWindow = (w: TopWindow) =>
  /^(Chrome_WidgetWin_|CefBrowser|Chrome_RenderWidgetHostHWND$)/.test(
    w.className,
  );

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
const MAPVK_VK_TO_VSC = 0;
const INPUT_KEYBOARD = 1;
// sizeof(INPUT) in a 64-bit program.
const INPUT_BYTES = 40;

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
    GetAsyncKeyState: { args: [FFIType.i32], returns: FFIType.i16 },
    MapVirtualKeyW: {
      args: [FFIType.u32, FFIType.u32],
      returns: FFIType.u32,
    },
    SendInput: {
      args: [FFIType.u32, FFIType.ptr, FFIType.i32],
      returns: FFIType.u32,
    },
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
  // How many of the events Windows took.
  const sendInput = (events: KeyEvent[]): number => {
    if (!events.length) return 0;
    const inputs = new DataView(new ArrayBuffer(events.length * INPUT_BYTES));
    events.forEach(({ vk, scan, flags }, i) => {
      const at = i * INPUT_BYTES;
      inputs.setUint32(at, INPUT_KEYBOARD, true);
      // The KEYBDINPUT.
      inputs.setUint16(at + 8, vk, true);
      inputs.setUint16(at + 10, scan, true);
      inputs.setUint32(at + 12, flags, true);
    });
    return user32.SendInput(events.length, ptr(inputs), INPUT_BYTES);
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
    // The high bit: the key is down now.
    modifierHeld: () =>
      [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN].some(
        (vk) => (user32.GetAsyncKeyState(vk) & 0x8000) !== 0,
      ),
    sendKeys(strokes) {
      const events = keyEvents(strokes, (vk) =>
        user32.MapVirtualKeyW(vk, MAPVK_VK_TO_VSC),
      );
      const sent = sendInput(events);
      if (sent === events.length) return true;
      sendInput(releaseEvents(events, sent));
      return false;
    },
  };
}
