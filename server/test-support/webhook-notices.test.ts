// A webhook whose sender signs with a wrong secret tells somebody (task
// 5a0898d5), through the real server: POST /hooks/:id, the agent's session
// and chat, and the owner's asks. The rows and the daily limit are pinned in
// ../webhooks/refusals.test.ts, the choice of the receiver and the texts in
// ../webhook-notice.test.ts.
//
// Seam: startTestServer() with a FakeBackend and the webhookNow clock. Zero
// LLM. Copy is never matched: a notice is found by the hook's id, a chat line
// by its name.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { createHmac } from "crypto";
import { existsSync, readFileSync, readdirSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { askStore } from "../office-managers.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { webhookPageKey } from "../webhook-notice.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import { NOTICE_GAP_MS, REFUSALS_BEFORE_NOTICE } from "../webhooks/refusals.ts";
import type { AgentInfo, LogEntry, WebhookWire } from "../../shared/types.ts";

let server: TestServer | null = null;
const spies: { mockRestore(): void }[] = [];
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await server?.stop();
  server = null;
});

let clock = Date.now();

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const idOf = (name: string): string => getUserByName(name)!.id;

interface Office {
  srv: TestServer;
  morgan: string;
  alice: string;
  agent: AgentInfo;
}

// Owner Morgan, members Alice and Bea, and Alice's agent.
async function office(): Promise<Office> {
  clock = Date.now();
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
    startServer: { webhookNow: () => clock },
  });
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const roomId = srv.agentManager.getRooms()[0].id;
  const alice = await srv.seedMember("Alice");
  await srv.seedMember("Bea");
  for (const name of ["Alice", "Bea"])
    expect(updateUserById(idOf(name), { allowedRooms: [roomId] }).ok).toBe(
      true,
    );
  const agent = await srv.agentManager.spawn(
    "Maker",
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    "Alice",
    "codex",
  );
  if (!agent) throw new Error("spawn returned null");
  return {
    srv,
    morgan: morgan.rawSessionId,
    alice: alice.rawSessionId,
    agent,
  };
}

async function api(
  o: Office,
  method: string,
  path: string,
  caller: { rawSessionId?: string; bearer?: string },
  payload?: unknown,
): Promise<unknown> {
  const res = await o.srv.http(path, {
    method,
    headers: {
      ...(caller.bearer ? { Authorization: `Bearer ${caller.bearer}` } : {}),
      ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
    },
    rawSessionId: caller.rawSessionId,
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok)
    throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(body)}`);
  return body;
}

const byAgent = (o: Office) => ({ bearer: getAgentTokenRaw(o.agent.id)! });

async function makeHook(
  o: Office,
  name: string,
  caller: { rawSessionId?: string; bearer?: string },
  enabled = true,
): Promise<WebhookWire> {
  return (await api(o, "POST", "/api/webhooks", caller, {
    name,
    scheme: "github-hmac-sha256",
    // No delivery of these tests matches, so no delivery reaches the agent.
    rules: [{ event: "never" }],
    target: { kind: "agent", agentId: o.agent.id },
    enabled,
  })) as WebhookWire;
}

const setEnabled = (o: Office, hookId: string, enabled: boolean) =>
  api(
    o,
    "PATCH",
    `/api/webhooks/${hookId}`,
    { rawSessionId: o.morgan },
    { enabled },
  );

// What a stranger's request carries; none of it may reach a notice.
const CANARY = "stranger-canary";

async function refuse(
  o: Office,
  hookId: string,
  times = REFUSALS_BEFORE_NOTICE,
): Promise<void> {
  for (let i = 0; i < times; i++) {
    const res = await fetch(`${o.srv.baseUrl}/hooks/${hookId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Connection: "close",
        "X-GitHub-Event": CANARY,
        "X-GitHub-Delivery": CANARY,
        "X-Hub-Signature-256": `sha256=${CANARY}`,
      },
      body: JSON.stringify({ note: CANARY }),
    });
    await res.text();
    expect(res.status).toBe(401);
  }
}

// A delivery signed with the hook's secret of now. No rule takes it.
async function accept(o: Office, hookId: string): Promise<void> {
  const body = JSON.stringify({ at: clock });
  const signature = createHmac("sha256", webhookRegistry.readSecret(hookId)!)
    .update(body)
    .digest("hex");
  const res = await fetch(`${o.srv.baseUrl}/hooks/${hookId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Connection: "close",
      "X-GitHub-Event": "push",
      "X-Hub-Signature-256": `sha256=${signature}`,
    },
    body,
  });
  await res.text();
  expect(res.status).toBe(200);
}

// The open ask about the hook, of this member.
const askOf = (name: string, hookId: string) =>
  askStore!.openPaged(
    { kind: "office", feature: "webhooks", memberUserId: idOf(name) },
    webhookPageKey(hookId),
  );

// What the agent's sessions were sent that names the hook.
const notices = (o: Office, hookId: string): string[] =>
  o.srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === o.agent.id)
    .flatMap((s) => s.sent.map((m) => m.text))
    .filter((text) => text.includes(hookId));

// Every entry of the agent's chats on disk that names the hook.
function chatEntries(o: Office, hookName: string): LogEntry[] {
  const dir = join(o.srv.stateRoot, "logs", o.agent.id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf-8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as LogEntry),
    )
    .filter((e) => e.content.includes(hookName));
}

// The same in the chat as the office holds it now. A chat line is there when
// the request that wrote it answers, and on disk later, so a case that expects
// no line reads this one.
const shownLines = (o: Office, hookName: string): LogEntry[] =>
  o.srv.agentManager
    .getAgentLogs(o.agent.id)
    .filter((e) => e.content.includes(hookName));

// No live agent takes an office notice, as when it is stopped.
function agentTakesNoNotice(o: Office): void {
  const real = o.srv.agentManager.enqueueMessage;
  spies.push(
    spyOn(o.srv.agentManager, "enqueueMessage").mockImplementation(
      (agentId, message, opts) =>
        message.notice
          ? { ok: false, error: "agent_stopped", status: 409 }
          : real(agentId, message, opts),
    ),
  );
}

const giveTo = (o: Office, name: string) =>
  api(
    o,
    "PUT",
    `/api/agents/${o.agent.id}/manager`,
    { rawSessionId: o.morgan },
    { userId: idOf(name) },
  );

describe("a hook that refuses every delivery", () => {
  it("wakes the agent that made it once a day, with nothing of the request", async () => {
    const o = await office();
    const hook = await makeHook(o, "issues-in", byAgent(o));
    await refuse(o, hook.id, REFUSALS_BEFORE_NOTICE - 1);
    expect(shownLines(o, hook.name)).toEqual([]);
    await refuse(o, hook.id, 1);
    // The control of shownLines, for the cases that expect none.
    expect(shownLines(o, hook.name)).toHaveLength(1);
    await waitUntil(() => notices(o, hook.id).length > 0, "the notice");
    const [text] = notices(o, hook.id);
    expect(text).not.toContain(CANARY);
    // The chat shows one system line for it, and no message from the hook.
    await waitUntil(
      () => chatEntries(o, hook.name).length > 0,
      "the chat line",
    );
    const entries = chatEntries(o, hook.name);
    expect(entries.map((e) => e.kind)).toEqual(["system"]);
    expect(entries[0].content).not.toContain(CANARY);
    expect(askOf("Alice", hook.id)).toBeNull();

    // The same day: nothing.
    await refuse(o, hook.id);
    expect(shownLines(o, hook.name)).toHaveLength(1);
    clock += NOTICE_GAP_MS;
    await refuse(o, hook.id, 1);
    await waitUntil(
      () => notices(o, hook.id).length > 1,
      "the next day's notice",
    );
    expect(notices(o, hook.id)).toHaveLength(2);
  });

  it("opens an ask that rings nobody for a member's own hook; an accepted delivery, off and delete close it", async () => {
    const o = await office();
    const hook = await makeHook(o, "alice-own", { rawSessionId: o.alice });
    await refuse(o, hook.id);
    const ask = askOf("Alice", hook.id);
    expect(ask).not.toBeNull();
    expect(ask!.prompt).toContain(hook.name);
    expect(ask!.prompt).not.toContain(CANARY);
    // One send record per member it rings.
    expect(Object.keys(ask!.page!.delivery)).toEqual([]);
    expect(notices(o, hook.id)).toEqual([]);
    await accept(o, hook.id);
    expect(askOf("Alice", hook.id)).toBeNull();

    clock += NOTICE_GAP_MS;
    await refuse(o, hook.id);
    expect(askOf("Alice", hook.id)).not.toBeNull();
    // A change that leaves it on keeps the ask.
    await setEnabled(o, hook.id, true);
    expect(askOf("Alice", hook.id)).not.toBeNull();
    await setEnabled(o, hook.id, false);
    expect(askOf("Alice", hook.id)).toBeNull();
    // Off and on again does not lift the daily limit.
    await setEnabled(o, hook.id, true);
    await refuse(o, hook.id);
    expect(askOf("Alice", hook.id)).toBeNull();

    clock += NOTICE_GAP_MS;
    await refuse(o, hook.id, 1);
    expect(askOf("Alice", hook.id)).not.toBeNull();
    await api(o, "DELETE", `/api/webhooks/${hook.id}`, {
      rawSessionId: o.alice,
    });
    expect(askOf("Alice", hook.id)).toBeNull();
  });

  it("asks the owner when the agent does not take the notice, and its chat does not say it was told", async () => {
    const o = await office();
    const hook = await makeHook(o, "issues-in", byAgent(o));
    agentTakesNoNotice(o);
    await refuse(o, hook.id);
    expect(askOf("Alice", hook.id)).not.toBeNull();
    expect(shownLines(o, hook.name)).toEqual([]);
  });

  it("a member's ask closes when they are removed, and the heir's when the member comes back", async () => {
    const o = await office();
    const hook = await makeHook(o, "alice-own", { rawSessionId: o.alice });
    await refuse(o, hook.id);
    const aliceId = idOf("Alice");
    const alicesAsk = () =>
      askStore!.openPaged(
        { kind: "office", feature: "webhooks", memberUserId: aliceId },
        webhookPageKey(hook.id),
      );
    expect(alicesAsk()).not.toBeNull();
    const asMorgan = { rawSessionId: o.morgan };
    await api(o, "DELETE", "/api/users/Alice", asMorgan);
    expect(alicesAsk()).toBeNull();

    // The heir turns it on again; the sender still has the old secret.
    await setEnabled(o, hook.id, true);
    clock += NOTICE_GAP_MS;
    await refuse(o, hook.id);
    expect(askOf("Morgan", hook.id)).not.toBeNull();
    await api(
      o,
      "POST",
      `/api/removed-members/${aliceId}/restore`,
      asMorgan,
      {},
    );
    expect(webhookRegistry.get(hook.id)?.userId).toBe(aliceId);
    expect(askOf("Morgan", hook.id)).toBeNull();
  });
});

describe("a manager change gives the agent's hooks new secrets", () => {
  it("tells the agent once about all the hooks that are on, and starts their day", async () => {
    const o = await office();
    const first = await makeHook(o, "issues-in", byAgent(o));
    const second = await makeHook(o, "deploys-in", byAgent(o));
    const off = await makeHook(o, "paused-in", byAgent(o), false);
    await giveTo(o, "Bea");

    await waitUntil(() => notices(o, first.id).length > 0, "the notice");
    const [text] = notices(o, first.id);
    expect(notices(o, second.id)).toEqual([text]);
    expect(notices(o, off.id)).toEqual([]);
    // One chat line names both, and is no message.
    await waitUntil(
      () => chatEntries(o, first.name).length > 0,
      "the chat line",
    );
    const lines = chatEntries(o, first.name);
    expect(lines.map((e) => e.kind)).toEqual(["system"]);
    expect(lines[0].content).toContain(second.name);
    expect(chatEntries(o, off.name)).toEqual([]);
    for (const hook of [first, second])
      for (const name of ["Alice", "Bea"])
        expect(askOf(name, hook.id)).toBeNull();

    // The sender still has the old secret: no second notice that day.
    await refuse(o, first.id);
    clock += NOTICE_GAP_MS;
    await refuse(o, second.id, 1);
    expect(chatEntries(o, first.name)).toHaveLength(1);
    await refuse(o, first.id, 1);
    await waitUntil(
      () => notices(o, first.id).length > 1,
      "the next day's notice",
    );
    expect(notices(o, second.id)).toEqual([text]);
  });

  it("asks the new manager once per hook when the agent does not take it; an accepted delivery closes that ask", async () => {
    const o = await office();
    const first = await makeHook(o, "issues-in", byAgent(o));
    const second = await makeHook(o, "deploys-in", byAgent(o));
    agentTakesNoNotice(o);
    await refuse(o, first.id);
    expect(askOf("Alice", first.id)).not.toBeNull();
    await giveTo(o, "Bea");
    for (const hook of [first, second]) {
      expect(askOf("Bea", hook.id)?.prompt).toContain(hook.name);
      expect(askOf("Alice", hook.id)).toBeNull();
      expect(shownLines(o, hook.name)).toEqual([]);
    }
    await accept(o, first.id);
    expect(askOf("Bea", first.id)).toBeNull();
    expect(askOf("Bea", second.id)).not.toBeNull();
  });

  it("still tells about the hooks that moved before one failed", async () => {
    const o = await office();
    const first = await makeHook(o, "issues-in", byAgent(o));
    const second = await makeHook(o, "deploys-in", byAgent(o));
    const real = webhookRegistry.setOwner;
    spies.push(
      spyOn(webhookRegistry, "setOwner").mockImplementation((id, ...owner) => {
        if (id === second.id) throw new Error("disk full");
        return real(id, ...owner);
      }),
      spyOn(console, "error").mockImplementation(() => {}),
    );
    await giveTo(o, "Bea");
    expect(webhookRegistry.get(first.id)?.userId).toBe(idOf("Bea"));
    expect(webhookRegistry.get(second.id)?.userId).toBe(idOf("Alice"));
    await waitUntil(() => notices(o, first.id).length > 0, "the notice");
    expect(notices(o, second.id)).toEqual([]);
  });
});
