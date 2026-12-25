// Where do Cua Driver's element frames and Chrome's page disagree on Windows,
// and does an element click then hit the wrong place? (task 28f4fdd8)
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-frames-check.ts --outfile windows-frames-check.exe
// Run it in the member's interactive session (not Session 0):
//   windows-frames-check.exe prepare <folder>
//     downloads both driver versions into the folder; shows nothing.
//   windows-frames-check.exe run <folder> <driver version> <log file> <set>
//     one set of cases: bar-second, tabs-second, tabs-main, windows or
//     bar-main. It stops after RUN_MS. Exit 0: every step ran, whatever the
//     frames were; the log's summary has the results.
//   windows-frames-check.exe <log file>
//     the set tabs-companion: several tabs, read and clicked through the
//     companion's own code (windows-tabs-steps.ts), with the companion's
//     driver version, which it downloads before anything shows. It stops
//     after TABS_RUN_MS. Exit 0: every step PASS; 1: a FAIL or an error; 3: a
//     step gave NO VERDICT, because the window was not in its state.
//
// It uses only its own things: a Chrome with a new temporary profile, a page
// on localhost and its own driver. It never touches the member's Chrome and
// presses no key. Its clicks are posted to its own window: the pointer does
// not move. Its window goes on top of the member's, and Chrome takes the
// keyboard focus for a moment when it opens a window or a tab: hands off the
// keyboard and the mouse during a set. The focus goes back each time to the
// window that had it just before.
//
// At most 4 new Chrome profiles in 10 minutes on a real Windows account (a bar
// set makes two, each other set one): a new profile probably makes Chrome try
// the account with an empty password (password_manager_util_win.cc), and
// Windows locks the account after some wrong ones. It happened after 12.
//
// The page has four buttons of one plain colour each, so the screenshot shows
// where they are with no accessibility tree, and it reports each press with
// its own idea of its place on the screen.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import type { ComputerResult } from "../../shared/computer-protocol";
import { createCore } from "../core";
import {
  CUA_DRIVER_VERSION,
  DRIVER_ENV,
  DRIVER_MCP_ARGS,
  disableDriverUpdateCheck,
} from "../driver";
import { appKey, GrantStore } from "../grants";
import { createResolver, loadWin32 } from "../identity";
import { McpClient, type ToolResult } from "../mcp";
import { loadDesktop as loadCompanionDesktop } from "../windows-desktop";
import { POWERSHELL } from "../windows-system";
import { tabsSteps, type StepResult } from "./windows-tabs-steps";

// The Windows zips and their SHA-256 in each release's SHA256SUMS.
const DRIVERS: Record<string, string> = {
  "0.68.0": "44704faba1e013e3859c8c11500e77d3303950c32634fd8980473516e5ba69ea",
  "0.85.0": "6451f99e8b09de726c38bde5b7bf9def1e25d785f370dcdaad3c1452a96bd051",
};
const SETS = [
  "bar-second",
  "tabs-second",
  "tabs-main",
  "windows",
  "bar-main",
] as const;
type DriverSet = (typeof SETS)[number];
type CaseSet = DriverSet | "tabs-companion";
const TITLE = "Isomux frames check";
// For one set.
const RUN_MS = 75_000;
const TABS_RUN_MS = 150_000;
// Whoever starts the program waits a limited time for it.
const DOWNLOAD_MS = 100_000;
const CLEANUP_MS = 15_000;
// chrome/app/chrome_command_ids.h: a new tab beside this one (split view).
const IDC_NEW_SPLIT_TAB = 34057;
// The most the frame and the picture may differ, in screenshot pixels: both
// are rounded, and the picture is scaled down.
const TOLERANCE = 3;
const COLOUR_TOLERANCE = 30;

const COLOURS = {
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  magenta: [255, 0, 255],
} as const;
type Name = keyof typeof COLOURS;
const NAMES = Object.keys(COLOURS) as Name[];

type Box = { x: number; y: number; w: number; h: number };
type Row = {
  element_index?: number;
  element_token?: string;
  role: string;
  label?: string;
  value?: string;
  depth?: number;
  in_web_content?: boolean;
  frame?: Box;
  screenshot_frame?: Box;
};
type Press = {
  page: string;
  on: string;
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
  windowX: number;
  windowY: number;
  scale: number;
};

const started = Date.now();
let logFile: string | undefined;
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}`;
  console.log(text);
  if (logFile) appendFileSync(logFile, text + "\r\n");
};
const sleep = (ms: number) => Bun.sleep(ms);
const box = (b: Box | undefined) =>
  b ? `${b.x},${b.y} ${b.w}x${b.h}` : "none";
const rowsOf = (r: ToolResult, key: "elements" | "observations") =>
  (Array.isArray(r.structured?.[key]) ? r.structured[key] : []) as Row[];

async function prepare(folder: string, versions = Object.keys(DRIVERS)) {
  mkdirSync(folder, { recursive: true });
  for (const version of versions) {
    const sha256 = DRIVERS[version];
    if (!sha256) throw new Error(`no SHA-256 for driver ${version}`);
    const target = join(folder, version);
    if (existsSync(join(target, "cua-driver.exe"))) continue;
    const url = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/cua-driver-rs-${version}-windows-x86_64-binary.zip`;
    const answer = await fetch(url, {
      signal: AbortSignal.timeout(DOWNLOAD_MS),
    });
    if (!answer.ok) throw new Error(`${version}: HTTP ${answer.status}`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new Error(`${version}: the download has another SHA-256`);
    const zip = join(folder, `${version}.zip`);
    writeFileSync(zip, bytes);
    const unpack = Bun.spawn(
      [
        POWERSHELL(),
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Expand-Archive -LiteralPath $env:ISOMUX_ARCHIVE -DestinationPath $env:ISOMUX_TARGET -Force",
      ],
      {
        env: { ...process.env, ISOMUX_ARCHIVE: zip, ISOMUX_TARGET: target },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      },
    );
    if ((await unpack.exited) !== 0)
      throw new Error(`${version}: the zip could not be unpacked`);
    rmSync(zip, { force: true });
    say(`driver ${version} ready`);
  }
}

// The user32 calls of this check, every rectangle in physical pixels.
function loadDesktop() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only on Windows
  const ffi = require("bun:ffi") as typeof import("bun:ffi");
  const { dlopen, FFIType, JSCallback, ptr, toArrayBuffer } = ffi;
  const { u64, i64, u32, i32 } = FFIType;
  const user32 = dlopen("user32.dll", {
    EnumWindows: { args: [FFIType.function, i64], returns: i32 },
    EnumChildWindows: { args: [u64, FFIType.function, i64], returns: i32 },
    EnumDisplayMonitors: {
      args: [u64, u64, FFIType.function, i64],
      returns: i32,
    },
    GetAncestor: { args: [u64, u32], returns: u64 },
    IsWindow: { args: [u64], returns: i32 },
    IsWindowVisible: { args: [u64], returns: i32 },
    IsZoomed: { args: [u64], returns: i32 },
    GetDpiForWindow: { args: [u64], returns: u32 },
    GetWindowThreadProcessId: { args: [u64, FFIType.ptr], returns: u32 },
    GetClassNameW: { args: [u64, FFIType.ptr, i32], returns: i32 },
    GetWindowTextW: { args: [u64, FFIType.ptr, i32], returns: i32 },
    GetWindowRect: { args: [u64, FFIType.ptr], returns: i32 },
    ShowWindow: { args: [u64, i32], returns: i32 },
    SetWindowPos: {
      args: [u64, i64, i32, i32, i32, i32, u32],
      returns: i32,
    },
    PostMessageW: { args: [u64, u32, u64, i64], returns: i32 },
    // A POINT by value: x in the low half, y in the high half.
    WindowFromPoint: { args: [i64], returns: u64 },
    GetForegroundWindow: { args: [], returns: u64 },
    SetForegroundWindow: { args: [u64], returns: i32 },
    AttachThreadInput: { args: [u32, u32, i32], returns: i32 },
    SetThreadDpiAwarenessContext: { args: [i64], returns: i64 },
  }).symbols;
  const kernel32 = dlopen("kernel32.dll", {
    GetCurrentThreadId: { args: [], returns: u32 },
  }).symbols;
  const dwmapi = dlopen("dwmapi.dll", {
    DwmGetWindowAttribute: {
      args: [u64, u32, FFIType.ptr, u32],
      returns: i32,
    },
  }).symbols;
  const shcore = dlopen("shcore.dll", {
    GetDpiForMonitor: {
      args: [u64, i32, FFIType.ptr, FFIType.ptr],
      returns: i32,
    },
  }).symbols;
  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
  user32.SetThreadDpiAwarenessContext(-4n);
  const SW_SHOWNOACTIVATE = 4;
  const SW_MAXIMIZE = 3;
  const SWP_NOZORDER = 0x4;
  const SWP_NOACTIVATE = 0x10;
  const WM_COMMAND = 0x111;
  const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
  const GA_PARENT = 1;
  const GA_ROOT = 2;

  const text = new Uint16Array(512);
  const read = (n: number) =>
    String.fromCharCode(...text.subarray(0, Math.max(0, n)));
  const boxOf = (r: Int32Array): Box => ({
    x: r[0],
    y: r[1],
    w: r[2] - r[0],
    h: r[3] - r[1],
  });
  const threadOf = (hwnd: bigint) => {
    const pid = new Uint32Array(1);
    const thread = user32.GetWindowThreadProcessId(hwnd, ptr(pid));
    return { thread, pid: pid[0] };
  };
  const rect = (window: number): Box => {
    const r = new Int32Array(4);
    user32.GetWindowRect(BigInt(window), ptr(r));
    return boxOf(r);
  };
  const className = (window: number) =>
    read(user32.GetClassNameW(BigInt(window), ptr(text), text.length));
  const collect = (each: (callback: bigint | number) => void): number[] => {
    const found: number[] = [];
    const callback = new JSCallback(
      (hwnd: bigint | number) => {
        found.push(Number(hwnd));
        return 1;
      },
      { args: [u64, i64], returns: i32 },
    );
    try {
      if (callback.ptr) each(callback.ptr);
    } finally {
      callback.close();
    }
    return found;
  };
  const foreground = () => Number(user32.GetForegroundWindow());
  return {
    rect,
    foreground,
    pidOf: (window: number) => threadOf(BigInt(window)).pid,
    // Without the shadow and the hidden edges of a maximized window.
    visibleRect(window: number): Box {
      const r = new Int32Array(4);
      return dwmapi.DwmGetWindowAttribute(
        BigInt(window),
        DWMWA_EXTENDED_FRAME_BOUNDS,
        ptr(r),
        r.byteLength,
      ) === 0
        ? boxOf(r)
        : rect(window);
    },
    // The top-level window that shows at a point.
    rootAt(x: number, y: number) {
      const point = (BigInt(y) << 32n) | BigInt.asUintN(32, BigInt(x));
      const at = user32.WindowFromPoint(BigInt.asIntN(64, point));
      return Number(user32.GetAncestor(at, GA_ROOT));
    },
    monitors() {
      const found: { rect: Box; dpi: number }[] = [];
      const callback = new JSCallback(
        (monitor: bigint | number, _dc: bigint | number, at: number) => {
          const r = new Int32Array(toArrayBuffer(at, 0, 16).slice(0));
          const x = new Uint32Array(1);
          const y = new Uint32Array(1);
          shcore.GetDpiForMonitor(BigInt(monitor), 0, ptr(x), ptr(y));
          found.push({ rect: boxOf(r), dpi: x[0] });
          return 1;
        },
        { args: [u64, u64, FFIType.ptr, i64], returns: i32 },
      );
      try {
        if (callback.ptr) user32.EnumDisplayMonitors(0n, 0n, callback.ptr, 0n);
      } finally {
        callback.close();
      }
      return found;
    },
    // The visible titled windows of one process.
    windowsOf(pid: number) {
      return collect((c) => user32.EnumWindows(c, 0n))
        .filter(
          (w) =>
            user32.IsWindowVisible(BigInt(w)) !== 0 &&
            threadOf(BigInt(w)).pid === pid,
        )
        .map((window) => ({
          window,
          title: read(
            user32.GetWindowTextW(BigInt(window), ptr(text), text.length),
          ),
        }))
        .filter((w) => w.title !== "");
    },
    children(window: number) {
      return collect((c) => user32.EnumChildWindows(BigInt(window), c, 0n)).map(
        (child) => ({
          child,
          className: className(child),
          parent: Number(user32.GetAncestor(BigInt(child), GA_PARENT)),
          visible: user32.IsWindowVisible(BigInt(child)) !== 0,
          rect: rect(child),
        }),
      );
    },
    facts: (window: number) => ({
      dpi: user32.GetDpiForWindow(BigInt(window)),
      maximized: user32.IsZoomed(BigInt(window)) !== 0,
    }),
    place(window: number, b: Box) {
      user32.ShowWindow(BigInt(window), SW_SHOWNOACTIVATE);
      user32.SetWindowPos(
        BigInt(window),
        0n,
        b.x,
        b.y,
        b.w,
        b.h,
        SWP_NOZORDER | SWP_NOACTIVATE,
      );
    },
    maximize: (window: number) =>
      user32.ShowWindow(BigInt(window), SW_MAXIMIZE),
    command: (window: number, id: number) =>
      user32.PostMessageW(BigInt(window), WM_COMMAND, BigInt(id), 0n) !== 0,
    // The focus goes back only when our own Chrome has it.
    giveBack(prior: number, pid: number) {
      const now = foreground();
      if (!prior || now === prior || !user32.IsWindow(BigInt(prior))) return;
      const { thread, pid: owner } = threadOf(BigInt(now));
      if (owner !== pid) return;
      const me = kernel32.GetCurrentThreadId();
      const joined =
        thread !== 0 && user32.AttachThreadInput(me, thread, 1) !== 0;
      try {
        user32.SetForegroundWindow(BigInt(prior));
      } finally {
        if (joined) user32.AttachThreadInput(me, thread, 0);
      }
    },
  };
}

// The place of each coloured button in an 8-bit RGB or RGBA PNG.
export function colourBoxes(png: string): Partial<Record<Name, Box>> {
  const buf = Buffer.from(png, "base64");
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bpp = buf[25] === 6 ? 4 : buf[25] === 2 ? 3 : 0;
  if (buf[24] !== 8 || !bpp || buf[28] !== 0)
    throw new Error("an unexpected PNG format");
  const parts: Buffer[] = [];
  for (let pos = 8; pos + 12 <= buf.length;) {
    const length = buf.readUInt32BE(pos);
    if (buf.toString("latin1", pos + 4, pos + 8) === "IDAT")
      parts.push(buf.subarray(pos + 8, pos + 8 + length));
    pos += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * bpp;
  let above = new Uint8Array(stride);
  const found: Partial<
    Record<Name, { l: number; t: number; r: number; b: number }>
  > = {};
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const filter = raw[at];
    const line = new Uint8Array(raw.subarray(at + 1, at + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = above[i];
      const c = i >= bpp ? above[i - bpp] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = (line[i] + add) & 255;
    }
    for (let x = 0; x < width; x++) {
      const i = x * bpp;
      for (const name of NAMES) {
        const [r, g, b] = COLOURS[name];
        // Near enough for a display's colour profile, far from the colours
        // of Chrome's own icons.
        if (
          Math.abs(line[i] - r) > COLOUR_TOLERANCE ||
          Math.abs(line[i + 1] - g) > COLOUR_TOLERANCE ||
          Math.abs(line[i + 2] - b) > COLOUR_TOLERANCE
        )
          continue;
        const f = (found[name] ??= { l: x, t: y, r: x, b: y });
        f.l = Math.min(f.l, x);
        f.r = Math.max(f.r, x);
        f.b = y;
      }
    }
    above = line;
  }
  return Object.fromEntries(
    Object.entries(found).map(([name, f]) => [
      name,
      { x: f.l, y: f.t, w: f.r - f.l + 1, h: f.b - f.t + 1 },
    ]),
  );
}

const pageHtml = (
  page: string,
) => `<!doctype html><title>${TITLE} ${page}</title>
<style>body{margin:0;font:16px sans-serif;background:#fff}
button{position:absolute;width:160px;height:40px;border:0;padding:0;border-radius:0}</style>
<button id="red" aria-label="red ${page}" style="left:40px;top:40px;background:#f00"></button>
<button id="green" aria-label="green ${page}" style="left:240px;top:120px;background:#0f0"></button>
<button id="blue" aria-label="blue ${page}" style="left:40px;top:200px;background:#00f"></button>
<button id="magenta" aria-label="magenta ${page}" style="left:240px;top:280px;background:#f0f"></button>
<select id="select" aria-label="choice ${page}" style="position:absolute;left:40px;top:340px"><option>First</option><option>Second</option></select>
<input id="text" aria-label="text ${page}" style="position:absolute;left:180px;top:340px;width:120px">
<input id="slider" type="range" min="0" max="100" value="0" aria-label="slider ${page}" style="position:absolute;left:40px;top:390px;width:300px;margin:0">
<p style="position:absolute;left:40px;top:430px">The Isomux check uses this window. It closes by itself.</p>
${page === "long" ? Array.from({ length: 300 }, (_, i) => `<button aria-label="row${i} long" style="height:18px;left:40px;top:${480 + i * 20}px"></button>`).join("") : ""}
<script>
const send = (path, body) => fetch(path, { method: "POST", body: JSON.stringify(body) });
addEventListener("mousedown", (e) => send("/press", { page: ${JSON.stringify(page)}, on: e.target.id || e.target.tagName,
  clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
  windowX: screenX, windowY: screenY, scale: devicePixelRatio }), true);
for (const id of ["select", "text", "slider"])
  document.getElementById(id).addEventListener("input", (e) => send("/value", { page: ${JSON.stringify(page)}, on: id, value: e.target.value }));
send("/loaded", { page: ${JSON.stringify(page)} });
</script>`;

// The browser's own debugging socket: opens, attaches and activates tabs.
async function connectBrowser(url: string) {
  const socket = new WebSocket(url);
  await new Promise<void>((done, fail) => {
    socket.onopen = () => done();
    socket.onerror = () => fail(new Error("no debugging socket"));
  });
  let id = 0;
  const waits = new Map<number, (value: Record<string, unknown>) => void>();
  socket.onclose = () => {
    for (const done of waits.values()) done({});
  };
  socket.onmessage = (event) => {
    const m = JSON.parse(String(event.data)) as { id?: number };
    if (m.id !== undefined) {
      waits.get(m.id)?.(m);
      waits.delete(m.id);
    }
  };
  return {
    close: () => socket.close(),
    async send(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ): Promise<Record<string, unknown>> {
      if (socket.readyState !== WebSocket.OPEN) return {};
      const answer = await new Promise<Record<string, unknown>>((done) => {
        waits.set(++id, done);
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
      if (answer.error) say(`${method}: ${JSON.stringify(answer.error)}`);
      return (answer.result ?? {}) as Record<string, unknown>;
    },
  };
}

export type Judged = {
  frames: "RIGHT" | "WRONG" | "NO VERDICT";
  offset: string;
};
// The frames of the four buttons against their places in the picture. A
// button counts only when both have one size: a stray pixel or another
// window over a part of it changes the picture's box.
export function judgeFrames(
  frames: Partial<Record<Name, Box>>,
  seen: Partial<Record<Name, Box>>,
): Judged {
  const offsets: { dx: number; dy: number }[] = [];
  for (const which of NAMES) {
    const f = frames[which];
    const s = seen[which];
    if (
      f &&
      s &&
      Math.abs(f.w - s.w) <= TOLERANCE &&
      Math.abs(f.h - s.h) <= TOLERANCE
    )
      offsets.push({ dx: f.x - s.x, dy: f.y - s.y });
  }
  const wrong = offsets.filter(
    (o) => Math.abs(o.dx) > TOLERANCE || Math.abs(o.dy) > TOLERANCE,
  );
  const shown = (wrong[0] ?? offsets[0]) as
    (typeof offsets)[number] | undefined;
  return {
    frames: wrong.length
      ? "WRONG"
      : offsets.length === NAMES.length
        ? "RIGHT"
        : "NO VERDICT",
    offset: `${shown ? `dx ${shown.dx} dy ${shown.dy}` : "no offset"}, ${offsets.length} of ${NAMES.length} buttons compared`,
  };
}

type Monitor = { rect: Box; dpi: number };
// What a case must show before its result counts.
type Expected = {
  monitor: Monitor;
  maximized: boolean;
  // The page in front, by the window's title.
  shows?: string;
  // The least number of visible page windows (split view has two).
  pageWindows?: number;
  // The window that must cover the green button; else our own must show it.
  coveredBy?: number;
  // What went wrong on the way to the case, or "".
  problem?: string;
};

// Exit code: 0 when no step failed, whatever the frames were.
async function run(folder: string, version: string, set: CaseSet) {
  const exe = join(folder, version, "cua-driver.exe");
  if (!existsSync(exe)) throw new Error("run prepare first");
  const desktop = loadDesktop();
  const win32 = loadWin32();
  const monitors = desktop.monitors();
  say(`driver ${version}, Windows ${release()}, set ${set}`);
  for (const m of monitors) say(`monitor ${box(m.rect)} dpi ${m.dpi}`);
  const main = monitors.find((m) => m.rect.x === 0 && m.rect.y === 0);
  const second = monitors.find((m) => m !== main);
  if (!main) throw new Error("no main monitor");
  const monitor = set.endsWith("second") ? second : main;
  if (!monitor) throw new Error("no second monitor");

  const chromeExe = [
    process.env.ProgramFiles ?? "C:\\Program Files",
    process.env.LOCALAPPDATA,
  ]
    .flatMap((root) =>
      root ? [join(root, "Google\\Chrome\\Application\\chrome.exe")] : [],
    )
    .find((path) => existsSync(path));
  if (!chromeExe) throw new Error("Chrome is not installed");
  const dir = mkdtempSync(join(tmpdir(), "isomux-frames-check-"));
  // Cua Driver keeps its settings, state and cache under these three: in
  // this folder, apart from the driver of the member's companion. The update
  // check is off there and in DRIVER_ENV.
  const local = join(dir, "local");
  mkdirSync(local);
  const driverEnv = {
    ...DRIVER_ENV,
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: local,
  };
  disableDriverUpdateCheck({ HOME: dir });

  let presses: Press[] = [];
  let values: { page: string; on: string; value: string }[] = [];
  const loaded = new Set<string>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method === "POST") {
        const body = (await request.json()) as never;
        if (pathname === "/press") presses.push(body);
        else if (pathname === "/value") values.push(body);
        else loaded.add((body as { page: string }).page);
        return new Response("");
      }
      return new Response(pageHtml(pathname.slice(1)), {
        headers: { "content-type": "text/html" },
      });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;

  let driver: McpClient | undefined;
  let chrome: Bun.Subprocess | undefined;
  let browser: Awaited<ReturnType<typeof connectBrowser>> | undefined;
  let stopped = false;
  const goOn = () => {
    if (stopped) throw new Error("the time is over");
  };
  // Whatever hangs, the process ends, also in the cleanup.
  let ending: ReturnType<typeof setTimeout> | undefined;
  const endSoon = () => {
    ending ??= setTimeout(() => {
      say(`ERROR the cleanup did not end; left behind: ${dir}`);
      process.exit(2);
    }, CLEANUP_MS);
  };
  const runMs = set === "tabs-companion" ? TABS_RUN_MS : RUN_MS;
  const limit = setTimeout(() => {
    stopped = true;
    say(`ERROR stopped after ${runMs / 1000} s`);
    endSoon();
    driver?.close();
    browser?.close();
    chrome?.kill();
  }, runMs);

  // The member's window that has the focus, read right before each step that
  // can bring our Chrome in front, so the focus goes back to where the
  // member is now, not to where they were at the start.
  let prior = 0;
  const activates = <T>(step: () => T): T => {
    const now = desktop.foreground();
    if (now && desktop.pidOf(now) !== chrome?.pid) prior = now;
    return step();
  };

  const summary: string[] = [];
  const report = (line: string) => {
    say(line);
    summary.push(line);
  };
  let starts = 0;
  const startChrome = async (extra: string[] = []) => {
    const profile = join(dir, `profile-${++starts}`);
    loaded.delete("first");
    const child = activates(() =>
      Bun.spawn(
        [
          chromeExe,
          `--user-data-dir=${profile}`,
          "--remote-debugging-port=0",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-search-engine-choice-screen",
          "--window-position=80,80",
          "--window-size=900,700",
          ...extra,
          `${origin}/first`,
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
      ),
    );
    chrome = child;
    const file = Bun.file(join(profile, "DevToolsActivePort"));
    let at: string[] = [];
    for (let i = 0; i < 150 && at.length < 2; i++) {
      await sleep(100);
      goOn();
      if (await file.exists()) at = (await file.text()).trim().split("\n");
    }
    if (at.length < 2) throw new Error("Chrome did not start");
    browser = await connectBrowser(`ws://127.0.0.1:${at[0]}${at[1].trim()}`);
    await until(() => loaded.has("first"));
    const window = await until(() =>
      desktop.windowsOf(child.pid).find((w) => w.title.startsWith(TITLE)),
    );
    if (!window) throw new Error("the Chrome window was not found");
    desktop.giveBack(prior, child.pid);
    return { pid: child.pid, window: window.window, browser };
  };
  // Chrome closes itself, helpers included; the kill is for one that hangs.
  const stopChrome = async () => {
    const child = chrome;
    if (!child) return;
    await Promise.race([browser?.send("Browser.close"), sleep(1500)]);
    await Promise.race([child.exited, sleep(3000)]);
    if (child.exitCode === null) {
      say("Chrome did not close by itself: killed");
      child.kill();
      await Promise.race([child.exited, sleep(3000)]);
    }
    browser?.close();
    chrome = undefined;
  };
  async function until<T>(
    look: () => T | undefined | false,
    ms = 6000,
  ): Promise<T | undefined> {
    const end = Date.now() + ms;
    for (;;) {
      goOn();
      const found = look();
      if (found) return found;
      if (Date.now() > end) return undefined;
      await sleep(50);
    }
  }

  // Moves a window; "" when it is there. Twice: on a monitor with another
  // scale, Windows asks the window to take a scaled size after the first.
  const place = async (window: number, b: Box) => {
    activates(() => desktop.place(window, b));
    await sleep(350);
    desktop.place(window, b);
    await sleep(250);
    const now = desktop.rect(window);
    return Math.abs(now.x - b.x) + Math.abs(now.y - b.y) > 4 ||
      Math.abs(now.w - b.w) + Math.abs(now.h - b.h) > 4
      ? `placed at ${box(now)}, not ${box(b)}`
      : "";
  };
  const maximize = async (window: number) => {
    activates(() => desktop.maximize(window));
    await sleep(350);
  };
  const pageWindows = (window: number) =>
    desktop
      .children(window)
      .filter(
        (c) => c.visible && c.className === "Chrome_RenderWidgetHostHWND",
      );
  // How far below the window's top edge the first page starts.
  const pageTop = (window: number) =>
    Math.min(...pageWindows(window).map((c) => c.rect.y)) -
    desktop.visibleRect(window).y;
  const read = (window: number, pid: number) =>
    driver!.call("get_window_state", {
      pid,
      window_id: window,
      tree_format: "both",
    });
  const first = (r: ToolResult) => r.text.split("\n")[0].slice(0, 200);

  // One case: is the window in the state the case names, the frames against
  // the picture, then a click by element on the green button.
  const measure = async (
    name: string,
    window: number,
    pid: number,
    page: string,
    expected: Expected,
  ) => {
    goOn();
    desktop.giveBack(prior, pid);
    // The member's window can come up over ours with the focus: ours goes on
    // top again, with no focus.
    if (!win32.raise(expected.coveredBy ?? window)) say("raise failed");
    await sleep(600);
    let state = await read(window, pid);
    const button = (which: Name) =>
      rowsOf(state, "elements").find(
        (e) => e.role === "Button" && e.label === `${which} ${page}`,
      );
    // Chrome builds its tree once something asks for it.
    for (let i = 0; i < 6 && !button("green"); i++) {
      await sleep(300);
      goOn();
      state = await read(window, pid);
    }
    const facts = desktop.facts(window);
    const shape = desktop.visibleRect(window);
    const pages = pageWindows(window);
    const title =
      desktop.windowsOf(pid).find((w) => w.window === window)?.title ?? "";
    say(`--- ${name}`);
    say(
      `window ${box(desktop.rect(window))} visible part ${box(shape)} dpi ${facts.dpi} maximized ${facts.maximized} has the focus ${desktop.foreground() === window}`,
    );
    for (const c of desktop.children(window))
      say(
        `child ${c.child} ${c.className} parent ${c.parent === window ? "window" : c.parent} visible ${c.visible} rect ${box(c.rect)}`,
      );
    const rows = rowsOf(state, "elements");
    const browserRows = rows.filter((r) => !r.in_web_content).length;
    const documents = [...rows, ...rowsOf(state, "observations")].filter(
      (r) => r.role === "Document",
    );
    say(
      `rows ${rows.length}, browser rows ${browserRows}, address bar ${rows.some((r) => !r.in_web_content && r.role === "Edit")}, documents ${documents.length}`,
    );
    for (const d of documents)
      say(
        `document [${d.element_index ?? "-"}] "${d.label ?? ""}" depth ${d.depth} frame ${box(d.frame)} shot ${box(d.screenshot_frame)}`,
      );

    const png = state.images[0]?.data;
    if (!png) say(`no screenshot: ${state.text.slice(0, 400)}`);
    const seen = png ? colourBoxes(png) : {};
    const frames: Partial<Record<Name, Box>> = {};
    for (const which of NAMES) {
      const row = button(which);
      frames[which] = row?.screenshot_frame;
      say(
        `${which}: frame ${box(row?.frame)} shot ${box(row?.screenshot_frame)} picture ${box(seen[which])}`,
      );
    }
    const judged = judgeFrames(frames, seen);

    // Each way the window is not in the state the case names.
    const m = expected.monitor;
    const middle = { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2 };
    const differs: string[] = expected.problem ? [expected.problem] : [];
    if (
      facts.dpi !== m.dpi ||
      middle.x < m.rect.x ||
      middle.x >= m.rect.x + m.rect.w ||
      middle.y < m.rect.y ||
      middle.y >= m.rect.y + m.rect.h
    )
      differs.push("another monitor");
    if (facts.maximized !== expected.maximized)
      differs.push(`maximized ${facts.maximized}`);
    if (expected.shows && !title.startsWith(`${TITLE} ${expected.shows}`))
      differs.push(`the window shows "${title.slice(0, 60)}"`);
    if (pages.length < (expected.pageWindows ?? 1))
      differs.push(`${pages.length} visible page windows`);
    if (png && seen.green) {
      // The picture leaves out one pixel at each edge of the visible part.
      const width = Buffer.from(png, "base64").readUInt32BE(16);
      const ratio = (shape.w - 2) / width;
      const x = shape.x + 1 + (seen.green.x + seen.green.w / 2) * ratio;
      const y = shape.y + 1 + (seen.green.y + seen.green.h / 2) * ratio;
      const there = desktop.rootAt(Math.round(x), Math.round(y));
      if (there !== (expected.coveredBy ?? window))
        differs.push(
          expected.coveredBy
            ? "not covered by our second window"
            : "another window covers the green button",
        );
    } else differs.push("the green button is not in the picture");

    // The browser's part of the tree, and more of it when frames are wrong.
    const text = state.text.split("\n").filter((l) => /^\s*-/.test(l));
    for (const line of text.slice(0, judged.frames === "RIGHT" ? 12 : 60))
      say(`  ${line.slice(0, 150)}`);

    let click = "NOT CLICKED";
    const target = button("green");
    if (target?.element_token) {
      goOn();
      presses = [];
      const answer = await driver!.call("click", {
        pid,
        window_id: window,
        element_token: target.element_token,
        delivery_mode: "background",
      });
      await until(() => presses.length > 0, 1200);
      const p = presses[0];
      say(
        `click by element: ${answer.isError ? "refused " : "ok "}${first(answer)}`,
      );
      if (p)
        say(
          `the page got ${p.on} of ${p.page} at ${p.clientX},${p.clientY}; page origin on the screen ${p.screenX - p.clientX},${p.screenY - p.clientY}; window.screen ${p.windowX},${p.windowY}; scale ${p.scale}`,
        );
      click = answer.isError
        ? `REFUSED${p ? ` but pressed ${p.on} of ${p.page}` : ""}`
        : !p
          ? "NOTHING"
          : p.page === page && p.on === "green"
            ? "HIT"
            : `OTHER (${p.on} of ${p.page})`;
    }
    const facts2 = `documents ${documents.length}, browser rows ${browserRows}, visible page windows ${pages.length}`;
    return {
      name,
      differs,
      result: `frames ${judged.frames} (${judged.offset}), click ${click}, ${facts2}`,
    };
  };
  type Measured = Awaited<ReturnType<typeof measure>>;
  const conclude = (m: Measured, more: string[] = []) => {
    const differs = [...m.differs, ...more];
    report(
      `${m.name}: ${differs.length ? `NOT ENTERED: ${differs.join("; ")}. Seen: ` : ""}${m.result}`,
    );
  };

  // Reads until the page's own rows are there: Chrome builds a page's tree
  // once something asks for it, and keeps it when another tab covers the page.
  const readPage = async (window: number, pid: number, page: string) => {
    for (let i = 0; ; i++) {
      goOn();
      const state = await read(window, pid);
      const row = rowsOf(state, "elements").find(
        (e) => e.label === `magenta ${page}`,
      );
      if (row || i === 6) return row;
      await sleep(300);
    }
  };

  // A click by element on the magenta button of a page behind the shown one.
  const hiddenClick = async (
    name: string,
    window: number,
    pid: number,
    page: string,
  ) => {
    const row = await readPage(window, pid, page);
    if (!row?.element_token)
      return report(`${name}: NOT ENTERED: no row of the page behind`);
    goOn();
    presses = [];
    const answer = await driver!.call("click", {
      pid,
      window_id: window,
      element_token: row.element_token,
      delivery_mode: "background",
    });
    await until(() => presses.length > 0, 1200);
    const p = presses[0];
    say(`click on magenta ${page}: ${first(answer)}`);
    report(
      `${name}: frame ${box(row.frame)} shot ${box(row.screenshot_frame)}, click ${answer.isError ? "refused" : "ok"}, pressed ${p ? `${p.on} of ${p.page} at ${p.clientX},${p.clientY}` : "nothing"}`,
    );
  };

  // The other actions, by the place or the element of a fresh read.
  const actions = async (
    name: string,
    window: number,
    pid: number,
    page: string,
  ) => {
    goOn();
    const state = await read(window, pid);
    const row = (label: string) =>
      rowsOf(state, "elements").find((e) => e.label === `${label} ${page}`);
    const act = async (
      what: string,
      tool: string,
      args: Record<string, unknown> | undefined,
    ) => {
      goOn();
      if (!args) return say(`${name}, ${what}: no row`);
      values = [];
      presses = [];
      const answer = await driver!.call(tool, {
        pid,
        window_id: window,
        delivery_mode: "background",
        ...args,
      });
      await sleep(300);
      report(
        `${name}, ${what}: ${answer.isError ? "refused " : "ok "}${first(answer)}; pressed ${presses.map((p) => p.on).join(" ") || "nothing"}; values ${values.map((v) => `${v.on}=${v.value}`).join(" ") || "none"}`,
      );
    };
    const choice = row("choice");
    await act(
      "select",
      "set_value",
      choice && { element_token: choice.element_token, value: "Second" },
    );
    const field = row("text")?.screenshot_frame;
    await act(
      "type at a point",
      "type_text",
      field && {
        x: field.x + field.w / 2,
        y: field.y + field.h / 2,
        text: "abc",
      },
    );
    const s = row("slider")?.screenshot_frame;
    await act(
      "drag",
      "drag",
      s && {
        from_x: s.x + 4,
        from_y: s.y + s.h / 2,
        to_x: s.x + s.w / 2,
        to_y: s.y + s.h / 2,
      },
    );
  };

  // A new tab in front of the ones that are open, in the same window.
  const openTab = async (
    b: NonNullable<typeof browser>,
    page: string,
    debug: "none" | "attached" | "focus",
  ) => {
    loaded.delete(page);
    const made = await activates(() =>
      b.send("Target.createTarget", {
        url: debug === "none" ? `${origin}/${page}` : "about:blank",
      }),
    );
    if (debug !== "none") {
      // As the browser extension opens an agent's tab: blank, attached,
      // then the page.
      const { sessionId } = await b.send("Target.attachToTarget", {
        targetId: made.targetId,
        flatten: true,
      });
      const session = String(sessionId);
      await b.send("Page.enable", {}, session);
      if (debug === "focus")
        await b.send(
          "Emulation.setFocusEmulationEnabled",
          { enabled: true },
          session,
        );
      await b.send("Page.navigate", { url: `${origin}/${page}` }, session);
    }
    await until(() => loaded.has(page));
    return String(made.targetId);
  };
  // Shows a tab again that another one covered.
  const showTab = (b: NonNullable<typeof browser>, targetId: string) =>
    activates(() => b.send("Target.activateTarget", { targetId }));
  const normal = (m: Monitor): Box => ({
    x: m.rect.x + 60,
    y: m.rect.y + 60,
    w: Math.round((800 * m.dpi) / 96),
    h: Math.round((640 * m.dpi) / 96),
  });

  const windowsSet = async () => {
    const c = await startChrome();
    const one = async (name: string, expected: Expected) =>
      conclude(
        await measure(name, c.window, c.pid, "first", {
          shows: "first",
          ...expected,
        }),
      );
    let problem = await place(c.window, normal(main));
    await one("main, normal", { monitor: main, maximized: false, problem });
    await actions("main, normal", c.window, c.pid, "first");
    await maximize(c.window);
    await one("main, maximized", { monitor: main, maximized: true });
    if (second) {
      problem = await place(c.window, normal(second));
      await one("moved to second, normal", {
        monitor: second,
        maximized: false,
        problem,
      });
      await maximize(c.window);
      await one("second, maximized", { monitor: second, maximized: true });
    } else report("no second monitor: its cases are left out");
    problem = await place(c.window, normal(main));
    await one("back on main, normal", {
      monitor: main,
      maximized: false,
      problem,
    });
    await activates(() =>
      c.browser.send("Target.createTarget", {
        url: `${origin}/cover`,
        newWindow: true,
      }),
    );
    const cover = await until(() =>
      desktop
        .windowsOf(c.pid)
        .find((w) => w.title.startsWith(`${TITLE} cover`)),
    );
    if (!cover) return report("main, covered: NOT ENTERED: no second window");
    problem = await place(cover.window, desktop.rect(c.window));
    await one("main, covered", {
      monitor: main,
      maximized: false,
      coveredBy: cover.window,
      problem,
    });
  };

  const tabsSet = async (where: string, m: Monitor) => {
    const c = await startChrome();
    await place(c.window, normal(m));
    await maximize(c.window);
    const one = async (name: string, page: string) =>
      conclude(
        await measure(`${where}, ${name}`, c.window, c.pid, page, {
          monitor: m,
          maximized: true,
          shows: page,
        }),
      );
    const plain = await openTab(c.browser, "plain", "none");
    await one("tab over a plain tab", "plain");
    await openTab(c.browser, "attached", "attached");
    await openTab(c.browser, "over1", "none");
    await one("tab over an attached tab", "over1");
    const focus = await openTab(c.browser, "focus", "focus");
    await one("tab with focus emulation over the others", "focus");
    const over2 = await openTab(c.browser, "over2", "focus");
    await one("two tabs with focus emulation", "over2");
    await hiddenClick(
      `${where}, two tabs, the page behind`,
      c.window,
      c.pid,
      "focus",
    );
    await actions(`${where}, two tabs`, c.window, c.pid, "over2");
    await showTab(c.browser, focus);
    await one("back to the tab behind", "focus");
    await showTab(c.browser, plain);
    await one("back to the plain tab", "plain");
    await showTab(c.browser, over2);
    await one("back to the second tab", "over2");
    const sent = activates(() => desktop.command(c.window, IDC_NEW_SPLIT_TAB));
    await sleep(800);
    conclude(
      await measure(`${where}, split view`, c.window, c.pid, "over2", {
        monitor: m,
        maximized: true,
        pageWindows: 2,
        problem: sent ? "" : "the split view command was not sent",
      }),
    );
  };

  // The tabs of tabsSet, read and clicked through the companion's own code.
  const companionSet = async (m: Monitor): Promise<StepResult[]> => {
    const c = await startChrome();
    const problem = await place(c.window, normal(m));
    if (problem) say(problem);
    await maximize(c.window);
    const cua = driver!;
    const resolver = createResolver({
      platform: "win32",
      listWindows: async () => {
        const { structured } = await cua.call("list_windows", {});
        return (structured?.windows ?? []) as {
          window_id: number;
          pid: number;
          app_name?: string;
        }[];
      },
    });
    const resolved = await resolver.resolveWindow(c.window);
    if (resolved?.pid !== c.pid) throw new Error("Chrome was not identified");
    // A grant for Chrome in the temporary folder, not the member's.
    const grants = new GrantStore(join(dir, "grants.json"));
    grants.allowForSession(appKey(resolved.identity));
    const core = createCore({
      platform: "win32",
      driver: cua,
      desktop: loadCompanionDesktop(),
      resolveWindow: (id) => resolver.resolveWindow(id),
      raiseWindow: (id) => resolver.raiseWindow!(id),
      prompt: () => Promise.resolve("deny"),
      grants,
      ownProcess: () => false,
      log: () => {},
    });
    const session = "isomux-frames-raw";
    const targets = new Map<string, string>();
    const results: StepResult[] = [];
    const titleNow = () =>
      desktop.windowsOf(c.pid).find((w) => w.window === c.window)?.title ?? "";
    const shows = (page: string) => titleNow().startsWith(`${TITLE} ${page}`);
    const look = (page: string) => {
      if (!shows(page)) return `the window shows "${titleNow().slice(0, 60)}"`;
      const shape = desktop.visibleRect(c.window);
      const there = desktop.rootAt(
        Math.round(shape.x + shape.w / 2),
        Math.round(shape.y + shape.h / 2),
      );
      return there === c.window ? "" : "another window covers it";
    };
    let calls = 0;
    await tabsSteps(
      {
        async core(action, args) {
          goOn();
          const from = Date.now();
          const answer: ComputerResult = await core.handleCall({
            kind: "call",
            id: String(++calls),
            agent: { id: "check", name: "Check" },
            action,
            args: { window: c.window, ...args },
          });
          say(
            `${action} ${JSON.stringify(args)}: ${answer.ok ? `ok ${answer.detail ?? ""}` : `${answer.code} ${answer.error}`} [${Date.now() - from} ms]`,
          );
          return answer;
        },
        raw: (wide) =>
          cua.call("get_window_state", {
            pid: c.pid,
            window_id: c.window,
            tree_format: "both",
            session,
            ...(wide ? { max_elements: 5000, timeout_ms: 4000 } : {}),
          }),
        rawClick: (token) =>
          cua.call("click", {
            pid: c.pid,
            window_id: c.window,
            element_token: token,
            delivery_mode: "background",
            session,
          }),
        async openTab(page) {
          goOn();
          say(`--- tab ${page} opens in front`);
          targets.set(page, await openTab(c.browser, page, "focus"));
        },
        async showTab(page) {
          goOn();
          say(`--- tab ${page} is shown again`);
          await showTab(c.browser, targets.get(page)!);
        },
        async shrink() {
          say("--- the window gets smaller");
          const wrong = await place(c.window, normal(m));
          return (
            wrong ||
            (desktop.facts(c.window).maximized ? "still maximized" : "")
          );
        },
        look,
        async onTop(page) {
          goOn();
          desktop.giveBack(prior, c.pid);
          if (!win32.raise(c.window)) say("raise failed");
          await until(() => shows(page), 2000);
          await sleep(300);
          return look(page);
        },
        presses: () => presses,
        clearPresses: () => void (presses = []),
        sleep,
        say,
      },
      (result) => {
        results.push(result);
        report(`${result.verdict} ${result.name}: ${result.detail}`);
      },
    );
    return results;
  };

  // Chrome's "controlled by automated test software" bar: the same kind of
  // bar as the debugging bar.
  const barSet = async (where: string, m: Monitor, tabs: boolean) => {
    const targets: string[] = [];
    const open = async (extra: string[]) => {
      const c = await startChrome(extra);
      targets.length = 0;
      await place(c.window, normal(m));
      await maximize(c.window);
      if (tabs) {
        targets.push(await openTab(c.browser, "one", "focus"));
        // Only a page that was read while it was shown stays in the tree.
        if (!(await readPage(c.window, c.pid, "one")))
          say("no rows of page one while it was shown");
        targets.push(await openTab(c.browser, "two", "focus"));
      }
      await sleep(400);
      return c;
    };
    const page = tabs ? "two" : "first";
    const expected = { monitor: m, maximized: true, shows: page };
    const what = tabs ? "bar and two tabs with focus emulation" : "bar";
    // The same window with no bar: where the page starts then.
    const bare = await open([]);
    const bareTop = pageTop(bare.window);
    await stopChrome();
    const c = await open(["--enable-automation"]);
    const barTop = pageTop(c.window);
    say(`the page starts at ${bareTop} with no bar, ${barTop} with it`);
    conclude(
      await measure(`${where}, ${what}, open`, c.window, c.pid, page, expected),
      barTop > bareTop ? [] : ["no bar"],
    );
    if (!(barTop > bareTop)) return;
    if (tabs) {
      await hiddenClick(
        `${where}, ${what}, the page behind`,
        c.window,
        c.pid,
        "one",
      );
      for (const [i, shows] of ["one", "two"].entries()) {
        await showTab(c.browser, targets[i]);
        conclude(
          await measure(
            `${where}, ${what}, back to page ${shows}`,
            c.window,
            c.pid,
            shows,
            { ...expected, shows },
          ),
        );
      }
    }

    const before = await read(c.window, c.pid);
    const rows = rowsOf(before, "elements");
    const edit = rows.find((r) => !r.in_web_content && r.role === "Edit");
    const pageY = desktop.visibleRect(c.window).y + barTop;
    // The bar's close button: a browser button under the address bar and
    // above the page, the one most to the right.
    const close = rows
      .filter(
        (r) =>
          !r.in_web_content &&
          r.role === "Button" &&
          r.frame &&
          edit?.frame &&
          r.frame.y >= edit.frame.y + edit.frame.h &&
          r.frame.y + r.frame.h <= pageY,
      )
      .sort((a, b) => b.frame!.x - a.frame!.x)[0] as Row | undefined;
    const green = rows.find((r) => r.label === `green ${page}`);
    if (!close?.element_token || !green?.element_token)
      return report(
        `${where}, ${what}, closed: NOT ENTERED: ${close ? "no green button" : "no close button"} in the tree`,
      );
    const answer = await driver!.call("click", {
      pid: c.pid,
      window_id: c.window,
      element_token: close.element_token,
      delivery_mode: "background",
    });
    await until(() => pageTop(c.window) < barTop, 2500);
    await sleep(400);
    const after = pageTop(c.window);
    say(
      `click on the bar's button "${close.label}": ${answer.isError ? "refused " : "ok "}${first(answer)}; the page starts at ${after}`,
    );
    if (after >= barTop)
      return report(`${where}, ${what}, closed: NOT ENTERED: the bar stayed`);
    // The row of the read before the bar closed.
    presses = [];
    const stale = await driver!.call("click", {
      pid: c.pid,
      window_id: c.window,
      element_token: green.element_token,
      delivery_mode: "background",
    });
    await until(() => presses.length > 0, 1200);
    report(
      `${where}, ${what}, a row from before the bar closed: click ${stale.isError ? "refused" : "ok"}, pressed ${presses[0]?.on ?? "nothing"}`,
    );
    conclude(
      await measure(
        `${where}, ${what}, closed`,
        c.window,
        c.pid,
        page,
        expected,
      ),
    );
  };

  let failed = false;
  let steps: StepResult[] = [];
  try {
    // 0.68.0 does not know the flag and exits.
    const args = version === "0.68.0" ? ["mcp"] : DRIVER_MCP_ARGS;
    driver = await McpClient.spawn([exe, ...args], {
      env: driverEnv,
      timeoutMs: 15_000,
    });
    if (set === "bar-second") await barSet("second", monitor, true);
    else if (set === "bar-main") await barSet("main", monitor, false);
    else if (set === "windows") await windowsSet();
    else if (set === "tabs-companion") steps = await companionSet(monitor);
    else await tabsSet(set === "tabs-main" ? "main" : "second", monitor);
  } catch (error) {
    failed = true;
    report(`ERROR ${(error as Error).message}`);
  } finally {
    endSoon();
    clearTimeout(limit);
    driver?.close();
    await stopChrome();
    void server.stop(true);
    await driver?.exited;
    // Chrome's helpers let go of the profile a moment after it ends.
    for (let i = 0; i < 20; i++)
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    if (existsSync(dir)) {
      failed = true;
      report(`ERROR the folder stayed: ${dir}`);
    }
    clearTimeout(ending);
  }
  say("=== SUMMARY");
  for (const line of summary) say(line);
  if (failed || stopped || steps.some((s) => s.verdict === "FAIL")) return 1;
  return steps.some((s) => s.verdict === "NO VERDICT") ? 3 : 0;
}

if (import.meta.main) {
  const [mode, folder, version, log, set] = process.argv.slice(2);
  if (process.platform !== "win32") {
    console.log("run this on Windows");
    process.exit(64);
  }
  if (mode && !folder && mode !== "prepare" && mode !== "run") {
    logFile = resolve(mode);
    const drivers = mkdtempSync(join(tmpdir(), "isomux-frames-driver-"));
    let code = 1;
    try {
      await prepare(drivers, [CUA_DRIVER_VERSION]);
      code = await run(drivers, CUA_DRIVER_VERSION, "tabs-companion");
    } catch (error) {
      say(`ERROR ${(error as Error).message}`);
    }
    // The driver's file is free a moment after it ends.
    for (let i = 0; i < 20 && existsSync(drivers); i++)
      try {
        rmSync(drivers, { recursive: true, force: true });
      } catch {
        await sleep(250);
      }
    if (existsSync(drivers)) say(`ERROR the folder stayed: ${drivers}`);
    say(`exit ${code}`);
    process.exit(code);
  }
  if (mode === "prepare" && folder) {
    await prepare(resolve(folder));
    process.exit(0);
  }
  if (
    mode === "run" &&
    folder &&
    Object.hasOwn(DRIVERS, version ?? "") &&
    log &&
    SETS.includes(set as DriverSet)
  ) {
    logFile = resolve(log);
    process.exit(await run(resolve(folder), version, set as DriverSet));
  }
  console.log(
    `<log file> | prepare <folder> | run <folder> <${Object.keys(DRIVERS).join("|")}> <log file> <${SETS.join("|")}>`,
  );
  process.exit(64);
}
