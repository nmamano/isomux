// What a personal API token sends, and what an agent writes to it, is decided
// inside the token store lock, right before the effect (task 61c3af30). The
// lock is one FIFO chain for every token, so a request can wait there while
// the office changes: its member loses the agent's room, the agent moves out
// of the token's rooms, rises past the token's pack, or passes to another
// manager. The checks then run again on the office as it is, and a refusal
// sends nothing, logs nothing and grants no reply right. An agent also writes
// to its member's token only from a room the member can access now, as asks
// do. The model is formal/api-tokens (gaps sendQueueStale, inboxQueueStale,
// inboxOutsideReach). All requests drive the real HTTP server.
//
// The lock is held through the public API: a send on another token whose
// delivery waits for the test. A spy on the token store entry points shows
// when the request under test is queued behind it.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { apiTokenPageKey } from "../api-token-refusal-notice.ts";
import * as apiTokens from "../api-tokens.ts";
import { askStore } from "../office-managers.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import type { UserSendAcceptance } from "../internal-types.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { API_TOKEN_REPLIES_ONLY } from "../../shared/identity.ts";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import type {
  ApiTokenCreateRes,
  ApiTokenInboxDrainRes,
} from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;
const restores: (() => void)[] = [];
afterEach(async () => {
  for (const restore of restores.splice(0)) restore();
  await server?.stop();
  server = null;
});

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(5);
  }
}

interface Res {
  status: number;
  body: unknown;
}

async function call(
  srv: TestServer,
  method: string,
  path: string,
  auth: { bearer?: string; rawSessionId?: string },
  body?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (auth.bearer) headers["Authorization"] = `Bearer ${auth.bearer}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method,
    headers,
    rawSessionId: auth.rawSessionId,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

const codeOf = (r: Res) =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;

// The areas a token needs to fit an agent at Office (pack-fit-rule.test.ts).
const FIXED_AREAS = {
  agents: "write",
  tasks: "write",
  asks: "write",
  membersChat: "read",
} as const;

// Morgan owns the office. Mia is a member who reaches rooms Alpha and Beta,
// not Gamma. Turns end at once.
async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const ownerId = getUserByName("Morgan")!.id;
  const mia = await srv.seedMember("Mia");
  const miaId = getUserByName("Mia")!.id;
  const roomA = srv.agentManager.createRoom("Alpha");
  const roomB = srv.agentManager.createRoom("Beta");
  const roomC = srv.agentManager.createRoom("Gamma");
  srv.agentManager.ensureLobby();
  expect(updateUserById(miaId, { allowedRooms: [roomA, roomB] }).ok).toBe(true);

  const spawn = async (name: string, roomId: string, userId: string) => {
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
      userId,
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  const mint = async (session: string, limits?: unknown) => {
    const res = await call(
      srv,
      "POST",
      "/api/me/api-tokens",
      {
        rawSessionId: session,
      },
      {
        name: "Script",
        expiresInDays: 30,
        ...(limits === undefined ? {} : { limits }),
      },
    );
    expect(res.status).toBe(201);
    const created = res.body as ApiTokenCreateRes;
    return { bearer: created.token, id: created.apiToken.id };
  };

  // The token store entry points the request under test calls, by token id.
  const entered: string[] = [];
  const realSend = apiTokens.sendApiTokenMessage;
  const realEnqueue = apiTokens.enqueueApiTokenInboxMessage;
  const sendSpy = spyOn(apiTokens, "sendApiTokenMessage").mockImplementation(
    (tokenId, target, send) => {
      entered.push(tokenId);
      return realSend(tokenId, target, send);
    },
  );
  const enqueueSpy = spyOn(
    apiTokens,
    "enqueueApiTokenInboxMessage",
  ).mockImplementation((input) => {
    entered.push(input.tokenId);
    return realEnqueue(input);
  });
  // An agent's write waits twice: its precondition reads the rule after the
  // store's queued work, then the write waits for the lock and reads it again.
  let inPrecondition = 0;
  const realAfterQueued = apiTokens.afterQueuedTokenWork;
  const afterQueuedSpy = spyOn(
    apiTokens,
    "afterQueuedTokenWork",
  ).mockImplementation(() => {
    inPrecondition += 1;
    return realAfterQueued();
  });
  restores.push(() => {
    sendSpy.mockRestore();
    enqueueSpy.mockRestore();
    afterQueuedSpy.mockRestore();
  });

  // The holder: Morgan's own token, used only to hold the lock.
  const holder = await mint(owner.rawSessionId);

  // Queues a send that holds the lock until it is released.
  const hold = () => {
    let release!: () => void;
    const gate = new Promise<UserSendAcceptance>((resolve) => {
      release = () =>
        resolve({ ok: false, status: 409, code: "held", message: "held" });
    });
    let inLock!: () => void;
    const held = new Promise<void>((resolve) => (inLock = resolve));
    const done = realSend(
      holder.id,
      {
        targetAgentId: "none",
        targetAgentName: "none",
        targetRoomName: "",
        text: "hold",
      },
      () => {
        inLock();
        return gate;
      },
    );
    return { held, release, done };
  };

  // Runs `request` so that it waits for the token store lock, makes `change`
  // while it waits, then frees the lock and returns its answer. An agent's
  // write waits in its precondition first: `at` picks which of its two waits
  // sees the change.
  const duringWait = async (
    tokenId: string,
    request: () => Promise<Res>,
    change: () => unknown,
    at: "lock" | "precondition" = "lock",
  ): Promise<Res> => {
    const first = hold();
    await first.held;
    const queuedBefore = entered.filter((id) => id === tokenId).length;
    const preconditionsBefore = inPrecondition;
    const inStore = () =>
      entered.filter((id) => id === tokenId).length > queuedBefore;
    let settled = false;
    const pending = request().then((res) => {
      settled = true;
      return res;
    });
    let last = first;
    try {
      await waitUntil(
        () => inStore() || inPrecondition > preconditionsBefore,
        "the request reaches the token store",
      );
      if (at === "precondition") {
        // The enabling condition: the write itself is not in the queue yet.
        expect(inStore()).toBe(false);
      } else if (!inStore()) {
        last = hold();
        first.release();
        await last.held;
        await waitUntil(inStore, "the write reaches the token store");
      }
      await change();
      // The enabling condition: the request still waits for the lock.
      expect(settled).toBe(false);
    } finally {
      // Also after a failure: a held lock or an open request would fail the
      // next test.
      first.release();
      last.release();
      await pending;
    }
    for (const holding of new Set([first.done, last.done]))
      expect(await holding).toMatchObject({ ok: false, code: "held" });
    return pending;
  };

  const send = (bearer: string, agentId: string, text: string) =>
    call(srv, "POST", `/api/agents/${agentId}/messages`, { bearer }, { text });
  const writeTo = (
    agentId: string,
    managerId: string,
    tokenId: string,
    text: string,
  ) =>
    call(
      srv,
      "POST",
      `/api/api-token-inboxes/${tokenId}/messages`,
      { bearer: mintAgentToken(agentId, managerId) },
      { text },
    );
  const tokenLog = async (bearer: string) => {
    const r = await call(
      srv,
      "POST",
      "/api/me/api-token-inbox/drain",
      { bearer },
      {},
    );
    expect(r.status).toBe(200);
    return (r.body as ApiTokenInboxDrainRes).entries;
  };
  const inChat = (agentId: string, text: string) =>
    srv.agentManager
      .getAgentLogs(agentId)
      .some((entry) => JSON.stringify(entry).includes(text));
  const sentTexts = (agentId: string): string[] =>
    srv.fakeBackend.sessions
      .filter((s) => s.opts.agentId === agentId)
      .flatMap((s) => s.sent.map((m) => m.text));
  const move = async (agentId: string, targetRoomId: string) => {
    const r = await call(
      srv,
      "POST",
      `/api/agents/${agentId}/move`,
      { rawSessionId: owner.rawSessionId },
      { targetRoomId },
    );
    expect(r.status).toBe(200);
  };
  const setAccess = async (agentId: string, access: string) => {
    const r = await call(
      srv,
      "PUT",
      `/api/agents/${agentId}/access`,
      { rawSessionId: owner.rawSessionId },
      { access },
    );
    expect(r.status).toBe(200);
  };
  return {
    srv,
    owner,
    ownerId,
    mia,
    miaId,
    roomA,
    roomB,
    roomC,
    spawn,
    mint,
    duringWait,
    send,
    writeTo,
    tokenLog,
    inChat,
    sentTexts,
    move,
    setAccess,
  };
}

type Office = Awaited<ReturnType<typeof office>>;

// A send refused inside the lock: the same answer the checks give at the
// start for the office as it is now, and no trace in the chat or the log.
async function expectRefusedInLock(
  o: Office,
  token: { bearer: string },
  agentId: string,
  text: string,
  refused: Res,
) {
  expect(refused.status).toBeGreaterThanOrEqual(400);
  const now = await o.send(token.bearer, agentId, `${text} again`);
  expect(refused).toEqual({
    status: now.status,
    body: now.body,
  });
  expect(o.inChat(agentId, text)).toBe(false);
  const logged = (await o.tokenLog(token.bearer)).map((e) => e.text);
  expect(logged.some((t) => t.startsWith(text))).toBe(false);
}

describe("token send: checked inside the token store lock", () => {
  it("sends and logs a message that waited for the lock when nothing changed", async () => {
    const o = await office();
    const agent = await o.spawn("AlphaBot", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const res = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "control"),
      () => {},
    );
    expect(res.status).toBe(200);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("control")),
      "the agent gets the message",
    );
    const logged = await o.tokenLog(token.bearer);
    expect(
      logged.filter((e) => e.direction === "to_agent").map((e) => e.text),
    ).toEqual(["control"]);
  });

  it("refuses a send when the member loses the agent's room during the wait", async () => {
    const o = await office();
    const agent = await o.spawn("AlphaBot", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const refused = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "lost room"),
      () =>
        expect(updateUserById(o.miaId, { allowedRooms: [o.roomB] }).ok).toBe(
          true,
        ),
    );
    await expectRefusedInLock(o, token, agent.id, "lost room", refused);
  });

  it("refuses a send when the agent moves out of the token's rooms during the wait", async () => {
    const o = await office();
    const agent = await o.spawn("AlphaBot", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId, { rooms: [o.roomA] });
    const refused = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "moved out"),
      () => o.move(agent.id, o.roomB),
    );
    await expectRefusedInLock(o, token, agent.id, "moved out", refused);
  });

  it("refuses a send when the agent rises past the token's pack during the wait", async () => {
    const o = await office();
    const agent = await o.spawn("AtOffice", o.roomA, o.ownerId);
    await o.setAccess(agent.id, "office");
    const token = await o.mint(o.owner.rawSessionId, { areas: FIXED_AREAS });
    const refused = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "risen"),
      () => o.setAccess(agent.id, "standard"),
    );
    expect(codeOf(refused)).toBe("agent_does_not_fit");
    await expectRefusedInLock(o, token, agent.id, "risen", refused);
  });

  // Task f02fee1f: the token's member hears of a refusal from this check too.
  it("a send refused only inside the lock opens the member's ask about the token", async () => {
    const o = await office();
    const agent = await o.spawn("AtChat", o.roomA, o.ownerId);
    await o.setAccess(agent.id, "chat");
    const token = await o.mint(o.owner.rawSessionId, { areas: FIXED_AREAS });
    const ask = () =>
      askStore!.openPaged(
        { kind: "office", feature: "apiTokens", memberUserId: o.ownerId },
        apiTokenPageKey(token.id),
      );
    const refused = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "risen"),
      async () => {
        await o.setAccess(agent.id, "standard");
        // The enabling condition: the first check let the send through.
        expect(ask()).toBeNull();
      },
    );
    expect(codeOf(refused)).toBe("agent_does_not_fit");
    expect(ask()).not.toBeNull();
  });

  it("takes the data mark inside the lock: a reply to an agent that rose past the pack during the wait reaches it as data", async () => {
    const o = await office();
    const agent = await o.spawn("AtOffice", o.roomA, o.ownerId);
    await o.setAccess(agent.id, "office");
    const token = await o.mint(o.owner.rawSessionId, { areas: FIXED_AREAS });
    // The enabling condition: while the agent fits, the text is plain.
    expect((await o.send(token.bearer, agent.id, "while fitting")).status).toBe(
      200,
    );
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("while fitting")),
      "the plain send arrives",
    );
    expect(
      o.sentTexts(agent.id).find((t) => t.includes("while fitting")),
    ).not.toContain(API_TOKEN_REPLIES_ONLY);
    // The token wrote to the agent, so the agent may answer it, and the
    // token's next send passes as a reply after the agent no longer fits.
    expect(
      (await o.writeTo(agent.id, o.ownerId, token.id, "result")).status,
    ).toBe(200);

    const res = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "after rising"),
      () => o.setAccess(agent.id, "standard"),
    );
    expect(res.status).toBe(200);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("after rising")),
      "the reply arrives",
    );
    expect(
      o.sentTexts(agent.id).find((t) => t.includes("after rising")),
    ).toContain(API_TOKEN_REPLIES_ONLY);
  });

  // The token is read again inside the lock (ctx.authorizeAgain on the
  // credential resolved again), so its member's pack stamps it there.
  it("stamps the member's pack inside the lock: a pack given during the wait refuses a send to an agent outside it", async () => {
    const o = await office();
    const agent = await o.spawn("Helper", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    // The enabling condition: with no pack, the send goes, plain.
    expect(
      (await o.send(token.bearer, agent.id, "before the pack")).status,
    ).toBe(200);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("before the pack")),
      "the plain send arrives",
    );
    expect(
      o.sentTexts(agent.id).find((t) => t.includes("before the pack")),
    ).not.toContain(API_TOKEN_REPLIES_ONLY);

    const refused = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "after the pack"),
      async () => {
        // A pack without tasks: the agent moves down to Office, whose fixed
        // grant holds tasks write, so it no longer fits Mia's token.
        const packed = await call(
          o.srv,
          "PUT",
          `/api/users/${o.mia.username}/access`,
          { rawSessionId: o.owner.rawSessionId },
          {
            allowedRooms: [o.roomA, o.roomB],
            pack: {
              areas: { agents: "write", asks: "write" },
              agentCeiling: "office",
            },
          },
        );
        expect(packed.status).toBe(200);
        expect(o.srv.agentManager.getAgent(agent.id)?.access).toBe("office");
      },
    );
    expect(codeOf(refused)).toBe("agent_does_not_fit");
    await expectRefusedInLock(o, token, agent.id, "after the pack", refused);
  });

  it("logs the room the agent is in when the message goes", async () => {
    const o = await office();
    const agent = await o.spawn("Mover", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const res = await o.duringWait(
      token.id,
      () => o.send(token.bearer, agent.id, "where"),
      () => o.move(agent.id, o.roomB),
    );
    expect(res.status).toBe(200);
    const sent = (await o.tokenLog(token.bearer)).filter(
      (e) => e.direction === "to_agent",
    );
    expect(
      sent.map((e) => [
        e.text,
        "targetRoomName" in e ? e.targetRoomName : null,
      ]),
    ).toEqual([["where", "Beta"]]);
  });
});

describe("token inbox: an agent writes only from its member's reach, checked inside the lock", () => {
  it("takes a write from the member's agent in the lobby and in a room the member reaches, and refuses one from a room the member cannot access", async () => {
    const o = await office();
    const inLobby = await o.spawn("LobbyBot", LOBBY_ROOM_ID, o.miaId);
    const inA = await o.spawn("AlphaBot", o.roomA, o.miaId);
    const inC = await o.spawn("GammaBot", o.roomC, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    // The enabling condition: Mia manages the agent in Gamma, a room she
    // cannot access.
    expect(o.srv.agentManager.getAgent(inC.id)?.userId).toBe(o.miaId);
    expect(getUserByName("Mia")!.allowedRooms).not.toContain(o.roomC);

    expect(
      (await o.writeTo(inLobby.id, o.miaId, token.id, "from lobby")).status,
    ).toBe(200);
    expect(
      (await o.writeTo(inA.id, o.miaId, token.id, "from alpha")).status,
    ).toBe(200);
    const outside = await o.writeTo(inC.id, o.miaId, token.id, "from gamma");
    expect([outside.status, codeOf(outside)]).toEqual([
      404,
      "api_token_unavailable",
    ]);
    expect(
      (await o.tokenLog(token.bearer))
        .filter((e) => e.direction === "from_agent")
        .map((e) => e.text)
        .sort(),
    ).toEqual(["from alpha", "from lobby"]);
  });

  it("writes and grants a reply right when the agent moves within the token's rooms during the wait, with the room it is in at the write", async () => {
    const o = await office();
    const agent = await o.spawn("Mover", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId, {
      rooms: [o.roomA, o.roomB],
    });
    const res = await o.duringWait(
      token.id,
      () => o.writeTo(agent.id, o.miaId, token.id, "moved within"),
      () => o.move(agent.id, o.roomB),
    );
    expect(res.status).toBe(200);
    expect(apiTokens.apiTokenHeardFrom(token.id, agent.id)).toBe(true);
    const written = (await o.tokenLog(token.bearer)).filter(
      (e) => e.direction === "from_agent",
    );
    expect(
      written.map((e) => [
        e.text,
        "senderRoomName" in e ? e.senderRoomName : null,
      ]),
    ).toEqual([["moved within", "Beta"]]);
  });

  // A transfer that runs on after its manager field changed; awaited once
  // the lock is free.
  const restoresAfter: Promise<Res>[] = [];
  // Each change makes the agent one its member's token may not hear from. The
  // token is limited to the agent's room, or has no room limit.
  const cases: Array<
    [string, (o: Office, agentId: string) => unknown, "no room limit"?]
  > = [
    // Task 4e85b97d: an agent below Standard answers such a token, and does
    // not write to it first.
    [
      "the agent goes down to Office",
      (o, agentId) => o.setAccess(agentId, "office"),
      "no room limit",
    ],
    [
      "the agent passes to another manager",
      async (o, agentId) => {
        const moving = call(
          o.srv,
          "PUT",
          `/api/agents/${agentId}/manager`,
          { rawSessionId: o.owner.rawSessionId },
          { userId: o.ownerId },
        );
        await waitUntil(
          () => o.srv.agentManager.getAgent(agentId)?.userId === o.ownerId,
          "the manager changes",
        );
        // The rest of the transfer may wait for the lock; it ends later.
        restoresAfter.push(moving);
      },
    ],
    [
      "the agent moves out of the token's rooms",
      (o, agentId) => o.move(agentId, o.roomB),
    ],
    [
      "the member loses the agent's room",
      (o) =>
        expect(updateUserById(o.miaId, { allowedRooms: [o.roomB] }).ok).toBe(
          true,
        ),
    ],
  ];
  for (const at of ["precondition", "lock"] as const)
    for (const [label, change, noRoomLimit] of cases) {
      it(`refuses a write, logs nothing and grants no reply right when ${label} during the wait for the ${at}`, async () => {
        const o = await office();
        const agent = await o.spawn("AlphaBot", o.roomA, o.miaId);
        // A token with limits: a write would grant it a reply right.
        const token = await o.mint(
          o.mia.rawSessionId,
          noRoomLimit ? { areas: FIXED_AREAS } : { rooms: [o.roomA] },
        );
        const refused = await o.duringWait(
          token.id,
          () => o.writeTo(agent.id, o.miaId, token.id, label),
          () => change(o, agent.id),
          at,
        );
        for (const pending of restoresAfter.splice(0))
          expect((await pending).status).toBe(200);
        expect([refused.status, codeOf(refused)]).toEqual([
          404,
          "api_token_unavailable",
        ]);
        expect(apiTokens.apiTokenHeardFrom(token.id, agent.id)).toBe(false);
        expect(
          (await o.tokenLog(token.bearer)).filter(
            (e) => e.direction === "from_agent",
          ),
        ).toHaveLength(0);
      });
    }
});

describe("token inbox: an agent below Standard (task 4e85b97d)", () => {
  // The rule per stop is formal/api-tokens/conformance-relay.test.ts; the
  // relay setup is routes-api-token-relay.test.ts.
  it("carries the mark of the stop that the agent has at the write", async () => {
    const o = await office();
    const agent = await o.spawn("Mover", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId, { rooms: [o.roomA] });
    for (const [text, access] of [
      ["went down", "office"],
      ["went up", "standard"],
    ] as const)
      expect(
        (
          await o.duringWait(
            token.id,
            () => o.writeTo(agent.id, o.miaId, token.id, text),
            () => o.setAccess(agent.id, access),
          )
        ).status,
      ).toBe(200);
    expect(
      (await o.tokenLog(token.bearer)).map((e) => [
        e.text,
        "limited" in e ? e.limited : undefined,
      ]),
    ).toEqual([
      ["went down", true],
      ["went up", undefined],
    ]);
  });

  // The agent holds the message before the store has recorded the send: its
  // reply waits for the record, and is no refusal.
  it("answers a message whose send still holds the lock", async () => {
    const o = await office();
    const agent = await o.spawn("Relay", o.roomA, o.miaId);
    await o.setAccess(agent.id, "office");
    const token = await o.mint(o.mia.rawSessionId);
    // The enabling condition: without a message of the token, it is refused.
    expect(
      (await o.writeTo(agent.id, o.miaId, token.id, "too early")).status,
    ).toBe(404);
    let accept!: () => void;
    let delivered!: () => void;
    const has = new Promise<void>((resolve) => (delivered = resolve));
    const sending = apiTokens.sendApiTokenMessage(
      token.id,
      {
        targetAgentId: agent.id,
        targetAgentName: "Relay",
        targetRoomName: "Alpha",
        text: "question",
      },
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ ok: true });
          delivered();
        }),
    );
    await has;
    let settled = 0;
    const count = (res: Res) => {
      settled += 1;
      return res;
    };
    // The agent's tool lists the tokens before it writes: both wait.
    const bearer = mintAgentToken(agent.id, o.miaId);
    const path = "/api/api-token-inboxes";
    const listed = call(o.srv, "GET", path, { bearer }).then(count);
    const reply = call(
      o.srv,
      "POST",
      `${path}/${token.id}/messages`,
      { bearer },
      { text: "answer" },
    ).then(count);
    // A request that does not wait for the store is answered in this time.
    for (let i = 0; i < 20 && settled < 2; i++) await Bun.sleep(10);
    accept();
    expect((await sending).ok).toBe(true);
    expect(await listed).toEqual({
      status: 200,
      body: { tokens: [{ id: token.id, name: "Script" }] },
    });
    expect((await reply).status).toBe(200);
    expect((await o.tokenLog(token.bearer)).map((e) => e.text)).toEqual([
      "question",
      "answer",
    ]);
  });
});

describe("token ask answer: checked inside the token store lock", () => {
  async function openAsk(o: Office, agentId: string, prompt: string) {
    const r = await call(
      o.srv,
      "POST",
      `/api/agents/${agentId}/asks`,
      { bearer: mintAgentToken(agentId, o.miaId) },
      { text: prompt },
    );
    expect(r.status).toBe(201);
    return (r.body as { id: string }).id;
  }
  const answer = (o: Office, bearer: string, askId: string, text: string) =>
    call(o.srv, "POST", `/api/asks/${askId}/reply`, { bearer }, { text });

  it("delivers an answer that waited for the lock when nothing changed", async () => {
    const o = await office();
    const agent = await o.spawn("Asker", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const askId = await openAsk(o, agent.id, "Go on?");
    const res = await o.duringWait(
      token.id,
      () => answer(o, token.bearer, askId, "yes, control"),
      () => {},
    );
    expect(res.status).toBeLessThan(300);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("yes, control")),
      "the agent gets the answer",
    );
  });

  it("refuses an answer when the member loses the agent's room during the wait, and leaves the ask open", async () => {
    const o = await office();
    const agent = await o.spawn("Asker", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const askId = await openAsk(o, agent.id, "Go on?");
    const refused = await o.duringWait(
      token.id,
      () => answer(o, token.bearer, askId, "first answer"),
      () =>
        expect(updateUserById(o.miaId, { allowedRooms: [o.roomB] }).ok).toBe(
          true,
        ),
    );
    expect([refused.status, codeOf(refused)]).toEqual([404, "not_found"]);
    expect(o.inChat(agent.id, "first answer")).toBe(false);
    // The answer's mark went with the refusal: once Mia has the room again,
    // the ask takes an answer.
    expect(
      updateUserById(o.miaId, { allowedRooms: [o.roomA, o.roomB] }).ok,
    ).toBe(true);
    expect(
      (await answer(o, token.bearer, askId, "second answer")).status,
    ).toBeLessThan(300);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("second answer")),
      "the agent gets the second answer",
    );
    expect(o.sentTexts(agent.id).some((t) => t.includes("first answer"))).toBe(
      false,
    );
  });

  // The answer's route is authorized again inside the lock on the token read
  // again: a pack without asks given during the wait refuses it there, with
  // the code authorize gives now.
  it("refuses an answer with authorize's code when the member's pack drops asks during the wait, and leaves the ask open", async () => {
    const o = await office();
    const agent = await o.spawn("Asker", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const askId = await openAsk(o, agent.id, "Go on?");
    const refused = await o.duringWait(
      token.id,
      () => answer(o, token.bearer, askId, "packed answer"),
      async () => {
        const packed = await call(
          o.srv,
          "PUT",
          `/api/users/${o.mia.username}/access`,
          { rawSessionId: o.owner.rawSessionId },
          {
            allowedRooms: [o.roomA, o.roomB],
            pack: { areas: { agents: "write" }, agentCeiling: "office" },
          },
        );
        expect(packed.status).toBe(200);
      },
    );
    const now = await answer(o, token.bearer, askId, "packed again");
    expect(now.status).toBe(403);
    expect([refused.status, codeOf(refused)]).toEqual([
      now.status,
      codeOf(now),
    ]);
    expect(o.inChat(agent.id, "packed")).toBe(false);
    // The mark went: with the pack taken off, the token answers the ask.
    expect(
      (
        await call(
          o.srv,
          "PUT",
          `/api/users/${o.mia.username}/access`,
          { rawSessionId: o.owner.rawSessionId },
          { allowedRooms: [o.roomA, o.roomB], pack: null },
        )
      ).status,
    ).toBe(200);
    expect(
      (await answer(o, token.bearer, askId, "unpacked answer")).status,
    ).toBeLessThan(300);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("unpacked answer")),
      "the agent gets the answer",
    );
  });

  // A failure of the policy core when the answer is checked again inside the
  // lock is a 500 with its code, as at every other answer site (task
  // 00d83732 slice 18): not a refusal, and not a pass.
  it("answers a policy core failure inside the lock with a 500, sends nothing and leaves the ask open", async () => {
    const o = await office();
    const agent = await o.spawn("Asker", o.roomA, o.miaId);
    const token = await o.mint(o.mia.rawSessionId);
    const askId = await openAsk(o, agent.id, "Go on?");
    restores.push(restoreShippedCedarPolicies);
    let failed: Res;
    try {
      failed = await o.duringWait(
        token.id,
        () => answer(o, token.bearer, askId, "unchecked answer"),
        () =>
          setCedarPoliciesForTest(`${shippedPolicyText()}
@id("test-ask-see-error")
permit (principal, action == Action::"ask.see", resource)
when { 9223372036854775807 + 1 > 0 };
`),
      );
    } finally {
      restoreShippedCedarPolicies();
    }
    expect([failed.status, codeOf(failed)]).toEqual([
      500,
      "policy_engine_error",
    ]);
    // The enabling condition: the planted rule failed an ask.see check.
    expect(takePolicyEvents().map((e) => `${e.kind} ${e.action}`)).toContain(
      "engine-error ask.see",
    );
    expect(o.inChat(agent.id, "unchecked answer")).toBe(false);
    expect(
      (await answer(o, token.bearer, askId, "checked answer")).status,
    ).toBeLessThan(300);
    await waitUntil(
      () => o.sentTexts(agent.id).some((t) => t.includes("checked answer")),
      "the agent gets the checked answer",
    );
    expect(
      o.sentTexts(agent.id).some((t) => t.includes("unchecked answer")),
    ).toBe(false);
  });
});
