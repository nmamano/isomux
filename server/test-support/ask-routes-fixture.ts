// The shared rig of the ask route tests (server/routes/handlers/asks*.test.ts):
// the ask handlers over an in-memory store with one open ask, and a delivery
// the test holds open and resolves.

import { askHandlers, type AsksDeps } from "../routes/handlers/asks.ts";
import { createAskStore, type AskStoreDeps } from "../asks.ts";
import type { RouteHandlerContext } from "../routes/executor.ts";
import { type Identity } from "../identity/index.ts";
import type { UserSendAcceptance } from "../internal-types.ts";
import { userCapabilities } from "../policy/capabilities.ts";

export const member: Identity = {
  scope: "user",
  userId: "u1",
  role: "member",
  capabilities: userCapabilities(),
};

// `storeDeps`: the store's file and history, for a test that boots a
// second store from what the first wrote (task 3d7c839e).
export function rig(
  over: Partial<AsksDeps> = {},
  storeDeps: Partial<AskStoreDeps> = {},
) {
  const store = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
    ...storeDeps,
  });
  const held: Array<{
    resolve: (result: UserSendAcceptance) => void;
    reject: (err: Error) => void;
  }> = [];
  const delivered: string[] = [];
  // Each delivery's dismiss and simplify flags.
  const deliveredFlags: Array<{ dismissed: boolean; simplify: boolean }> = [];
  // Each delivery's simplify-withdrawn flag.
  const deliveredUndone: boolean[] = [];
  // Each delivery's postponed flag.
  const deliveredPostponed: boolean[] = [];
  const deps: AsksDeps = {
    store,
    history: {
      record: () => {},
      recordEvent: () => {},
      members: () => [],
      has: () => false,
      get: () => null,
      getById: () => null,
      list: () => ({ items: [], nextBefore: null }),
      listEvents: () => ({ items: [], nextBefore: null }),
      recordPage: () => {},
      pageAskId: () => null,
      getByPageId: () => null,
      listPaged: () => ({ ok: true, items: [] }),
      reopen: () => {},
    },
    agent: () => ({ roomId: "r1", managerUserId: "u1" }),
    // Every app registered at the same moment: only the name tells two apart.
    app: () => ({ createdAt: 1, ownerUserId: "u1", targetAgentId: "a1" }),
    memberByName: () => null,
    memberName: () => "pat",
    memberCanSeeRoom: () => true,
    memberRoomHidden: () => false,
    roomMemberIds: () => [],
    isOfficeOwner: () => false,
    canReadAgentLogs: () => false,
    // Step asks (task c71cb60f): unused here.
    steps: {
      check: () => {
        throw new Error("unused");
      },
      isStepDone: () => {
        throw new Error("unused");
      },
    },
    affordances: {
      checkCommand: () => ({ ok: true }) as never,
      probeEditFile: async () => null,
      probeReadFile: async () => null,
      copyReadFile: async () => null,
      serveInPlace: async () => null,
    },
    filePath: () => null,
    contentTypeFor: () => "application/octet-stream",
    untrustedFileHeaders: () => ({}),
    deliver: (_identity, _entry, text, opts) => {
      delivered.push(text);
      deliveredFlags.push({
        dismissed: opts.dismissed,
        simplify: opts.simplify === true,
      });
      deliveredUndone.push(opts.simplifyUndone === true);
      deliveredPostponed.push(opts.postponed === true);
      return new Promise((resolve, reject) => held.push({ resolve, reject }));
    },
    ...over,
  };
  const handlers = askHandlers(deps);
  const made = store.create({
    agentId: "a1",
    memberUserId: "u1",
    prompt: "Who gives the toast?",
  });
  if (!made.ok) throw new Error(made.code);
  const { entry } = made;
  const ctx = (text?: string): RouteHandlerContext => ({
    identity: member,
    params: { askId: entry.id },
    body: text === undefined ? {} : { text },
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  });
  const outcome = async (pending: ReturnType<(typeof handlers)[string]>) => {
    const r = await pending;
    if (r.kind === "error") return `${r.status} ${r.code}`;
    return r.kind === "json" ? `json ${r.status ?? 200}` : r.kind;
  };
  return {
    deps,
    store,
    entry,
    handlers,
    ctx,
    held,
    delivered,
    deliveredFlags,
    deliveredUndone,
    deliveredPostponed,
    outcome,
  };
}
