// Task 409ef2d6: after a restart the access tokens of the MCP servers with a
// sign-in are gone, and a session that started before the first refresh had
// its answer ran without those servers. A start now waits for that answer, a
// bounded time, at two places: the queue's flush and the early start for a
// call (session-wake.ts). A typed message, a skill and an engine command that
// find something to wait for go in the queue.
//
// Seam: createAgentManager + FakeBackend, the real registration store, token
// cache and OAuth client (createMcpOAuth) on the stub authorization server,
// whose answer the test holds. The secret proxy is a stand-in: its variables
// exist only once a token is cached, as in secret-proxy/runtime.ts.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OfficeState } from "../../shared/office-state.ts";
import { createAgentManager } from "../agent-manager.ts";
import { STATE_ROOT } from "../config.ts";
import { setSecretEnvironmentProvider } from "../env-loader.ts";
import { createMcpOAuth, type McpOAuthDeps } from "../mcp-oauth.ts";
import {
  listOAuthAccessTokens,
  resetOAuthTokens,
} from "../mcp-oauth-tokens.ts";
import { createMcpServerSources, setMcpFirstTokens } from "../mcp-servers.ts";
import type { SecretScope } from "../secret-store.ts";
import { FakeBackend } from "./fake-backend.ts";
import { ISSUER, MCP_URL, stubRig } from "./mcp-oauth-stub.ts";
import { settle } from "./settle.ts";
import { removeStateDir } from "./temp-state.ts";

const MEMBER = "tester";
const OFFICE: SecretScope = { kind: "office" };
const SKILL = "startwaitskill";
const SKILL_BODY = "START-WAIT-SKILL-BODY";
const NATIVE = "/simplify";
const PROXY = "http://127.0.0.1:1";
const SERVER = "isomux-mail";

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(5);
  }
}

const undo: (() => void)[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  const skillDir = join(STATE_ROOT, "skills", SKILL);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), SKILL_BODY);
  resetOAuthTokens();
  for (const level of ["log", "warn"] as const) {
    const spy = spyOn(console, level).mockImplementation(() => {});
    undo.push(() => spy.mockRestore());
  }
  const env = setSecretEnvironmentProvider(() =>
    listOAuthAccessTokens().length === 0
      ? null
      : {
          office: {},
          member: {},
          fixed: { HTTPS_PROXY: PROXY },
          gitCredentials: [],
          revision: "with-token",
        },
  );
  undo.push(() => setSecretEnvironmentProvider(env));
});
afterEach(() => {
  for (const one of undo.splice(0).reverse()) one();
  resetOAuthTokens();
});

// An office that just restarted: the server is signed in, its token is gone,
// and the first refresh runs until answer().
async function restarted(
  scope: SecretScope = OFFICE,
  deps: Partial<McpOAuthDeps> = {},
) {
  const rig = stubRig();
  const sources = createMcpServerSources();
  const base = {
    servers: sources.servers,
    secrets: sources.secrets,
    redirectUri: () => "https://office.example.test/api/mcp-oauth/callback",
  };
  const before = createMcpOAuth({ ...base, fetch: rig.fetch });
  const made = before.create(scope, {
    name: "mail",
    url: MCP_URL,
    secret: null,
    oauth: {},
  });
  expect(made.ok && made.change.ok).toBe(true);
  const started = await before.startSignIn(scope, "mail", "u-1");
  if (!started.ok) throw new Error(started.reason);
  const { code, state } = rig.authorize(started.authorizationUrl);
  const finished = await before.finishSignIn(
    "u-1",
    new URLSearchParams({ code, state }),
    () => true,
  );
  expect(finished.ok).toBe(true);
  resetOAuthTokens();

  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  undo.push(() => answer.resolve());
  const oauth = createMcpOAuth({
    ...base,
    fetch: async (url, init) => {
      const response = await rig.fetch(url, init);
      if (url === `${ISSUER}/token`) {
        asked.resolve();
        await answer.promise;
      }
      return response;
    },
    ...deps,
  });
  const previous = setMcpFirstTokens(oauth);
  undo.push(() => setMcpFirstTokens(previous));
  const refresh = oauth.refreshDue();
  await asked.promise;

  const fake = new FakeBackend({
    storedSessionState: "durable",
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
  undo.push(() => fake.sessions.forEach((s) => s.close()));
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: "room-a", name: "room-a", prompt: null }],
    }),
    initialRooms: [],
  });
  mgr.configureAgentTurnDeps();
  const spawn = async (name: string) => {
    const info = await mgr.spawn(
      name,
      STATE_ROOT,
      "default",
      undefined,
      undefined,
      "room-a",
      undefined,
      "opus",
      "high",
      undefined,
      "claude",
    );
    if (!info) throw new Error("spawn returned null");
    return info.id;
  };
  const queue = (id: string) =>
    mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [];
  const send = (id: string, text: string) =>
    void mgr.sendMessage(id, text, MEMBER);
  const sessionsOf = (id: string) =>
    fake.sessions.filter((s) => s.opts.agentId === id);
  const sentTo = (id: string) =>
    sessionsOf(id).flatMap((s) => s.sent.map((m) => m.text));
  // An agent whose session was released after one answer. That session
  // started before the restart, with nothing to wait for.
  const released = async (name: string) => {
    setMcpFirstTokens(null);
    const id = await spawn(name);
    send(id, "BEFORE");
    await waitUntil(() => sentTo(id).length === 1, "the turn before");
    await settle();
    expect(await mgr.demoteToLazy(id)).toBe(true);
    setMcpFirstTokens(oauth);
    return id;
  };
  return {
    mgr,
    spawn,
    released,
    queue,
    send,
    sessionsOf,
    sentTo,
    answer: async () => {
      answer.resolve();
      await refresh;
    },
  };
}

describe("a session start while the first refresh of its server runs", () => {
  const starts: [string, string, string][] = [
    ["a typed message", "HELLO", "HELLO"],
    ["a skill", `/${SKILL}`, SKILL_BODY],
    ["an engine command", NATIVE, NATIVE],
  ];
  for (const [name, typed, delivered] of starts) {
    // MUTANTS: flushQueue without the wait; the path of this row not queued
    // while something is to wait for (both die on the held session count).
    it(`${name} waits, then goes out once, with the server and the proxy variables`, async () => {
      const ctx = await restarted();
      const id = await ctx.spawn("Worker");
      ctx.send(id, typed);
      await settle();
      expect(ctx.sessionsOf(id)).toHaveLength(0);
      // It waits where the member sees it and can take it back.
      expect(ctx.queue(id)).toHaveLength(1);
      await ctx.answer();
      await waitUntil(() => ctx.sentTo(id).length === 1, "the send");
      const [session] = ctx.sessionsOf(id);
      expect(session.opts.mcpServers?.map((s) => s.name)).toEqual([SERVER]);
      expect(session.opts.env?.HTTPS_PROXY).toBe(PROXY);
      expect(session.sent[0].text).toContain(delivered);
      await settle();
      expect(ctx.sentTo(id)).toHaveLength(1);
      expect(ctx.sessionsOf(id)).toHaveLength(1);
    });
  }

  it("what is sent during the wait goes out in the order it was written, on one session", async () => {
    const ctx = await restarted();
    const id = await ctx.spawn("Worker");
    for (const text of ["ONE", `/${SKILL}`, NATIVE, "TWO"]) {
      ctx.send(id, text);
      // A command is looked up before it is queued.
      await settle();
    }
    expect(ctx.sessionsOf(id)).toHaveLength(0);
    await ctx.answer();
    await waitUntil(() => ctx.sentTo(id).join().includes("TWO"), "the last");
    const all = ctx.sentTo(id).join("\n");
    const at = ["ONE", SKILL_BODY, NATIVE, "TWO"].map((t) => all.indexOf(t));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(ctx.sessionsOf(id)).toHaveLength(1);
  });

  // MUTANT: no flushStillWanted after the wait (dies: a session starts for the
  // killed agent, or for an empty queue).
  it("a message taken back and a killed agent start nothing; the other agent's message goes out", async () => {
    const ctx = await restarted();
    const [taken, killed, other] = [
      await ctx.spawn("Taken"),
      await ctx.spawn("Killed"),
      await ctx.spawn("Other"),
    ];
    for (const id of [taken, killed, other]) ctx.send(id, "HELLO");
    await settle();
    // The enabling condition: all three wait.
    expect([taken, killed, other].map((id) => ctx.queue(id).length)).toEqual([
      1, 1, 1,
    ]);
    ctx.mgr.cancelQueued(taken, ctx.queue(taken)[0].id);
    await ctx.mgr.kill(killed);
    await ctx.answer();
    await waitUntil(() => ctx.sentTo(other).length === 1, "the other's send");
    await settle();
    expect(ctx.sessionsOf(taken)).toHaveLength(0);
    expect(ctx.sessionsOf(killed)).toHaveLength(0);
    // The agent whose message was taken back is not stuck.
    ctx.send(taken, "MARKER");
    await waitUntil(() => ctx.sentTo(taken).length === 1, "the marker");
    expect(ctx.sentTo(taken)[0]).toEndWith("MARKER");
  });

  it("with no answer in time the session starts without the server", async () => {
    const ctx = await restarted(OFFICE, { startWaitMs: 60 });
    const id = await ctx.spawn("Worker");
    ctx.send(id, "HELLO");
    await waitUntil(() => ctx.sentTo(id).length === 1, "the send");
    expect(ctx.sessionsOf(id)[0].opts.mcpServers).toEqual([]);
  });
});

// Task b8ae3a53: a call starts a released session with no message and no flush.
describe("a call while the first refresh of the agent's server runs", () => {
  // MUTANT: startForCall without the wait (dies on the held session count).
  it("starts the session when the token is there, with the server and no turn", async () => {
    const ctx = await restarted();
    const id = await ctx.released("Worker");
    ctx.mgr.wakeForCall(id);
    await settle();
    expect(ctx.sessionsOf(id)).toHaveLength(1);
    await ctx.answer();
    await waitUntil(() => ctx.sessionsOf(id).length === 2, "the early start");
    const session = ctx.sessionsOf(id)[1];
    expect(session.opts.mcpServers?.map((s) => s.name)).toEqual([SERVER]);
    expect(session.opts.env?.HTTPS_PROXY).toBe(PROXY);
    await settle();
    expect(session.sent).toHaveLength(0);
    ctx.send(id, "HELLO");
    await waitUntil(() => session.sent.length === 1, "the first words");
    expect(ctx.sessionsOf(id)).toHaveLength(2);
  });

  // Also a second call: the flush and both calls wait for the same token.
  it("and words that come in the wait share one session with the server", async () => {
    const ctx = await restarted();
    const id = await ctx.released("Worker");
    ctx.mgr.wakeForCall(id);
    ctx.mgr.wakeForCall(id);
    await settle();
    void ctx.mgr.sendMessage(id, "HELLO", MEMBER, undefined, undefined, {
      call: true,
    });
    await settle();
    // The enabling condition: the words wait too.
    expect(ctx.queue(id)).toHaveLength(1);
    expect(ctx.sessionsOf(id)).toHaveLength(1);
    await ctx.answer();
    await waitUntil(() => ctx.sentTo(id).length === 2, "the words");
    await settle();
    expect(ctx.sentTo(id)).toHaveLength(2);
    expect(ctx.sessionsOf(id)).toHaveLength(2);
    const [, session] = ctx.sessionsOf(id);
    expect(session.opts.mcpServers?.map((s) => s.name)).toEqual([SERVER]);
    expect(session.sent[0].text).toEndWith("HELLO");
  });

  // MUTANT: no resumableForCall after the wait (dies: a session starts for the
  // killed agent or on the old conversation).
  it("starts nothing for an agent killed, or moved to a new conversation, in the wait", async () => {
    const ctx = await restarted();
    const killed = await ctx.released("Killed");
    const cleared = await ctx.released("Cleared");
    const other = await ctx.released("Other");
    for (const id of [killed, cleared, other]) ctx.mgr.wakeForCall(id);
    await settle();
    await ctx.mgr.kill(killed);
    await ctx.mgr.newConversation(cleared);
    await ctx.answer();
    await waitUntil(() => ctx.sessionsOf(other).length === 2, "the other");
    await settle();
    expect(ctx.sessionsOf(killed)).toHaveLength(1);
    expect(ctx.sessionsOf(cleared)).toHaveLength(1);
  });

  it("starts the session without the server when no answer comes in time", async () => {
    const ctx = await restarted(OFFICE, { startWaitMs: 60 });
    const id = await ctx.released("Worker");
    ctx.mgr.wakeForCall(id);
    await waitUntil(() => ctx.sessionsOf(id).length === 2, "the early start");
    expect(ctx.sessionsOf(id)[1].opts.mcpServers).toEqual([]);
  });
});

describe("a session start that does not wait, while a refresh is held", () => {
  // MUTANT: a wait on every pending registration, not on the agent's own.
  it("of an agent whose member has no such server", async () => {
    const ctx = await restarted({ kind: "user", userId: "u-someone-else" });
    const id = await ctx.spawn("Worker");
    ctx.send(id, "HELLO");
    await waitUntil(() => ctx.sentTo(id).length === 1, "the send");
  });

  // MUTANT: startWaits without the access check: these agents get no member
  // server, so they have nothing to wait for.
  it("of an agent below Standard", async () => {
    const ctx = await restarted();
    const id = await ctx.spawn("Worker");
    await ctx.mgr.setAccess(id, { access: "chat" });
    ctx.send(id, "HELLO");
    await waitUntil(() => ctx.sentTo(id).length === 1, "the send");
    expect(ctx.sessionsOf(id)[0].opts.access).toBe("chat");
  });
});
