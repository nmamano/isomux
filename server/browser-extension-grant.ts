// One browser grant of an extension connection (browser-extension-connection.ts):
// its state, and the functions that read or change only that state or send to its
// own client.

import { createHash } from "node:crypto";
import type {
  BrowserGrantScope,
  BrowserGrantDuration,
  BridgePeer,
  Fields,
} from "../shared/browser-extension-protocol";
import {
  commitsErrorPage,
  errorPageWaitMs,
  type Received,
} from "./browser-extension-bridge-helpers";
import { PageDraws } from "./browser-extension-draw-lease";

// The agent-facing target of an offer. The extension picks a new assignment id
// for each offer and keeps it when it resumes one, so a resumed offer keeps its
// target across connections and office restarts, and a new offer gets a new one.
const offerHandle = (credentialHash: string, assignment: string): string => {
  const hex = createHash("sha256")
    .update(credentialHash + ":" + assignment)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

// What an extension sends back to resume an offer: the deadline and the pinned
// origin that the office answered at the first offer. A tab that an agent
// opened has neither: it never expires and has no pin.
export type Resume = { expiresAt: number | null; offerOrigin?: string };
export interface GrantClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}
export type Assignment = {
  durationMinutes: BrowserGrantDuration;
  expiresAt: number | null;
  cancelExpiry?: () => void;
  id: string;
  scope: BrowserGrantScope;
  handle: string;
  session: string;
  browserSession: string;
  peer: BridgePeer;
  // The agent of the current client, from its assign.
  actor?: string;
  // Debugger reattaches so far (recovery). A reattach ends every screencast
  // of the old debugger session.
  reattaches: number;
  // Its draw leases, by page session (keys as in pages).
  draws: PageDraws;
  target?: Fields;
  // The tab's main frame id. After Chrome activates a prerendered page in the
  // tab, it is not the tab's target id, and Playwright before 1.66, which finds
  // the main frame by the page's target id, never sets the page up
  // (microsoft/playwright#41397). The client knows the tab by this id. It stays
  // on later versions: the office gate, the script-context tracking and the
  // opener of a popup need it.
  pageId?: string;
  children: Map<string, ChildFrame>;
  popups: Map<string, Fields>;
  leafTargetId?: string;
  // The office gate (browser-office-gate.ts). The offer origin is pinned at the
  // offer. Pages are keyed by CDP session: the tab's own, or a popup's.
  offerOrigin?: string;
  // refusals counts the page's gate closes, so a reopen can tell that a
  // later refusal came after the stop it answers.
  pages: Map<string, { url?: string; gated: boolean; refusals: number }>;
  childPages: Map<string, string>;
  officeRefusals: number;
  // Bytes of the extension's events and answers for this grant, uncompressed.
  receivedBytes: number;
  receivedBy: Received["receivedBy"];
  // Commands whose answer was too large to relay (receiveOversized).
  answersTooLarge: number;
  state: GrantState;
  // Sessions whose Target.setAutoAttach the current client got a result for.
  autoAttached: Set<string>;
  // Pages (keys as in pages) whose setup commands (Page.enable,
  // Page.createIsolatedWorld) on their own session the gate refused for the
  // current client. That client never set the page up and hangs there once
  // the gate opens.
  unset: Set<string>;
  // Open JavaScript dialogs by page or frame session. One that is open blocks
  // every command on its page.
  dialogs: Map<string, { type: string; message: string }>;
  // The script contexts the current client got for the tab's main frame.
  world: ScriptWorld;
  // Chrome reports the existing script contexts only at the first
  // Runtime.enable on a debugger session. By CDP session (the tab's, a
  // child frame's or a popup's): the live default contexts, as Chrome sent
  // them, and the context ids the current client got. A client's
  // Runtime.enable gets the live default contexts it did not get.
  contexts: Map<string, Map<number, Fields>>;
  announced: Map<string, Set<number>>;
};

// The grant's phase. Every change goes through enter(), which allows only
// these moves and ignores any other:
//   offer done          creating -> offered
//   assign              offered -> attached
//   retained close      attached -> offered
//   retireClient        attached -> offered
//   "recovering" event  creating, offered, attached -> recovering
//                       (from recovering: release, recovery_unexpected)
//   "recovered" event   recovering -> offered (otherwise: release)
//   release             any -> released; released is terminal
// Leaving attached drops the action fence with its ceiling and resets the
// client peer; leaving recovering clears its timer and resolves done.
export type GrantState =
  | { kind: "creating" }
  | { kind: "offered" }
  | {
      kind: "attached";
      // The client's announce of the tab: in flight, then done.
      announcing?: Promise<void>;
      announced: boolean;
      fence?: { cancel(): void };
    }
  | {
      kind: "recovering";
      done: Promise<void>;
      finish(): void;
      timer: ReturnType<typeof setTimeout>;
    }
  | { kind: "released" };
export type GrantKind = GrantState["kind"];
export const noPeer = (): BridgePeer => ({ send() {}, close() {} });

// An iframe session. parent is the session its attach came on. Chrome holds a
// new frame until a client resumes it, and announces a frame only once per
// debugger session, so the bridge resumes a frame no client will resume and
// announces each frame to each client, as Chrome does: only once the client
// has turned on auto-attach for the parent.
export type ChildFrame = {
  targetInfo: Fields;
  parent: string;
  waiting: boolean;
  deliveredTo?: BridgePeer;
};

// Playwright reads a title in its own isolated world, and it ignores a
// failed Page.createIsolatedWorld: then the read waits with no command in
// flight. Context ids and the world name stay out of every log.
type ScriptWorld = {
  isolated: "none" | "ok" | "error";
  name?: string;
  utility?: number;
  main?: number;
};

// The page key of the grant's leaf: a popup's session, or the tab's own.
export function leafOf(a: Assignment): string {
  return (
    [...a.popups].find(([, t]) => t.targetId === a.leafTargetId)?.[0] ??
    a.session
  );
}

export function pageIdOf(a: Assignment): string | undefined {
  return a.pageId ?? (a.target?.targetId as string | undefined);
}

// A target as the client knows it: the tab by its main frame id, and a
// popup the tab opened with that id as its opener.
export function clientTarget(a: Assignment, info: Fields): Fields {
  if (info === a.target) return { ...info, targetId: pageIdOf(a) };
  if (a.target && info.openerId === a.target.targetId)
    return { ...info, openerId: pageIdOf(a) };
  return info;
}

export function announcePage(
  a: Assignment,
  sessionId: string,
  info: Fields,
): void {
  a.peer.send({
    method: "Target.attachedToTarget",
    params: {
      sessionId,
      targetInfo: { ...clientTarget(a, info), attached: true },
      waitingForDebugger: false,
    },
  });
}

// The frames under a session the client now auto-attaches that it has not
// seen: earlier frames, and attaches held until now.
export function announceChildren(a: Assignment, parent: string): void {
  a.autoAttached.add(parent);
  for (const [sessionId, child] of a.children) {
    if (child.parent !== parent || child.deliveredTo === a.peer) continue;
    child.deliveredTo = a.peer;
    a.peer.send({
      method: "Target.attachedToTarget",
      params: {
        sessionId,
        targetInfo: { ...child.targetInfo, attached: true },
        waitingForDebugger: child.waiting,
      },
      sessionId: parent,
    });
  }
}

// Dialogs and the main frame's script contexts, from the page's own events.
export function pageEvent(
  a: Assignment,
  method: string,
  params: Fields,
  key: string,
): void {
  if (method === "Page.javascriptDialogOpening") {
    a.dialogs.set(key, {
      type: typeof params.type === "string" ? params.type : "alert",
      message: typeof params.message === "string" ? params.message : "",
    });
    return;
  }
  if (method === "Page.javascriptDialogClosed") {
    a.dialogs.delete(key);
    return;
  }
  contextEvent(a, method, params, key);
  if (key !== a.session) return;
  const world = a.world;
  if (method === "Runtime.executionContextsCleared") {
    world.main = undefined;
    world.utility = undefined;
    return;
  }
  if (method === "Runtime.executionContextDestroyed") {
    const id = params.executionContextId;
    if (id === world.main) world.main = undefined;
    if (id === world.utility) world.utility = undefined;
    return;
  }
  if (method !== "Runtime.executionContextCreated") return;
  const context = params.context as Fields | undefined;
  const aux = context?.auxData as Fields | undefined;
  if (typeof context?.id !== "number" || aux?.frameId !== pageIdOf(a)) return;
  if (aux?.isDefault === true) world.main = context.id;
  else if (world.name !== undefined && context.name === world.name)
    world.utility = context.id;
}

// Keeps the session's live default script contexts from Chrome's events,
// with or without a client.
function contextEvent(
  a: Assignment,
  method: string,
  params: Fields,
  key: string,
): void {
  if (method === "Runtime.executionContextsCleared") {
    a.contexts.delete(key);
    return;
  }
  if (method === "Runtime.executionContextDestroyed") {
    const id = params.executionContextId;
    if (typeof id === "number") a.contexts.get(key)?.delete(id);
    return;
  }
  if (method !== "Runtime.executionContextCreated") return;
  const context = params.context as Fields | undefined;
  const aux = context?.auxData as Fields | undefined;
  if (typeof context?.id !== "number" || aux?.isDefault !== true) return;
  let live = a.contexts.get(key);
  if (!live) a.contexts.set(key, (live = new Map<number, Fields>()));
  live.set(context.id, params);
}

// Forgets a CDP session that ended: its contexts went with it.
export function forgetSession(a: Assignment, key: string): void {
  a.contexts.delete(key);
  a.announced.delete(key);
}

// An opened tab comes back only as a resume: no deadline and no pin.
export function openedResume(
  durationMinutes: BrowserGrantDuration,
  msg: Fields,
): Resume | null {
  return "expiresAt" in msg &&
    msg.expiresAt === null &&
    !("offerOrigin" in msg) &&
    durationMinutes === 0
    ? { expiresAt: null }
    : null;
}

export function newAssignment(
  credentialHash: string,
  clock: GrantClock,
  id: string,
  scope: BrowserGrantScope,
  durationMinutes: BrowserGrantDuration,
): Assignment {
  return {
    durationMinutes,
    expiresAt: null,
    id,
    scope,
    handle: offerHandle(credentialHash, id),
    session: crypto.randomUUID(),
    browserSession: crypto.randomUUID(),
    peer: noPeer(),
    reattaches: 0,
    draws: new PageDraws(clock),
    children: new Map(),
    popups: new Map(),
    pages: new Map(),
    childPages: new Map(),
    officeRefusals: 0,
    receivedBytes: 0,
    receivedBy: new Map(),
    answersTooLarge: 0,
    state: { kind: "creating" },
    autoAttached: new Set(),
    unset: new Set(),
    dialogs: new Map(),
    world: { isolated: "none" },
    contexts: new Map(),
    announced: new Map(),
  };
}

// One leaveOffice wait, keyed by the page session it navigates.
export type Leave = {
  a: Assignment;
  key: string;
  commit(loaderId: string, url: string): void;
  end(error: Error): void;
};

// The navigation of leaveOffice, on a grant and a url it may use: from the
// send to the commit, the failure or the deadline.
export async function leavePage(
  a: Assignment,
  url: string,
  deadline: number,
  {
    leaves,
    refused,
    navigate,
  }: {
    leaves: Set<Leave>;
    refused: (url: string) => boolean;
    navigate: (params: Fields) => Promise<Fields>;
  },
): Promise<void> {
  const key = leafOf(a);
  const done = Promise.withResolvers<void>();
  // Commits from the send on: the answer and the commit come in any order.
  const commits = new Map<string, string>();
  let loaderId: string | undefined;
  // A network error rejects at its error page's commit.
  let failed: Error | undefined;
  const settle = (committed: string) => {
    if (failed) done.reject(failed);
    else if (refused(committed)) done.reject(new Error("Office page refused"));
    else done.resolve();
  };
  const leave: Leave = {
    a,
    key,
    commit: (id: string, committed: string) => {
      commits.set(id, committed);
      if (id === loaderId) settle(committed);
    },
    end: (error: Error) => done.reject(error),
  };
  leaves.add(leave);
  const timer = setTimeout(
    () => {
      const error = new Error("The navigation did not commit in time");
      // The session settles it as an action timeout.
      error.name = "TimeoutError";
      done.reject(error);
    },
    Math.max(0, deadline - performance.now()),
  );
  let bound: ReturnType<typeof setTimeout> | undefined;
  try {
    navigate({
      method: "Page.navigate",
      params: { url },
      ...(key === a.session ? {} : { sessionId: key }),
    })
      .then((result) => {
        const text = result.errorText;
        if (typeof text === "string" && text) {
          failed = new Error(`The navigation failed: ${text}`);
          if (!commitsErrorPage(text) || typeof result.loaderId !== "string")
            throw failed;
          bound = setTimeout(done.reject, errorPageWaitMs(deadline), failed);
        } else if (result.isDownload === true)
          throw new Error("The navigation started a download");
        if (typeof result.loaderId !== "string")
          throw new Error("The navigation committed no new document");
        loaderId = result.loaderId;
        const committed = commits.get(loaderId);
        if (committed !== undefined) settle(committed);
      })
      .catch(done.reject);
    await done.promise;
  } finally {
    clearTimeout(timer);
    clearTimeout(bound);
    leaves.delete(leave);
  }
}
