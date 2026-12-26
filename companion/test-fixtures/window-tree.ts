// A window as an accessibility tree, Cua Driver 0.85.0's read of it, and a
// companion that uses that driver, for the tests of `state`.
//
// The driver's part copies: the walk and its limits (walk_budget.rs; on the
// Mac a branch cannot use up the rows of its later siblings, ax/tree.rs
// SiblingShares), the text of a row, where the note of a cut walk is
// (Windows: the header; Mac: the end), and the snapshots (snapshot_store.rs):
// each session has its own latest snapshot of a window, an element token
// works in every session, and a session with no call for 300 s ends and takes
// its snapshot with it (cua-driver-sdk runtime.rs). A read that replaces a
// snapshot says so in a text part after the tree.
import { join } from "node:path";
import { CHECK_SESSION, createCore, type CoreDeps } from "../core";
import { GrantStore, appKey, type AppIdentity } from "../grants";
import type { ToolResult } from "../mcp";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../../shared/computer-protocol";
import type { DesktopCalls } from "../windows-desktop";
import { desktop, photos } from "./apps";
import { INPUT_TOOLS, fakeDriver } from "./driver";
import { encodePng, placePng } from "./png";

export const WINDOW = 701;
export const PID = 6000;
export const chrome = desktop(
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "Google Chrome",
);
export const SESSION_IDLE_MS = 300_000;

export type Box = [x: number, y: number, w: number, h: number];
export interface Node {
  role: string;
  name?: string;
  value?: string;
  id?: string;
  at?: Box;
  // No element_index: a pane, or display-only text (an observation).
  plain?: boolean;
  // It has UI Automation's scroll pattern.
  scrolls?: boolean;
  kids?: Node[];
}
export interface View {
  // window_bounds; "none": the read does not give it.
  bounds: Box | "none";
  root: Node;
}

// The numbers of the measurement: Chrome maximized on a 1920x1080 monitor at
// 96 dpi. The window's rectangle has 8 hidden pixels on each side, and the
// page behind is higher than the shown one by the height of Chrome's bars.
export const BOUNDS: Box = [908, -1088, 1936, 1096];
export const SHOWN: Box = [916, -993, 1920, 993];
export const BEHIND: Box = [916, -1080, 1920, 993];

export const button = (name: string, at: Box = [956, -953, 160, 40]): Node => ({
  role: "Button",
  name,
  at,
});
export const text = (name: string): Node => ({
  role: "Text",
  name,
  plain: true,
});
export const buttons = (prefix: string, count: number, top = -950): Node[] =>
  Array.from({ length: count }, (_, i) =>
    button(`${prefix} ${i}`, [956, top + i * 20, 160, 18]),
  );
export const page = (
  name: string,
  at: Box,
  kids: Node[],
  url?: string,
): Node => ({
  role: "Document",
  name,
  value: url ?? `https://${name.replaceAll(" ", "-")}.example/page`,
  id: "RootWebArea",
  at,
  kids,
});

// Chrome's own part of the window: the toolbar, and the shown pages at the
// depth where Chrome has them (7).
const browser = (shown: Node[], toolbar: Node[] = [button("Reload")]): Node => {
  let node: Node = { role: "Pane", plain: true, kids: shown };
  for (let i = 0; i < 4; i++)
    node = { role: "Pane", plain: true, kids: [node] };
  return {
    role: "Pane",
    name: "Google Chrome",
    plain: true,
    kids: [...toolbar, node],
  };
};
export const chromeWindow = (
  behind: Node[],
  shown: Node[],
  options: { bounds?: Box | "none"; toolbar?: Node[] } = {},
): View => ({
  bounds: options.bounds ?? BOUNDS,
  root: {
    role: "Window",
    name: "Google Chrome",
    plain: true,
    kids: [...behind, browser(shown, options.toolbar)],
  },
});

interface Walked {
  index?: number;
  depth: number;
  // The index of the nearest numbered row it is in.
  parent?: number;
  web: boolean;
  node: Node;
}
interface Limits {
  max: number;
  timeoutMs: number;
  nodeMs: number;
  mac: boolean;
}
// The driver's walk: depth first, cut at max nodes or at timeoutMs.
function walk(root: Node, { max, timeoutMs, nodeMs, mac }: Limits) {
  const seen: Walked[] = [];
  let reason: string | undefined;
  let index = 0;
  let reserved = 0;
  const visit = (node: Node, depth: number, web: boolean, parent?: number) => {
    if (reason === "timeout") return;
    if ((seen.length + 1) * nodeMs > timeoutMs)
      return void (reason = "timeout");
    if (seen.length + reserved >= max) return void (reason = "node_budget");
    const own = node.plain ? undefined : index++;
    seen.push({
      ...(own === undefined ? {} : { index: own }),
      ...(parent === undefined ? {} : { parent }),
      depth,
      web,
      node,
    });
    const kids = node.kids ?? [];
    const held = mac ? Math.min(kids.length, max - seen.length - reserved) : 0;
    reserved += held;
    kids.forEach((kid, i) => {
      if (i < held) reserved--;
      visit(kid, depth + 1, web || node.role === "Document", own ?? parent);
    });
  };
  visit(root, 0, false);
  return { seen, reason };
}

const actionsOf = (node: Node) => [node.scrolls ? "scroll" : "invoke"];

// format_node_line: names and values are raw, line breaks included.
const line = ({ index, depth, node }: Walked): string => {
  const name = node.name !== undefined ? ` "${node.name}"` : "";
  if (index === undefined) return `${"  ".repeat(depth)}- ${node.role}${name}`;
  const attrs = [
    ...(node.value !== undefined ? [`value="${node.value}"`] : []),
    ...(node.id ? [`id=${node.id}`] : []),
    `actions=[${actionsOf(node).join(",")}]`,
  ];
  return `${"  ".repeat(depth)}- [${index}] ${node.role}${name} [${attrs.join(" ")}]`;
};
// Every line of the window, as a read with no limit gives them.
export const allLines = (view: View): string[] =>
  walk(view.root, { max: Infinity, timeoutMs: 1, nodeMs: 0, mac: false })
    .seen.map(line)
    .join("\n")
    .split("\n");

// walk_budget.rs truncation_note.
const REMEDY: Record<string, string> = {
  timeout:
    "retry with a larger timeout_ms (e.g. 5000) or narrow with query / max_depth",
  node_budget:
    "retry with a larger max_elements or narrow with query / max_depth",
  app_unresponsive: "retry in a moment or with a larger timeout_ms (e.g. 5000)",
  app_lookup_timeout:
    "retry in a moment or with a larger timeout_ms (e.g. 5000)",
};
const note = (reason: string, visited: number) =>
  `⚠️ PARTIAL TREE: ${reason} after ${visited} node(s) (9 discovered but not visited). ` +
  `Every element listed is real; elements after the cut are missing. ` +
  `If the element you need is absent, ${REMEDY[reason]}.`;

// "no answer": the app gave no row before the time limit. "starting": a Mac app
// that has not finished launching. "no picture": the rows, and no screenshot.
export type Fault =
  | "error"
  | "throw"
  | "degraded"
  | "empty"
  | "no answer"
  | "unresponsive"
  | "starting"
  | "no picture";
export interface Read {
  args: Record<string, unknown>;
  timeoutMs?: number;
  check: boolean;
  snapshot: string;
  text: string;
  png: string;
}

// Another window, of an app with no grant: a call for it opens the prompt.
export const OTHER = 702;

let seq = 0;
export function treeSetup(
  dir: string,
  first: View,
  options: {
    identity?: AppIdentity;
    platform?: NodeJS.Platform;
    // Windows, with the companion's own user32 calls: the window alone on the
    // screen, at its bounds. A key press or a move of the focus throws.
    desktop?: boolean;
    // Its window class, in place of Chrome's.
    className?: string;
  } = {},
) {
  const identity = options.identity ?? chrome;
  const platform = options.platform ?? "win32";
  // The other tools answer as the shared fake driver does.
  const fake = fakeDriver(new Map());
  let view: View | ((read: number) => View) = first;
  let nodeMs = 1;
  let size: [width: number, height: number] = [200, 100];
  let gate: Promise<void> | undefined;
  // The driver's answer to an input, in place of "Sent".
  let respond:
    | ((name: string, args: Record<string, unknown>) => ToolResult | undefined)
    | undefined;
  const faults: (Fault | undefined)[] = [];
  const reads: Read[] = [];
  // Every driver call in order: "read" (the agent's session), "check",
  // "large" (any other session), or the input tool.
  const order: string[] = [];
  // Each session's last call, and its snapshot of the window.
  const sessions = new Map<string, { at: number; snapshot?: string }>();
  // The agent's session ended, and with it the picture that x,y is placed on.
  let pictureGone = false;

  function use(session: string) {
    const now = performance.now();
    for (const [name, s] of sessions)
      if (now - s.at >= SESSION_IDLE_MS) {
        sessions.delete(name);
        if (name === "" && s.snapshot) pictureGone = true;
      }
    const own = sessions.get(session) ?? { at: now };
    own.at = now;
    sessions.set(session, own);
    return own;
  }

  function windowState(
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): ToolResult {
    const session = typeof args.session === "string" ? args.session : "";
    const own = use(session);
    const n = reads.length;
    const now = typeof view === "function" ? view(n) : view;
    const snapshot = "s" + (n + 1).toString(16).padStart(8, "0");
    const check = session === CHECK_SESSION;
    // Each read of the agent has its own picture; the check reads see equal
    // pixels, so only the rows can tell a change.
    const png = encodePng(placePng(...size, check ? 99 : n + 1));
    const fault = faults.shift();
    const walked = walk(
      fault === "empty" || fault === "degraded"
        ? { ...now.root, kids: [] }
        : now.root,
      {
        max: Number(args.max_elements ?? 250),
        timeoutMs: Number(args.timeout_ms ?? 1000),
        nodeMs,
        mac: platform === "darwin",
      },
    );
    if (fault === "no answer")
      Object.assign(walked, { seen: [], reason: "timeout" });
    if (fault === "starting")
      Object.assign(walked, { seen: [], reason: "app_lookup_timeout" });
    if (fault === "unresponsive")
      Object.assign(walked, {
        seen: walked.seen.slice(0, 20),
        reason: "app_unresponsive",
      });
    const { seen, reason } = walked;
    const rows = seen.filter((w) => w.index !== undefined);
    const notes = reason ? [note(reason, seen.length)] : [];
    const mac = platform === "darwin";
    // render_lines ends every row with a line break.
    const markdown = [
      ...seen.map((w) => `${line(w)}\n`),
      ...(mac ? notes.map((n) => `\n${n}`) : []),
    ].join("");
    const tree = [
      `window_id=${WINDOW} pid=${PID} elements=${rows.length} snapshot_id=${snapshot}`,
      ...(mac ? [] : notes),
      "",
      markdown,
      ...(own.snapshot
        ? [
            `Invalidated snapshots ${own.snapshot}: their element_tokens are stale.`,
          ]
        : []),
      ...(fault === "no picture"
        ? [`screenshot unavailable: ${NO_SCREENSHOT}`]
        : []),
    ].join("\n");
    reads.push({
      args: structuredClone(args),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      check,
      snapshot,
      text: tree,
      png,
    });
    order.push(check ? "check" : session ? "large" : "read");
    if (fault === "throw") throw new Error("the driver did not answer in time");
    if (fault === "error")
      return { isError: true, text: "The tree could not be read.", images: [] };
    own.snapshot = snapshot;
    if (!session) pictureGone = false;
    const [ox, oy] = now.bounds === "none" ? [0, 0] : now.bounds;
    const degraded =
      fault === "degraded"
        ? "The tree is not available."
        : fault === "starting"
          ? `ax_app_launching: window_id ${WINDOW} exists and is owned by pid ${PID}, but that app did not answer within the 1000 ms timeout_ms budget.`
          : reason && !rows.length
            ? notes[0]
            : undefined;
    return {
      isError: false,
      text: tree,
      images:
        args.include_screenshot === false || fault === "no picture"
          ? []
          : [{ mimeType: "image/png", data: png }],
      structured: {
        snapshot_id: snapshot,
        window_id: WINDOW,
        pid: PID,
        ...(now.bounds === "none"
          ? {}
          : {
              window_bounds: {
                x: now.bounds[0],
                y: now.bounds[1],
                width: now.bounds[2],
                height: now.bounds[3],
              },
            }),
        // tree_format "elements" has no text of the tree.
        ...(args.tree_format === "both" ? { tree_markdown: markdown } : {}),
        ...(reason ? { truncated: true, truncation_reason: reason } : {}),
        ...(degraded ? { degraded: true, degraded_reason: degraded } : {}),
        // Text on Windows (get_window_state.rs).
        ...(fault === "no picture" ? { screenshot_error: NO_SCREENSHOT } : {}),
        elements: rows.map(({ index, depth, parent, web, node }) => ({
          element_index: index,
          element_token: `${snapshot}:${index}`,
          role: node.role,
          depth,
          ...(parent === undefined ? {} : { parent_index: parent }),
          ...(web ? { in_web_content: true } : {}),
          ...(node.id ? { automation_id: node.id } : {}),
          actions: actionsOf(node),
          label: node.name ?? node.value ?? "",
          ...(node.value ? { value: node.value } : {}),
          ...(node.at
            ? {
                frame: box(node.at),
                screenshot_frame: box([
                  node.at[0] - ox,
                  node.at[1] - oy,
                  node.at[2],
                  node.at[3],
                ]),
              }
            : {}),
        })),
        // No index, and no frame on Windows.
        observations: seen
          .filter((w) => w.index === undefined && w.node.name !== undefined)
          .map(({ depth, parent, node }) => ({
            role: node.role,
            label: node.name,
            depth,
            ...(parent === undefined ? {} : { parent_index: parent }),
          })),
      },
    };
  }

  const driver: CoreDeps["driver"] = {
    async call(name, args, timeoutMs) {
      if (name === "get_window_state") {
        const result = windowState(args, timeoutMs);
        // A held read: the driver has read the window, its answer waits.
        if (args.session !== undefined && args.session !== CHECK_SESSION)
          await gate;
        return result;
      }
      order.push(name);
      use("");
      const token = args.element_token;
      if (
        INPUT_TOOLS.has(name) &&
        pictureGone &&
        ("x" in args || "from_x" in args)
      )
        return {
          isError: true,
          text: NO_PICTURE,
          structured: {
            code: "screenshot_context_missing",
            reason: "window_never_read",
          },
          images: [],
        };
      if (
        INPUT_TOOLS.has(name) &&
        typeof token === "string" &&
        ![...sessions.values()].some((s) => s.snapshot === token.split(":")[0])
      )
        return {
          isError: true,
          text: STALE,
          structured: {
            status: "refused",
            refusal: { code: "stale_element_token", message: STALE },
          },
          images: [],
        };
      const sent = await fake.call(name, args, timeoutMs);
      return respond?.(name, args) ?? sent;
    },
  };
  const never = (what: string) => () => {
    throw new Error(what);
  };
  const user32: DesktopCalls = {
    topWindows() {
      const now = typeof view === "function" ? view(reads.length) : view;
      if (now.bounds === "none") return [];
      const [x, y, w, h] = now.bounds;
      return [
        {
          window: WINDOW,
          pid: PID,
          className: options.className ?? "Chrome_WidgetWin_1",
          title: "Google Chrome",
          visible: true,
          cloaked: false,
          minimized: false,
          exStyle: 0x200100,
          rect: { left: x, top: y, right: x + w, bottom: y + h },
        },
      ];
    },
    setTitle: never("a title set"),
    foreground: () => 0,
    setForeground: never("the focus moved"),
    announce: never("a window announced"),
    cursor: () => null,
    rootOwner: (window) => window,
    modifierHeld: () => false,
    sendKeys: never("a real key press"),
  };
  const store = new GrantStore(join(dir, `grants-tree-${++seq}.json`));
  store.allowAlways(appKey(identity));
  const core = createCore({
    platform,
    driver,
    ...(options.desktop ? { desktop: user32 } : {}),
    resolveWindow: (window) =>
      Promise.resolve(
        window === OTHER
          ? { pid: PID + 1, identity: photos }
          : { pid: PID, identity },
      ),
    // Open until the test ends.
    prompt: () => new Promise(() => {}),
    grants: store,
    log: () => {},
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
  });
  let id = 0;
  const call = (
    action: ComputerAction,
    args: Record<string, unknown> = {},
    agent = "agent-1",
  ): Promise<ComputerResult> =>
    core.handleCall({
      kind: "call",
      id: String(++id),
      agent: { id: agent, name: agent },
      action,
      args: { window: WINDOW, ...args },
    } satisfies ComputerCall);

  // The agent reads the window.
  const state = async (args: Record<string, unknown> = {}, agent?: string) => {
    const result = ok(await call("state", args, agent));
    const tree = result.tree ?? "";
    return {
      result,
      tree,
      detail: result.detail ?? "",
      // What the agent is told: the tree and the detail.
      told: `${tree}\n${result.detail ?? ""}`,
      // The element id of the row the agent sees with this name.
      id: (name: string): string => {
        const row = tree
          .split("\n")
          .find((l) => l.includes(`"${name}"`) && ROW.test(l));
        if (!row) throw new Error(`the agent sees no row "${name}"`);
        return `${result.snapshot}:${ROW.exec(row)![1]}`;
      },
    };
  };
  return {
    call,
    state,
    reads,
    order,
    faults,
    inputs: () => fake.inputCalls().map((c) => c.name),
    inputCalls: () => fake.inputCalls(),
    show: (next: View | ((read: number) => View)) => void (view = next),
    respond: (next: typeof respond) => void (respond = next),
    // The member takes every grant back.
    revoke: () => store.clear(),
    slow: (ms: number) => void (nodeMs = ms),
    resize: (width: number, height: number) => void (size = [width, height]),
    // Holds the answer of every large read until the function it gives runs.
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      gate = promise;
      return () => {
        gate = undefined;
        resolve();
      };
    },
  };
}
export type TreeSetup = ReturnType<typeof treeSetup>;

// snapshot_store.rs stale_token_refusal: words for a client of the driver.
export const STALE =
  'Element token is stale; pid 6000 has no current snapshot in this session. Snapshots are per "session" label: call get_window_state.';

// screenshot_context_refusal.
export const NO_PICTURE =
  "No screenshot of window 701 in this session: it has not been read yet. Call get_window_state(pid:6000, window_id:701) and take x,y from that window's own screenshot.";

export const NO_SCREENSHOT = "the window is minimized";

export const ROW = /^\s*- \[(\d+)\]\s/;
const box = ([x, y, w, h]: Box) => ({ x, y, w, h });
export const rowsOf = (tree: string) =>
  tree.split("\n").filter((l) => ROW.test(l));
export const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};
export const codeOf = (result: ComputerResult) =>
  result.ok ? "ok" : result.code;
// The id the driver gave a row of a read, also a row the agent did not see.
export const driverId = (read: Read, name: string): string => {
  const row = read.text
    .split("\n")
    .find((l) => l.includes(`"${name}"`) && ROW.test(l));
  if (!row) throw new Error(`the driver gave no row "${name}"`);
  return `${read.snapshot}:${ROW.exec(row)![1]}`;
};
