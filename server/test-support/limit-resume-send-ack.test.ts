// Task 7357b4b9: an agent that messages an agent a usage limit stopped learns
// from the send's ack that the message waits for the reset. The ack carries
// limitResetsAt (ISO, the reset, not the resume's fire time) while the
// receiver has a pending resume after a usage limit (server/limit-resume.ts),
// and no such field otherwise. The resume itself: limit-resume.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { LIMIT_RESUME_DELAY_MS } from "../limit-resume.ts";
import { loadAgents } from "../persistence.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const DAY = 24 * 60 * 60 * 1000;
// A whole second, three days out.
const RESET = Math.ceil((Date.now() + 3 * DAY) / 1000) * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

// A member's "work" turn stops on a usage limit that resets at RESET; any
// other turn stays open.
function limitedBackend(): FakeBackend {
  return new FakeBackend({
    session: {
      onSend: (text, _a, s) => {
        if (!text.endsWith("work")) {
          s.push({ kind: "assistant_text", text: "..." });
          return;
        }
        s.push({ kind: "usage_limit_stop", resetsAtMs: RESET });
        s.completeTurn();
      },
    },
  });
}

async function spawnAgent(srv: TestServer, name: string) {
  const rooms = srv.agentManager.getRooms?.() ?? [];
  const roomId = (rooms[0] as { id: string } | undefined)?.id;
  if (!roomId) throw new Error("no rooms");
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

async function post(
  srv: TestServer,
  receiverId: string,
  auth: { senderId: string } | { rawSessionId: string },
  text: string,
) {
  const res = await srv.http(`/api/agents/${receiverId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...("senderId" in auth
        ? { Authorization: `Bearer ${getAgentTokenRaw(auth.senderId)}` }
        : {}),
    },
    body: JSON.stringify({ text }),
    ...("rawSessionId" in auth ? { rawSessionId: auth.rawSessionId } : {}),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const pendingResume = (id: string) =>
  loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id)?.limitResumeAt;

describe("an agent's send to an agent a usage limit stopped", () => {
  it("is acked with the reset while the receiver waits for it, and without it otherwise", async () => {
    server = await startTestServer({ fakeBackend: limitedBackend() });
    const owner = await server.seedOwner();
    const limited = await spawnAgent(server, "Limited");
    const free = await spawnAgent(server, "Free");
    const sender = await spawnAgent(server, "Sender");

    const work = await post(
      server,
      limited.id,
      { rawSessionId: owner.rawSessionId },
      "work",
    );
    expect(work.status).toBeLessThan(400);
    // The enabling condition: the receiver has a pending resume.
    await waitUntil(
      () => pendingResume(limited.id) === RESET + LIMIT_RESUME_DELAY_MS,
      "resume armed",
    );

    const toLimited = await post(
      server,
      limited.id,
      { senderId: sender.id },
      "please review",
    );
    expect(toLimited.status).toBeLessThan(400);
    expect(typeof toLimited.body.messageId).toBe("string");
    expect(toLimited.body.limitResetsAt).toBe(new Date(RESET).toISOString());

    // A receiver with no pending resume: no field.
    const toFree = await post(
      server,
      free.id,
      { senderId: sender.id },
      "please review",
    );
    expect(toFree.status).toBeLessThan(400);
    expect(typeof toFree.body.messageId).toBe("string");
    expect(toFree.body).not.toHaveProperty("limitResetsAt");
  });
});
