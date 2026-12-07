// An agent in the lobby opens asks (task 62bd3c16). The ask audience reads
// room access as canAccess does, so the lobby counts: every member reaches
// it, as for room access. A room-limited API token never holds the lobby, so
// it still sees no lobby ask, and an ordinary room keeps its grants.
// FakeBackend only.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { LOBBY_ROOM_ID, type AskEntry } from "../../shared/types.ts";
import type {
  ApiTokenCreateRes,
  AskAgentWire,
} from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
});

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
  const code = (parsed as { error?: { code?: string } } | null)?.error?.code;
  return { status: res.status, code, body: parsed };
}

function backend(): FakeBackend {
  return new FakeBackend({
    storedSessionState: "durable",
    session: {
      onSend: (_text, _a, s) => {
        s.completeTurn({ text: "ok" });
      },
    },
  });
}

// Nil owns the office and manages Greeter in the lobby and Worker in room R.
// Pat has a grant to R, Sam has no grant, Hid has no grant and hides the
// lobby.
async function world() {
  server = await startTestServer({ fakeBackend: backend() });
  const srv = server;
  srv.agentManager.ensureLobby();
  const owner = await srv.seedOwner("Nil");
  const nilId = getUserByName(owner.username)!.id;
  const roomR = srv.agentManager.getOrdinaryRooms()[0].id;
  const spawn = async (name: string, roomId: string) => {
    const agent = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      undefined,
      undefined,
      roomId,
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      nilId,
    );
    if (!agent) throw new Error(`spawn ${name} failed`);
    return agent;
  };
  const greeter = await spawn("Greeter", LOBBY_ROOM_ID);
  const worker = await spawn("Worker", roomR);
  // Enabling: Greeter sits in the lobby, Worker in an ordinary room.
  expect([greeter.roomId, worker.roomId]).toEqual([LOBBY_ROOM_ID, roomR]);
  const seed = async (name: string, rooms: string[], hidden: string[]) => {
    const m = await srv.seedMember(name);
    const id = getUserByName(m.username)!.id;
    expect(updateUserById(id, { allowedRooms: rooms, hidden }).ok).toBe(true);
    return { username: m.username, id, auth: { rawSessionId: m.rawSessionId } };
  };
  const pat = await seed("Pat", [roomR], []);
  const sam = await seed("Sam", [], []);
  const hid = await seed("Hid", [], [LOBBY_ROOM_ID]);
  const nil = {
    username: owner.username,
    id: nilId,
    auth: { rawSessionId: owner.rawSessionId } as Auth,
  };
  const as = (agentId: string): Auth => ({
    bearer: getAgentTokenRaw(agentId)!,
  });
  return { srv, roomR, greeter, worker, nil, pat, sam, hid, as };
}
type W = Awaited<ReturnType<typeof world>>;
type Who = { auth: Auth };

const openAsk = (w: W, agentId: string, json: Record<string, unknown>) =>
  call(w.srv, "POST", `/api/agents/${agentId}/asks`, w.as(agentId), json);

async function opened(w: W, agentId: string, json: Record<string, unknown>) {
  const r = await openAsk(w, agentId, json);
  expect([r.status, r.code]).toEqual([201, undefined]);
  return r.body as AskAgentWire;
}

// The ids of the open asks a viewer sees (a secret request by its id).
async function seen(w: W, who: Who): Promise<string[]> {
  const r = await call(w.srv, "GET", "/api/asks", who.auth);
  expect(r.status).toBe(200);
  return (r.body as AskEntry[]).map((e) => e.secret?.requestId ?? e.id);
}

const sorted = (xs: readonly string[] | undefined) => [...(xs ?? [])].sort();

describe("an agent in the lobby opens asks", () => {
  it("a personal ask goes to its manager, who sees it and answers it", async () => {
    const w = await world();
    const made = await opened(w, w.greeter.id, { text: "Ready?" });
    expect(made.member).toBe(w.nil.username);
    expect(await seen(w, w.nil)).toEqual([made.id]);
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${made.id}/reply`,
      w.nil.auth,
      {
        text: "yes",
      },
    );
    expect(r.status).toBe(204);
    expect(await seen(w, w.nil)).toEqual([]);
  });

  it("names a member with no grant, who sees it and answers it, with a link to the lobby agent's chat", async () => {
    const w = await world();
    const made = await opened(w, w.greeter.id, {
      text: "Can you check?",
      member: w.sam.username,
      link: `/agents/${w.greeter.id}`,
    });
    expect(made.member).toBe(w.sam.username);
    expect(await seen(w, w.sam)).toEqual([made.id]);
    // Pat is not named: the lobby does not make an ask everyone's.
    expect(await seen(w, w.pat)).toEqual([]);
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${made.id}/reply`,
      w.sam.auth,
      {
        text: "done",
      },
    );
    expect(r.status).toBe(204);
  });

  it("a room ask goes to every member who does not hide the lobby", async () => {
    const w = await world();
    const made = await opened(w, w.greeter.id, {
      text: "Anyone around?",
      room: true,
    });
    expect([made.room, sorted(made.members)]).toEqual([
      true,
      sorted([w.nil.username, w.pat.username, w.sam.username]),
    ]);
    for (const who of [w.nil, w.pat, w.sam])
      expect(await seen(w, who)).toEqual([made.id]);
    expect(await seen(w, w.hid)).toEqual([]);
  });

  it("an office secret request goes to the office owner", async () => {
    const w = await world();
    const r = await call(
      w.srv,
      "POST",
      `/api/agents/${w.greeter.id}/secret-requests`,
      w.as(w.greeter.id),
      {
        name: "OFFICE_TOKEN",
        hosts: ["api.github.com"],
        reason: "To open the pull request.",
        scope: "office",
      },
    );
    expect([r.status, r.code]).toEqual([200, undefined]);
    const requestId = (r.body as { requestId: string }).requestId;
    expect(await seen(w, w.nil)).toEqual([requestId]);
  });

  it("a member's API token limited to other rooms does not see a lobby ask", async () => {
    const w = await world();
    const minted = await call(w.srv, "POST", "/api/me/api-tokens", w.pat.auth, {
      name: "Script",
      expiresInDays: 30,
      limits: { rooms: [w.roomR] },
    });
    expect(minted.status).toBe(201);
    const token: Who = {
      auth: { bearer: (minted.body as ApiTokenCreateRes).token },
    };
    const lobbyAsk = await opened(w, w.greeter.id, {
      text: "Lobby?",
      member: w.pat.username,
    });
    const roomAsk = await opened(w, w.worker.id, {
      text: "Room R?",
      member: w.pat.username,
    });
    // Enabling: the session sees both, and the token sees the ask in R.
    expect(sorted(await seen(w, w.pat))).toEqual(
      sorted([lobbyAsk.id, roomAsk.id]),
    );
    expect(await seen(w, token)).toEqual([roomAsk.id]);
  });

  it("an agent in an ordinary room still cannot name a member with no grant to it", async () => {
    const w = await world();
    const r = await openAsk(w, w.worker.id, {
      text: "Can you check?",
      member: w.sam.username,
    });
    expect([r.status, r.code]).toEqual([422, "member_no_access"]);
    expect(await seen(w, w.sam)).toEqual([]);
  });
});
