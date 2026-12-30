// An agent's own voice (task 0aa92b5d) on the server: PATCH /api/agents/:id
// changes one provider's name at a time, the pages hear of it, and it outlives
// a restart and a kill with a revive. Who may change it on another member's
// agent is server/identity/member-reach.test.ts. Seam: startTestServer().

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { errCode, req, spawnAt } from "./routes-agents-fixture.ts";
import { loadAgentHistory, loadAgents } from "../persistence.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo } from "../../shared/types.ts";
import type { AgentVoiceNames } from "../../shared/voice.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const BOTH: AgentVoiceNames = { google: "Puck", openai: "cedar" };

async function officeWithAgent(
  opts?: Parameters<typeof startTestServer>[0],
): Promise<{
  srv: TestServer;
  agent: AgentInfo;
  rawSessionId: string;
  patch: (body: object) => ReturnType<typeof req>;
}> {
  const srv = await startTestServer(opts);
  server = srv;
  const { rawSessionId } = await srv.seedOwner("Morgan");
  const agent = await spawnAt(srv, "X", srv.agentManager.getRooms()[0].id, 0);
  const patch = (body: object) =>
    req(srv, "PATCH", `/api/agents/${agent.id}`, { body, rawSessionId });
  return { srv, agent, rawSessionId, patch };
}

const voicesOf = (srv: TestServer, id: string) =>
  srv.agentManager.getAgent(id)?.voiceNames ?? {};
// Gives the agent a live session, which a model edit replaces.
async function wake(srv: TestServer, id: string) {
  srv.agentManager.enqueueMessage(id, {
    sender: { kind: "user", username: "tester" },
    text: "wake",
  });
  const deadline = Date.now() + 2000;
  while (srv.agentManager.getCurrentSessionId(id) === null) {
    if (Date.now() > deadline) throw new Error("the agent did not wake");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const stored = (id: string) => ({
  office: loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id)!,
  history: loadAgentHistory()[id],
});

describe("PATCH voiceNames", () => {
  it("sets and clears each provider on its own; the answer, the open pages and the files follow, and no name stores nothing", async () => {
    const { srv, agent, rawSessionId, patch } = await officeWithAgent();
    const sock = await srv.connectWs(rawSessionId);
    const steps: [object, AgentVoiceNames][] = [
      [{ google: "Puck" }, { google: "Puck" }],
      [{ openai: "cedar" }, BOTH],
      [{ google: null }, { openai: "cedar" }],
      [{ openai: null }, {}],
    ];
    for (const [change, after] of steps) {
      const res = await patch({ voiceNames: change });
      expect({
        change,
        status: res.status,
        answer: (res.body as { agent: AgentInfo }).agent.voiceNames,
      }).toEqual({ change, status: 200, answer: after });
      const { office, history } = stored(agent.id);
      if (Object.keys(after).length > 0) {
        expect(office.voiceNames).toEqual(after);
        expect(history.voiceNames).toEqual(after);
      } else {
        expect(office).not.toHaveProperty("voiceNames");
        expect(history).not.toHaveProperty("voiceNames");
      }
    }
    // A change that alters nothing tells nobody. The rename marks the end.
    expect((await patch({ voiceNames: { google: null } })).status).toBe(200);
    expect((await patch({ voiceNames: {} })).status).toBe(200);
    expect((await patch({ name: "End" })).status).toBe(200);
    const updates = () =>
      (
        sock.messages as { type: string; changes: Partial<AgentInfo> }[]
      ).flatMap((m) => (m.type === "agent_updated" ? [m.changes] : []));
    const deadline = Date.now() + 2000;
    while (!updates().some((c) => c.name === "End")) {
      if (Date.now() > deadline) throw new Error("no rename on the socket");
      await new Promise((r) => setTimeout(r, 5));
    }
    // As the wire carries it: a cleared voice comes as an empty object, since
    // JSON drops an undefined and the page would keep the old one.
    expect(
      updates().flatMap((c) => ("voiceNames" in c ? [c.voiceNames] : [])),
    ).toEqual(steps.map(([, after]) => after));
  });

  it("refuses what is not a provider's own voice, and then changes nothing of the edit", async () => {
    const { srv, agent, patch } = await officeWithAgent();
    expect((await patch({ voiceNames: BOTH })).status).toBe(200);
    expect(voicesOf(srv, agent.id)).toEqual(BOTH);
    const rows: [unknown, string][] = [
      [null, "invalid_request"],
      ["Puck", "invalid_request"],
      [[], "invalid_request"],
      [{ acme: "Puck" }, "invalid_request"],
      [{ google: "Leda", acme: null }, "invalid_request"],
      [{ google: "Robot" }, "invalid_voice"],
      [{ google: "marin" }, "invalid_voice"],
      [{ google: 7 }, "invalid_voice"],
      [{ google: "Leda", openai: "Leda" }, "invalid_voice"],
    ];
    for (const [voiceNames, code] of rows) {
      const res = await patch({ name: "Renamed", voiceNames });
      const now = srv.agentManager.getAgent(agent.id)!;
      expect({
        voiceNames,
        status: res.status,
        code: errCode(res.body),
        name: now.name,
        now: now.voiceNames,
      }).toEqual({ voiceNames, status: 422, code, name: "X", now: BOTH });
    }
  });

  it("an engine switch in the same edit takes the voice too", async () => {
    const { srv, agent, patch } = await officeWithAgent();
    const res = await patch({
      agentType: "codex",
      modelFamily: "gpt-5.5",
      voiceNames: BOTH,
    });
    expect(res.status).toBe(200);
    expect(srv.agentManager.getAgent(agent.id)?.agentType).toBe("codex");
    expect(voicesOf(srv, agent.id)).toEqual(BOTH);
  });

  // The edit waits for the new session. What another member saves in that time
  // was already told to every page.
  it("an edit that fails gives back its own voice, and not one that was saved while it waited", async () => {
    for (const own of [false, true]) {
      const { srv, agent, patch } = await officeWithAgent();
      expect((await patch({ voiceNames: { google: "Puck" } })).status).toBe(
        200,
      );
      await wake(srv, agent.id);
      let failed = 0;
      const fail = () => {
        failed++;
        if (!own)
          void srv.agentManager.editAgent(agent.id, {
            voiceNames: { openai: "cedar" },
          });
        throw new Error("injected: no session");
      };
      srv.fakeBackend.resumeSession = fail;
      srv.fakeBackend.createSession = fail;
      const res = await patch({
        modelFamily: "haiku",
        ...(own ? { voiceNames: { google: "Leda" } } : {}),
      });
      expect({ own, code: errCode(res.body), failed: failed > 0 }).toEqual({
        own,
        code: "edit_failed",
        failed: true,
      });
      expect(srv.agentManager.getAgent(agent.id)?.modelFamily).not.toBe(
        "haiku",
      );
      expect(voicesOf(srv, agent.id)).toEqual(own ? { google: "Puck" } : BOTH);
      await srv.stop();
      server = null;
    }
  });

  // Its event is held until the new session is there, so it goes out last.
  it("an edit that waited does not tell the pages an older voice of the other provider", async () => {
    const { srv, agent, rawSessionId, patch } = await officeWithAgent();
    await wake(srv, agent.id);
    const sock = await srv.connectWs(rawSessionId);
    const backend = srv.fakeBackend;
    let meanwhile = 0;
    for (const method of ["resumeSession", "createSession"] as const) {
      const real = backend[method].bind(backend) as (...a: unknown[]) => never;
      backend[method] = (...args: unknown[]) => {
        if (meanwhile++ === 0)
          void srv.agentManager.editAgent(agent.id, {
            voiceNames: { openai: "cedar" },
          });
        return real(...args);
      };
    }
    const res = await patch({
      modelFamily: "haiku",
      voiceNames: { google: "Puck" },
    });
    expect({ status: res.status, waited: meanwhile > 0 }).toEqual({
      status: 200,
      waited: true,
    });
    const told = () =>
      (
        sock.messages as { type: string; changes: Partial<AgentInfo> }[]
      ).flatMap((m) =>
        m.type === "agent_updated" && m.changes.voiceNames ? [m.changes] : [],
      );
    const deadline = Date.now() + 2000;
    while (!told().some((c) => c.modelFamily)) {
      if (Date.now() > deadline) throw new Error("no edit on the socket");
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(told().length).toBe(2);
    expect(told().at(-1)).toMatchObject({
      modelFamily: "haiku",
      voiceNames: BOTH,
    });
    expect(voicesOf(srv, agent.id)).toEqual(BOTH);
  });
});

// The route awaits its folder and model checks before the edit, so a merge
// before that point would lose what another member saves meanwhile.
it("the office state merges a change into the voices the agent has at that moment", () => {
  const state = new OfficeState({
    rooms: [{ id: "r1", name: "R", prompt: null }] as never,
  });
  state.addExistingAgent({
    id: "a1",
    name: "X",
    desk: 0,
    roomId: "r1",
    voiceNames: { google: "Puck" },
  } as AgentInfo);
  const events = state.editAgent("a1", { voiceNames: { openai: "cedar" } });
  expect(events).toEqual([
    { type: "agent_updated", agentId: "a1", changes: { voiceNames: BOTH } },
  ]);
  expect(state.getAgent("a1")?.voiceNames).toEqual(BOTH);
});

describe("the voice lasts", () => {
  it("through a kill and a revive, and a restart; a stored name that is no voice now reads as not picked", async () => {
    // No session id, so the revive starts fresh.
    const { srv, agent, patch } = await officeWithAgent({
      fakeBackend: new FakeBackend({ session: { autoSystemInit: false } }),
    });
    expect((await patch({ voiceNames: BOTH })).status).toBe(200);
    await srv.agentManager.kill(agent.id);
    expect(srv.agentManager.getAgent(agent.id)).toBeUndefined();
    const back = await srv.agentManager.revive(agent.id, agent.roomId, 0);
    expect(back.ok).toBe(true);
    expect(voicesOf(srv, agent.id)).toEqual(BOTH);

    const file = join(srv.stateRoot, "agents.json");
    server = await srv.restart({
      beforeBoot: () => {
        const before = readFileSync(file, "utf8");
        const after = before.replace('"cedar"', '"retired"');
        expect(after).not.toBe(before);
        writeFileSync(file, after);
      },
    });
    expect(voicesOf(server, agent.id)).toEqual({ google: "Puck" });
  });
});
