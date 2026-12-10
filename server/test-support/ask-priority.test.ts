// The member changes an ask's priority (task a3c2da07): POST
// /api/asks/:askId/priority with {priority: "P0".."P4"}, on the real server.
// Whoever may answer the ask may change it, for every member it is for. The
// question does not change: updatedAt stays, so an answer to the card as it
// was is still taken. The agent is not messaged; its ask log has one
// "edited" event naming the member. A paged ask keeps its alarm. A secret or
// sudo request has no priority to change (409). A reply draft is a handler
// case (server/routes/handlers/asks-messaging-drafts.test.ts). The card's
// select: ui/App.inbox-ask-priority.dom.test.tsx.
// Seam: startTestServer() with FakeBackend and stub pagerFetch/webPushFetch.

import { describe, it, expect, afterAll, afterEach } from "bun:test";
import { rmSync } from "node:fs";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { createFakeSudo } from "./fake-sudo.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import type {
  AskAgentWire,
  AskEventsRes,
  AskHistoryRes,
} from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;
// A sudo request needs a sudo the office can probe.
const sudo = createFakeSudo();
afterAll(() => rmSync(sudo.dir, { recursive: true, force: true }));

afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, label: string, timeoutMs = 3000) {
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
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  const error = (parsed as { error?: { code?: string } } | null)?.error;
  return { status: res.status, code: error?.code, body: parsed };
}

// What the agent was sent, over all its sessions.
const sentTexts = (srv: TestServer, agentId: string) =>
  srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));

// Nil owns the office and manages Asker. Pat and Kim reach Asker's room; Sam
// reaches no room.
async function world() {
  server = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
    startServer: {
      pagerFetch: async () => new Response(null, { status: 204 }),
      webPushFetch: async () => new Response(null, { status: 201 }),
      sudoPath: sudo.path,
    },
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
    undefined,
    "claude",
    undefined,
    ownerId,
  );
  if (!asker) throw new Error("spawn Asker failed");
  const seed = async (name: string, rooms: string[]) => {
    const m = await srv.seedMember(name);
    const id = getUserByName(m.username)!.id;
    expect(updateUserById(id, { allowedRooms: rooms })).toBeTruthy();
    return { ...m, id, auth: { rawSessionId: m.rawSessionId } as Auth };
  };
  const pat = await seed("Pat", [room.id]);
  const kim = await seed("Kim", [room.id]);
  const sam = await seed("Sam", []);
  const nil = {
    ...owner,
    id: ownerId,
    auth: { rawSessionId: owner.rawSessionId } as Auth,
  };
  const agentAuth: Auth = { bearer: getAgentTokenRaw(asker.id)! };
  const base = `/api/agents/${asker.id}/asks`;
  return { srv, asker, nil, pat, kim, sam, agentAuth, base };
}
type W = Awaited<ReturnType<typeof world>>;

async function opened(w: W, json: Record<string, unknown>) {
  const r = await call(w.srv, "POST", w.base, w.agentAuth, json);
  expect([r.status, r.code]).toEqual([201, undefined]);
  return r.body as AskAgentWire;
}

const setPriority = (w: W, who: Auth, id: string, json: unknown) =>
  call(w.srv, "POST", `/api/asks/${id}/priority`, who, json);

// The ask as the agent reads it.
async function agentRead(w: W, id: string) {
  const r = await call(w.srv, "GET", `${w.base}/${id}`, w.agentAuth);
  expect(r.status).toBe(200);
  return r.body as AskAgentWire;
}

async function listed(w: W, who: Auth): Promise<AskMemberWire[]> {
  const r = await call(w.srv, "GET", "/api/asks", who);
  expect(r.status).toBe(200);
  return r.body as AskMemberWire[];
}

// The agent's ask log, newest first, without the seqs.
async function askLog(w: W) {
  const r = await call(w.srv, "GET", `${w.base}/events`, w.agentAuth);
  expect([r.status, r.code]).toEqual([200, undefined]);
  return (r.body as AskEventsRes).events.map(({ seq: _seq, ...e }) => e);
}

describe("the member changes an ask's priority", () => {
  it("a member it is for sets it for all: the wire, the lists and the agent's read show it, updatedAt stays, the agent is not messaged, and its log names the member once", async () => {
    const w = await world();
    const made = await opened(w, {
      text: "Rotate the keys?",
      member: [w.pat.username, w.kim.username],
      priority: "P3",
    });
    expect(made.priority).toBe("P3");
    const kimWs = await w.srv.connectWs(w.kim.rawSessionId);

    const r = await setPriority(w, w.pat.auth, made.id, { priority: "P0" });
    expect([r.status, r.code]).toEqual([200, undefined]);
    const wire = r.body as AskMemberWire;
    expect([wire.id, wire.priority, wire.updatedAt]).toEqual([
      made.id,
      "P0",
      made.updatedAt,
    ]);
    // Every member it is for gets it, in their list and as a push.
    const kims = (await listed(w, w.kim.auth)).find((e) => e.id === made.id);
    expect([kims?.priority, kims?.updatedAt]).toEqual(["P0", made.updatedAt]);
    await waitUntil(
      () =>
        (kimWs.messages as { type?: string; entry?: AskMemberWire }[]).some(
          (m) =>
            m.type === "ask_upserted" &&
            m.entry?.id === made.id &&
            m.entry.priority === "P0",
        ),
      "Kim's socket gets the ask at P0",
    );
    kimWs.close();
    const read = await agentRead(w, made.id);
    expect([read.priority, read.updatedAt]).toEqual(["P0", made.updatedAt]);

    // One edited event, by the member's name, with the priority before; no
    // user id on the wire.
    const log = await askLog(w);
    expect(log.map((e) => e.kind)).toEqual(["edited", "created"]);
    expect(log[0] as unknown).toEqual({
      askId: made.id,
      kind: "edited",
      at: expect.any(Number),
      by: w.pat.username,
      before: { priority: "P3" },
    });

    // The same value again writes nothing and records nothing.
    const same = await setPriority(w, w.kim.auth, made.id, { priority: "P0" });
    expect([same.status, (same.body as AskMemberWire).priority]).toEqual([
      200,
      "P0",
    ]);
    expect((await askLog(w)).map((e) => e.kind)).toEqual(["edited", "created"]);

    // The agent's later edit without priority keeps the member's; its own
    // event names no member.
    const edit = await call(
      w.srv,
      "PATCH",
      `${w.base}/${made.id}`,
      w.agentAuth,
      { text: "Rotate the keys today?" },
    );
    expect(edit.status).toBe(200);
    expect((await agentRead(w, made.id)).priority).toBe("P0");
    const afterEdit = await askLog(w);
    expect(afterEdit.map((e) => e.kind)).toEqual([
      "edited",
      "edited",
      "created",
    ]);
    expect(Object.keys(afterEdit[0]).includes("by")).toBe(false);
    expect((afterEdit[0] as { before?: unknown }).before).toEqual({
      prompt: "Rotate the keys?",
    });

    // No priority change reached the agent: the only message it got is the
    // answer below, which also shows the instrument sees a send.
    expect(sentTexts(w.srv, w.asker.id)).toEqual([]);
    const answer = await call(
      w.srv,
      "POST",
      `/api/asks/${made.id}/reply`,
      w.kim.auth,
      { text: "Yes", updatedAt: (await agentRead(w, made.id)).updatedAt },
    );
    expect(answer.status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.includes("Yes")),
      "the answer reaches the agent",
    );
    expect(
      sentTexts(w.srv, w.asker.id).filter((t) => /\bP0\b/.test(t)),
    ).toEqual([]);

    // The closed ask's events name the member too.
    const history = await call(w.srv, "GET", `${w.base}/history`, w.agentAuth);
    expect(history.status).toBe(200);
    const closed = (history.body as AskHistoryRes).asks.find(
      (a) => a.id === made.id,
    );
    const memberEdit = closed?.events.find(
      (e) => e.kind === "edited" && "by" in e,
    ) as { by?: string | null; byUserId?: string } | undefined;
    expect(memberEdit?.by).toBe(w.pat.username);
    expect(memberEdit && "byUserId" in memberEdit).toBe(false);
  });

  it("an answer to the card as it was before the change is still taken", async () => {
    const w = await world();
    const made = await opened(w, {
      text: "Ship it?",
      member: w.pat.username,
      priority: "P2",
    });
    const r = await setPriority(w, w.nil.auth, made.id, { priority: "P1" });
    expect(r.status).toBe(200);
    // Pat's card was drawn at made.updatedAt.
    const answer = await call(
      w.srv,
      "POST",
      `/api/asks/${made.id}/reply`,
      w.pat.auth,
      { text: "Ship", updatedAt: made.updatedAt },
    );
    expect([answer.status, answer.code]).toEqual([204, undefined]);
    expect(await listed(w, w.pat.auth)).toHaveLength(0);
  });

  it("refuses a value outside P0-P4 with 422 invalid_priority and changes nothing", async () => {
    const w = await world();
    const made = await opened(w, { text: "Rename it?", priority: "P3" });
    const outcomes: string[] = [];
    for (const json of [
      { priority: "P5" },
      { priority: "p1" },
      { priority: "" },
      { priority: null },
      { priority: 1 },
      {},
    ]) {
      const r = await setPriority(w, w.nil.auth, made.id, json);
      outcomes.push(`${JSON.stringify(json)} ${r.status} ${r.code}`);
    }
    expect(outcomes).toEqual([
      '{"priority":"P5"} 422 invalid_priority',
      '{"priority":"p1"} 422 invalid_priority',
      '{"priority":""} 422 invalid_priority',
      '{"priority":null} 422 invalid_priority',
      '{"priority":1} 422 invalid_priority',
      "{} 422 invalid_priority",
    ]);
    expect((await agentRead(w, made.id)).priority).toBe("P3");
    expect((await askLog(w)).map((e) => e.kind)).toEqual(["created"]);
  });

  it("an office owner changes another member's ask; a member who cannot answer it gets 404; a closed ask answers as closed", async () => {
    const w = await world();
    const made = await opened(w, {
      text: "Pat, rotate the keys?",
      member: [w.pat.username, w.kim.username],
      priority: "P3",
    });
    // Sam reaches no room and the ask is not for Sam.
    const sam = await setPriority(w, w.sam.auth, made.id, { priority: "P0" });
    expect([sam.status, sam.code]).toEqual([404, "not_found"]);
    expect((await agentRead(w, made.id)).priority).toBe("P3");
    // Nil owns the office: the ask shows to Nil as another member's.
    const nil = await setPriority(w, w.nil.auth, made.id, { priority: "P4" });
    expect([nil.status, (nil.body as AskMemberWire).priority]).toEqual([
      200,
      "P4",
    ]);
    expect((await agentRead(w, made.id)).priority).toBe("P4");
    // Kim answers; Pat's change comes too late and says who answered.
    const answer = await call(
      w.srv,
      "POST",
      `/api/asks/${made.id}/reply`,
      w.kim.auth,
      { text: "Done" },
    );
    expect(answer.status).toBe(204);
    const late = await setPriority(w, w.pat.auth, made.id, { priority: "P0" });
    expect([late.status, late.code]).toEqual([409, "ask_closed"]);
    // A made-up id is not found.
    const none = await setPriority(w, w.pat.auth, "0123456789abcdef", {
      priority: "P0",
    });
    expect([none.status, none.code]).toEqual([404, "not_found"]);
  });

  it("a paged ask keeps ringing after a change, and its ack still works", async () => {
    const w = await world();
    const made = await opened(w, {
      text: "Restart the box?",
      member: w.pat.username,
      page: true,
    });
    expect([made.priority, made.page?.state]).toEqual(["P1", "ringing"]);
    const r = await setPriority(w, w.pat.auth, made.id, { priority: "P0" });
    expect(r.status).toBe(200);
    const wire = r.body as AskMemberWire;
    expect([wire.priority, wire.page?.state]).toEqual(["P0", "ringing"]);
    const ack = await call(
      w.srv,
      "POST",
      `/api/asks/${made.id}/ack`,
      w.pat.auth,
    );
    expect([ack.status, (ack.body as AskMemberWire).page?.state]).toEqual([
      200,
      "acked",
    ]);
    expect((await agentRead(w, made.id)).priority).toBe("P0");
  });

  it("refuses a secret request and a sudo request with 409, and changes neither", async () => {
    const w = await world();
    const secret = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/secret-requests`,
      w.agentAuth,
      {
        name: "GH_TOKEN",
        hosts: ["api.github.com"],
        reason: "To open the pull request.",
      },
    );
    expect(secret.status).toBe(200);
    const sudoMade = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/sudo-requests`,
      w.agentAuth,
      { command: "apt-get install -y jq", reason: "To install jq." },
    );
    expect([sudoMade.status, sudoMade.code]).toEqual([200, undefined]);
    const asks = await listed(w, w.nil.auth);
    const secretAsk = asks.find((e) => e.secret);
    const sudoAsk = asks.find((e) => e.sudo);
    expect([!!secretAsk, !!sudoAsk]).toEqual([true, true]);
    const outcomes: string[] = [];
    for (const [label, entry] of [
      ["secret", secretAsk!],
      ["sudo", sudoAsk!],
    ] as const) {
      const r = await setPriority(w, w.nil.auth, entry.id, { priority: "P0" });
      outcomes.push(`${label} ${r.status}`);
    }
    expect(outcomes).toEqual(["secret 409", "sudo 409"]);
    const after = await listed(w, w.nil.auth);
    expect(
      after.filter((e) => e.secret || e.sudo).map((e) => e.priority ?? "none"),
    ).toEqual(["none", "none"]);
  });
});
