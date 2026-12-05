// The recipient_not_found 404 of agents.sendMessage names the agents that
// wrote to the caller (task 9b6ba21e). A model that mixed up two ids (the
// nightly of 2026-12-04 spliced its own timestamp onto the writer's suffix)
// then sees the id it meant. Only agents that wrote to the caller are named:
// it already got their ids and names in a delivery label.
//
// Seam: startTestServer() with the default FakeBackend, which completes each
// turn, so a queued message is delivered and records the reply right
// (heardFrom). The ranking itself is server/recipient-hint.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import type { AgentInfo } from "../../shared/types.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await sleep(10);
  }
}

async function spawn(
  srv: TestServer,
  name: string,
  roomId: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

async function send(
  srv: TestServer,
  fromAgentId: string,
  toAgentId: string,
  text: string,
): Promise<{ status: number; code?: string; message: string }> {
  const res = await srv.http(`/api/agents/${toAgentId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAgentTokenRaw(fromAgentId)}`,
    },
    body: JSON.stringify({ text }),
  });
  const body = (await res.json()) as {
    error?: { code?: string; message?: string };
  };
  return {
    status: res.status,
    code: body.error?.code,
    message: body.error?.message ?? "",
  };
}

describe("agents.sendMessage to an unknown id", () => {
  it("names the agents that wrote to the caller, never one that did not; a caller nobody wrote to gets no names", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Nil");
    const room = srv.agentManager.getRooms()[0].id;
    // Three agents: a hint drawn from every agent instead of the writers
    // fits the default three and names Cole.
    const bea = await spawn(srv, "Bea", room);
    const cole = await spawn(srv, "Cole", room);
    // A later millisecond than Bea, so the spliced id below is nobody's.
    await sleep(5);
    const asker = await spawn(srv, "Asker", room);

    // Bea writes to Asker; Cole never does.
    expect((await send(srv, bea.id, asker.id, "from Bea")).status).toBe(200);
    await waitUntil(
      () => srv.agentManager.agentHeardFrom(asker.id, bea.id),
      "Asker heard from Bea",
    );
    expect(srv.agentManager.agentHeardFrom(asker.id, cole.id)).toBe(false);

    // Asker's timestamp with Bea's suffix, as in the nightly.
    const askerTs = asker.id.split("-")[1];
    const beaSuffix = bea.id.split("-")[2];
    const spliced = `agent-${askerTs}-${beaSuffix}`;
    expect(srv.agentManager.getAgent(spliced)).toBeUndefined();

    const miss = await send(srv, asker.id, spliced, "reply");
    expect(miss.status).toBe(404);
    expect(miss.code).toBe("recipient_not_found");
    expect(miss.message).toContain(bea.id);
    expect(miss.message).toContain(bea.name);
    expect(miss.message).not.toContain(cole.id);
    expect(miss.message).not.toContain(cole.name);

    // Cole: nobody wrote to it, so its 404 names nobody.
    const bare = await send(srv, cole.id, spliced, "reply");
    expect(bare.status).toBe(404);
    expect(bare.code).toBe("recipient_not_found");
    for (const agent of [bea, asker]) {
      expect(bare.message).not.toContain(agent.id);
    }
  });
});
