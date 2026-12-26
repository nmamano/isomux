// A member takes back a queued ask answer (task de3b773c; Nil, 2026-11-30).
// An answer sent while the agent is busy waits in its queue, and the ask
// closes as it is queued. The x on that queued item (DELETE
// /api/agents/:id/queue/:messageId) takes it out of the queue and puts the
// ask back where it was before that answer, so the member can answer again.
// An item already delivered cannot be taken back, and its ask stays closed.
// The store's cases one by one are in server/ask-history.test.ts.
//
// Seam: startTestServer() - real auth, the /api executor, the real queue and
// ask store. A parking FakeBackend holds the agent busy so answers queue.

import { describe, it, expect, afterEach } from "bun:test";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { blockAtomicFileReplacement, removeStateDir } from "./temp-state.ts";
import { getAgentTokenRaw, mintAgentToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import type { AskEntry } from "../../shared/types.ts";
import type {
  AskAgentWire,
  AskClosedWire,
  AskEventsRes,
} from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, label: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

type Res = { status: number; code?: string; body: unknown };
type Auth = { bearer?: string; rawSessionId?: string };

async function call(
  srv: TestServer,
  method: string,
  path: string,
  auth: Auth,
  json?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (auth.bearer) headers["Authorization"] = `Bearer ${auth.bearer}`;
  if (json !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
    rawSessionId: auth.rawSessionId,
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return {
    status: res.status,
    code: (parsed as { error?: { code?: string } } | null)?.error?.code,
    body: parsed,
  };
}

// Each turn parks (no turn_completed), so every later send queues. With
// manualSend, each send also parks until releaseSends().
const parkingBackend = (manualSend = false) =>
  new FakeBackend({
    storedSessionState: "missing",
    session: {
      manualSend,
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
  });

async function world(opts: { manualSend?: boolean } = {}) {
  server = await startTestServer({
    fakeBackend: parkingBackend(opts.manualSend),
  });
  const srv = server;
  const owner = await srv.seedOwner("Nil");
  const ownerId = getUserByName(owner.username)!.id;
  const [room] = srv.agentManager.getRooms();
  const asker = await srv.agentManager.spawn(
    "Asker",
    srv.workDir,
    "default",
    undefined,
    undefined,
    room.id,
    undefined,
    undefined,
    undefined,
    owner.username,
    "claude",
    undefined,
    ownerId,
  );
  if (!asker) throw new Error("spawn failed");
  const member = { rawSessionId: owner.rawSessionId };
  const agent = () => ({ bearer: getAgentTokenRaw(asker.id)! });
  const base = `/api/agents/${asker.id}/asks`;
  const open = async (prompt: string, json: Record<string, unknown> = {}) => {
    const r = await call(srv, "POST", base, agent(), { text: prompt, ...json });
    expect(r.status).toBe(201);
    return r.body as AskEntry;
  };
  const answer = (id: string, verb: string, json: unknown = {}) =>
    call(srv, "POST", `/api/asks/${id}/${verb}`, member, json);
  const read = async (id: string) =>
    (await call(srv, "GET", `${base}/${id}`, agent())).body as AskAgentWire & {
      closed?: AskClosedWire["closed"];
    };
  const isOpen = async (id: string) => (await read(id)).closed === undefined;
  const events = async (id: string) => {
    const r = await call(srv, "GET", `${base}/events?askId=${id}`, agent());
    expect(r.status).toBe(200);
    return (r.body as AskEventsRes).events;
  };
  const memberOpenIds = async () =>
    ((await call(srv, "GET", "/api/asks", member)).body as AskEntry[]).map(
      (e) => e.id,
    );
  const closedIds = async () =>
    (
      (await call(srv, "GET", `${base}/history?limit=200`, member)).body as {
        asks: { id: string }[];
      }
    ).asks.map((e) => e.id);
  const queue = () =>
    srv.agentManager.getAllAgents().find((a) => a.id === asker.id)?.queue ?? [];
  // The queued item that answers this ask; the one queued last when there
  // are several.
  const queuedFor = (askId: string) => {
    const items = queue().filter((m) => m.ask?.id === askId);
    expect(items.length).toBeGreaterThan(0);
    return items[items.length - 1];
  };
  const takeBack = (messageId: string, auth: Auth = member) =>
    call(srv, "DELETE", `/api/agents/${asker.id}/queue/${messageId}`, auth);
  // What the agent's sessions were sent, in order.
  const sent = () =>
    srv.fakeBackend.sessions
      .filter((s) => s.opts.agentId === asker.id)
      .flatMap((s) => s.sent.map((m) => m.text));
  const busy = async () => {
    const r = await call(
      srv,
      "POST",
      `/api/agents/${asker.id}/messages`,
      member,
      {
        text: "kickoff",
      },
    );
    expect(r.status).toBeLessThan(300);
    await waitUntil(
      () =>
        srv.agentManager.getAllAgents().find((a) => a.id === asker.id)
          ?.state === "thinking",
      "agent busy",
    );
  };
  // Ends the parked turn: the queue goes to the agent in the next one.
  const endTurn = async () => {
    const before = sent().length;
    srv.fakeBackend.sessionForAgent(asker.id)!.completeTurn();
    await waitUntil(() => sent().length > before, "queue delivered");
  };
  return {
    srv,
    owner,
    ownerId,
    asker,
    member,
    agent,
    open,
    answer,
    read,
    isOpen,
    events,
    memberOpenIds,
    closedIds,
    queue,
    queuedFor,
    takeBack,
    sent,
    busy,
    endTurn,
  };
}

describe("the x on a queued ask answer (task de3b773c)", () => {
  it("a reply, a dismiss and a postpone: the x takes the answer out of the queue and reopens the ask for the member; it never reaches the agent, and the member can answer again", async () => {
    const w = await world();
    await w.busy();
    const cases = [
      ["reply", { text: "WORDS-REPLY" }],
      ["dismiss", { text: "WORDS-DISMISS" }],
      ["postpone", { text: "WORDS-POSTPONE" }],
    ] as const;
    const asks: AskEntry[] = [];
    for (const [verb, json] of cases) {
      const made = await w.open(`Ship ${verb}?`);
      asks.push(made);
      const r = await w.answer(made.id, verb, json);
      expect({ verb, status: r.status }).toEqual({ verb, status: 204 });
      // The enabling state: queued, and the ask closed with it.
      expect({ verb, open: await w.isOpen(made.id) }).toEqual({
        verb,
        open: false,
      });
      expect((await w.closedIds()).includes(made.id)).toBe(true);
      const item = w.queuedFor(made.id);
      const del = await w.takeBack(item.id);
      expect({ verb, status: del.status }).toEqual({ verb, status: 204 });
      expect(w.queue().some((m) => m.id === item.id)).toBe(false);
      expect({ verb, open: await w.isOpen(made.id) }).toEqual({
        verb,
        open: true,
      });
      expect((await w.memberOpenIds()).includes(made.id)).toBe(true);
      expect((await w.closedIds()).includes(made.id)).toBe(false);
      const log = await w.events(made.id);
      expect(log.map((e) => e.kind)).toEqual(["reopened", "closed", "created"]);
      expect((log[0] as { by?: string | null }).by).toBe(w.owner.username);
    }
    // Answered again: queued, and closed with one history row.
    const again = await w.answer(asks[0].id, "reply", { text: "SECOND-TRY" });
    expect(again.status).toBe(204);
    expect(await w.isOpen(asks[0].id)).toBe(false);
    expect((await w.closedIds()).filter((id) => id === asks[0].id)).toEqual([
      asks[0].id,
    ]);
    // The agent gets only what is still queued.
    await w.endTurn();
    const delivered = w.sent().join("\n");
    expect(delivered).toContain("SECOND-TRY");
    for (const [, json] of cases) expect(delivered).not.toContain(json.text);
  });

  it("a paged ask comes back acked, not ringing, also when an agent that may cancel any item takes the answer back", async () => {
    const w = await world();
    await w.busy();
    const byMember = await w.open("Disk full?", { page: true });
    const byAgent = await w.open("Box down?", { page: true });
    expect([
      (await w.read(byMember.id)).page?.state,
      (await w.read(byAgent.id)).page?.state,
    ]).toEqual(["ringing", "ringing"]);
    for (const a of [byMember, byAgent])
      expect((await w.answer(a.id, "reply", { text: "On it" })).status).toBe(
        204,
      );
    const operator = await w.srv.agentManager.spawn(
      "Operator",
      w.srv.workDir,
      "default",
      undefined,
      undefined,
      w.asker.roomId,
      undefined,
      undefined,
      undefined,
      w.owner.username,
      "claude",
      undefined,
      w.ownerId,
    );
    const privileged = {
      bearer: mintAgentToken(operator!.id, w.ownerId, true),
    };
    expect((await w.takeBack(w.queuedFor(byMember.id).id)).status).toBe(204);
    expect(
      (await w.takeBack(w.queuedFor(byAgent.id).id, privileged)).status,
    ).toBe(204);
    for (const a of [byMember, byAgent]) {
      const now = await w.read(a.id);
      expect({ prompt: a.prompt, open: now.closed === undefined }).toEqual({
        prompt: a.prompt,
        open: true,
      });
      expect({ prompt: a.prompt, state: now.page?.state }).toEqual({
        prompt: a.prompt,
        state: "acked",
      });
    }
  });

  it("an answer already delivered cannot be taken back: 404, and the ask stays closed with no reopen in its log", async () => {
    const w = await world();
    await w.busy();
    const made = await w.open("Ship it?");
    expect((await w.answer(made.id, "reply", { text: "Yes" })).status).toBe(
      204,
    );
    const item = w.queuedFor(made.id);
    await w.endTurn();
    expect(w.queue().some((m) => m.id === item.id)).toBe(false);
    const del = await w.takeBack(item.id);
    expect([del.status, del.code]).toEqual([404, "not_queued"]);
    expect(await w.isOpen(made.id)).toBe(false);
    expect((await w.events(made.id)).map((e) => e.kind)).toEqual([
      "closed",
      "created",
    ]);
  });

  // Task bb1adfc9. MUTANTS: the refusal answered as done (dies on the
  // status); a refused answer that leaves the queue (dies on the delivery).
  it("an x that cannot be saved is refused: the ask stays closed, and the agent gets the answer", async () => {
    const w = await world();
    await w.busy();
    const made = await w.open("Ship it?");
    expect(
      (await w.answer(made.id, "reply", { text: "KEPT-ANSWER" })).status,
    ).toBe(204);
    const item = w.queuedFor(made.id);
    const store = join(w.srv.stateRoot, "message-queues.json");
    blockAtomicFileReplacement(store);
    try {
      const del = await w.takeBack(item.id);
      expect([del.status, del.code]).toEqual([500, "persist_failed"]);
    } finally {
      removeStateDir(store);
    }
    expect(await w.isOpen(made.id)).toBe(false);
    expect((await w.events(made.id)).map((e) => e.kind)).toEqual([
      "closed",
      "created",
    ]);
    await w.endTurn();
    expect(w.sent().join("\n")).toContain("KEPT-ANSWER");
  });

  // Task b6cdff80: the flush that sends the answer has built its prompt and
  // waits for session.send. The x must not reopen the ask then: the answer
  // reaches the agent, and a second answer would reach it too.
  it("an answer whose send is in flight cannot be taken back: 404, the ask stays closed, and the agent gets the one answer", async () => {
    const w = await world({ manualSend: true });
    await w.busy();
    const kickoff = w.srv.fakeBackend.sessionForAgent(w.asker.id)!;
    kickoff.releaseSends();
    const made = await w.open("Ship it?");
    expect(
      (await w.answer(made.id, "reply", { text: "ONLY-ANSWER" })).status,
    ).toBe(204);
    const item = w.queuedFor(made.id);

    kickoff.completeTurn();
    await waitUntil(
      () => w.sent().some((t) => t.includes("ONLY-ANSWER")),
      "answer sent",
    );
    // The enabling state: the backend has the answer, the send has not
    // returned, and the item is still queued.
    expect(w.queue().some((m) => m.id === item.id)).toBe(true);

    const del = await w.takeBack(item.id);
    expect([del.status, del.code]).toEqual([404, "not_queued"]);
    expect(await w.isOpen(made.id)).toBe(false);
    expect((await w.events(made.id)).map((e) => e.kind)).toEqual([
      "closed",
      "created",
    ]);
    // The ask is still closed, so a second answer is not taken.
    const again = await w.answer(made.id, "reply", { text: "SECOND-ANSWER" });
    expect(again.status).toBeGreaterThanOrEqual(400);

    w.srv.fakeBackend.sessionForAgent(w.asker.id)!.releaseSends();
    await waitUntil(
      () => !w.queue().some((m) => m.id === item.id),
      "answer drained",
    );
    const delivered = w.sent().join("\n");
    expect(delivered.split("ONLY-ANSWER").length - 1).toBe(1);
    expect(delivered).not.toContain("SECOND-ANSWER");
    expect(w.queue().length).toBe(0);
  });

  it("a queued rewrite request taken back: the ask no longer waits for a rewrite, and a new rewrite is taken", async () => {
    const w = await world();
    await w.busy();
    const made = await w.open("Ship the tab order?");
    expect(
      (
        await w.answer(made.id, "rewrite", {
          text: "Use a picture",
          automate: "Pick yourself",
        })
      ).status,
    ).toBe(204);
    const marked = await w.read(made.id);
    expect([
      marked.simplifyRequestedAt !== undefined,
      marked.automateRequest?.words,
    ]).toEqual([true, "Pick yourself"]);
    expect((await w.takeBack(w.queuedFor(made.id).id)).status).toBe(204);
    const now = await w.read(made.id);
    expect([
      now.closed === undefined,
      now.simplifyRequestedAt,
      now.automateRequest,
    ]).toEqual([true, undefined, undefined]);
    // Not 409 simplify_pending.
    const again = await w.answer(made.id, "rewrite", { text: "Shorter" });
    expect([again.status, again.code]).toEqual([204, undefined]);
  });

  it("a queued answer with automate taken back: the ask is back at its question, and a plain reply is taken", async () => {
    const w = await world();
    await w.busy();
    const made = await w.open("Ship it?");
    expect(
      (
        await w.answer(made.id, "reply", {
          text: "Ship now",
          automate: "Pick yourself",
        })
      ).status,
    ).toBe(204);
    expect((await w.read(made.id)).automateRequest?.answer?.text).toBe(
      "Ship now",
    );
    expect((await w.takeBack(w.queuedFor(made.id).id)).status).toBe(204);
    const now = await w.read(made.id);
    expect([now.closed === undefined, now.automateRequest]).toEqual([
      true,
      undefined,
    ]);
    expect((await w.events(made.id)).map((e) => e.kind)).toEqual([
      "reopened",
      "answered",
      "created",
    ]);
    // Not 409 answered.
    const again = await w.answer(made.id, "reply", { text: "Wait" });
    expect([again.status, again.code]).toEqual([204, undefined]);
  });

  it("the x on an answer with automate under a later rule dismiss leaves the ask closed: that answer's state is gone", async () => {
    const w = await world();
    await w.busy();
    const made = await w.open("Ship it?");
    expect(
      (
        await w.answer(made.id, "reply", {
          text: "Ship now",
          automate: "Pick yourself",
        })
      ).status,
    ).toBe(204);
    const first = w.queuedFor(made.id);
    // At the rule stage, a dismiss does not want the rule and closes it.
    expect((await w.answer(made.id, "dismiss", {})).status).toBe(204);
    expect(await w.isOpen(made.id)).toBe(false);
    expect((await w.takeBack(first.id)).status).toBe(204);
    expect(await w.isOpen(made.id)).toBe(false);
    expect((await w.events(made.id)).map((e) => e.kind)).not.toContain(
      "reopened",
    );
  });
});
