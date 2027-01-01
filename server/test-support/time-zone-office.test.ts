// A member's time zone in the office (task 2f7ee072), through the real
// routes and the WS: the browser reports its zone (presence and each chat
// message), the server keeps the last one, and the member's agents start with
// TZ set to it and one system prompt line. A message from a device in another
// zone than the session runs in names that zone in its label, for as long as
// that session runs. A schedule keeps the zone it was set in; a prompt-only
// edit keeps it, a time edit takes the editor's. A scheduled message's note
// states its time in the receiving agent's zone.
//
// The server process runs in a zone that is none of the member zones, so
// code that reads the process zone instead of the member's goes red.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { STATE_ROOT } from "../config.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, noteUserTimeZone } from "../users.ts";
import { formatZonedTime } from "../../shared/time-zone.ts";
import { blockAtomicFileReplacement, removeStateDir } from "./temp-state.ts";
import { join } from "path";
import type { AgentInfo, Cronjob, Schedule } from "../../shared/types.ts";

const PROCESS_ZONE = "Asia/Kolkata";
const LA = "America/Los_Angeles";
const NY = "America/New_York";
const TOKYO = "Asia/Tokyo";

let savedZone: string | undefined;
beforeAll(() => {
  savedZone = process.env.TZ;
  process.env.TZ = PROCESS_ZONE;
});
afterAll(() => {
  process.env.TZ = savedZone;
});

let server: TestServer | null = null;
afterEach(async () => {
  try {
    await server?.stop();
  } finally {
    server = null;
    // The users file outlives the test on disk, and the next file in this
    // process would read its zoned owner. Not deleteUserById: one case turns
    // the file into a directory, so a save would throw.
    removeStateDir(join(STATE_ROOT, "users.json"));
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(
  pred: () => boolean,
  label: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

// Each turn ends at once.
const answeringBackend = () =>
  new FakeBackend({
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
// Each turn stays in "thinking" until the test completes it.
const parkingBackend = () =>
  new FakeBackend({
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
  });

async function spawnAgent(
  srv: TestServer,
  name: string,
  manager: string,
): Promise<AgentInfo> {
  const room = srv.agentManager.getRooms()[0];
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    room.id,
    undefined,
    undefined,
    undefined,
    manager,
    "claude",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

const userIdOf = (name: string): string => {
  const id = getUserByName(name)?.id;
  if (!id) throw new Error(`no user ${name}`);
  return id;
};
const stateOf = (srv: TestServer, id: string) =>
  srv.agentManager.getAllAgents().find((a) => a.id === id)?.state;

async function sendHuman(
  srv: TestServer,
  rawSessionId: string,
  agentId: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const res = await srv.http(`/api/agents/${agentId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...extra }),
    rawSessionId,
  });
  if (res.status >= 400) throw new Error(`send -> ${res.status}`);
}

// Every text the backend got for `agentId`, across its sessions, in order.
const sentTexts = (srv: TestServer, agentId: string): string[] =>
  srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));

// The text the backend got for the message whose body is `body`.
async function sentFor(
  srv: TestServer,
  agentId: string,
  body: string,
): Promise<string> {
  await waitUntil(
    () => sentTexts(srv, agentId).some((t) => t.includes(body)),
    `sent ${body}`,
  );
  // A finished turn parks the agent at waiting_for_response.
  await waitUntil(
    () => stateOf(srv, agentId) === "waiting_for_response",
    `turn done after ${body}`,
  );
  return sentTexts(srv, agentId).find((t) => t.includes(body))!;
}

describe("the member's zone reaches their agents", () => {
  it("a chat message stores the device zone; a new session starts with TZ and the prompt line", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(getUserByName(owner.username)?.timeZone).toBeUndefined();
    const agent = await spawnAgent(server, "Helper", owner.username);
    // No session yet: the first message starts it.
    expect(server.fakeBackend.sessionForAgent(agent.id)).toBeUndefined();

    // The first message reports the zone before any session starts.
    await sendHuman(server, owner.rawSessionId, agent.id, "first-msg", {
      timeZone: LA,
    });
    await sentFor(server, agent.id, "first-msg");
    expect(getUserByName(owner.username)?.timeZone).toBe(LA);
    const session = server.fakeBackend.sessionForAgent(agent.id)!;
    expect(session.opts.env?.TZ).toBe(LA);
    expect(session.opts.systemPrompt).toContain(LA);
    // The zone the session runs in is not named on the message.
    expect(await sentFor(server, agent.id, "first-msg")).not.toContain(LA);
  });

  it("names another device zone on every message while the session runs on the old zone", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(noteUserTimeZone(userIdOf(owner.username), LA)).not.toBeNull();
    const agent = await spawnAgent(server, "Helper", owner.username);

    await sendHuman(server, owner.rawSessionId, agent.id, "home-msg", {
      timeZone: LA,
    });
    const home = await sentFor(server, agent.id, "home-msg");
    const session = server.fakeBackend.sessionForAgent(agent.id)!;
    expect(session.opts.env?.TZ).toBe(LA);
    expect(home).not.toContain(NY);
    expect(home).not.toContain(LA);

    // From a phone in New York: the label names New York, and the stored
    // zone moves.
    await sendHuman(server, owner.rawSessionId, agent.id, "trip-one", {
      timeZone: NY,
      device: "Phone",
    });
    const tripOne = await sentFor(server, agent.id, "trip-one");
    expect(tripOne.indexOf(NY)).toBeGreaterThanOrEqual(0);
    expect(tripOne.indexOf(NY)).toBeLessThan(tripOne.indexOf("trip-one"));
    expect(getUserByName(owner.username)?.timeZone).toBe(NY);

    // Still New York, same session (still on Los Angeles): still named.
    await sendHuman(server, owner.rawSessionId, agent.id, "trip-two", {
      timeZone: NY,
      device: "Phone",
    });
    const tripTwo = await sentFor(server, agent.id, "trip-two");
    expect(server.fakeBackend.sessionForAgent(agent.id)).toBe(session);
    expect(tripTwo.indexOf(NY)).toBeGreaterThanOrEqual(0);
    expect(tripTwo.indexOf(NY)).toBeLessThan(tripTwo.indexOf("trip-two"));

    // Back on the laptop in Los Angeles: the session's own zone, no name.
    await sendHuman(server, owner.rawSessionId, agent.id, "back-home", {
      timeZone: LA,
    });
    const back = await sentFor(server, agent.id, "back-home");
    expect(back).not.toContain(LA);
    expect(back).not.toContain(NY);
  });

  it("a message with no zone or an unknown zone gets no zone name and keeps the stored zone", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(noteUserTimeZone(userIdOf(owner.username), LA)).not.toBeNull();
    const agent = await spawnAgent(server, "Helper", owner.username);
    await sendHuman(server, owner.rawSessionId, agent.id, "plain-msg");
    expect(await sentFor(server, agent.id, "plain-msg")).not.toContain(
      "America/",
    );
    await sendHuman(server, owner.rawSessionId, agent.id, "unknown-msg", {
      timeZone: "Etc/Unknown",
    });
    expect(await sentFor(server, agent.id, "unknown-msg")).not.toContain(
      "Etc/Unknown",
    );
    expect(getUserByName(owner.username)?.timeZone).toBe(LA);
  });

  it("a zone that cannot be stored does not stop the message", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(noteUserTimeZone(userIdOf(owner.username), LA)).not.toBeNull();
    const agent = await spawnAgent(server, "Helper", owner.username);
    // The users file cannot be replaced from here on.
    blockAtomicFileReplacement(join(server.stateRoot, "users.json"));
    expect(() => noteUserTimeZone(userIdOf(owner.username), TOKYO)).toThrow();
    const res = await server.http(`/api/agents/${agent.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "still-sent", timeZone: NY }),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBeLessThan(400);
    expect(await sentFor(server, agent.id, "still-sent")).toContain(
      "still-sent",
    );
  });

  it("a presence update stores the browser's zone", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    const sock = await server.connectWs(owner.rawSessionId);
    await sock.waitFor("full_state");
    sock.send({
      type: "presence_update",
      currentRoomId: null,
      focusedAgentId: null,
      viewMode: "office",
      timeZone: TOKYO,
    });
    await waitUntil(
      () => getUserByName(owner.username)?.timeZone === TOKYO,
      "zone stored from presence",
    );
    // An invalid one changes nothing.
    sock.send({
      type: "presence_update",
      currentRoomId: null,
      focusedAgentId: null,
      viewMode: "away",
      timeZone: "Mars/Base",
    });
    // A later valid one proves the invalid one was read, in order.
    sock.send({
      type: "presence_update",
      currentRoomId: null,
      focusedAgentId: null,
      viewMode: "office",
      timeZone: NY,
    });
    await waitUntil(
      () => getUserByName(owner.username)?.timeZone === NY,
      "zone moved by presence",
    );
    sock.close();
  });
});

describe("a scheduled message states its time in the receiver's zone", () => {
  it("writes the delivery time in the receiving agent's manager zone, not ISO UTC", async () => {
    server = await startTestServer({ fakeBackend: parkingBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(noteUserTimeZone(userIdOf(owner.username), LA)).not.toBeNull();
    const recv = await spawnAgent(server, "Receiver", owner.username);
    const sender = await spawnAgent(server, "Sender", owner.username);

    await sendHuman(server, owner.rawSessionId, recv.id, "kickoff");
    await waitUntil(
      () =>
        !!server!.fakeBackend
          .sessionForAgent(recv.id)
          ?.sent.some((m) => m.text.includes("kickoff")),
      "receiver busy",
    );
    const display = server.agentManager.getAgentDisplay(sender.id)!;
    // 2026-12-08 02:32 UTC: Monday Dec 7 in Los Angeles.
    const scheduledFor = Date.UTC(2026, 11, 8, 2, 32);
    const r = server.agentManager.enqueueMessage(recv.id, {
      sender: {
        kind: "agent",
        agentId: sender.id,
        agentName: display.name,
        roomName: display.roomName,
      },
      text: "scheduled-body",
      scheduledFor,
    });
    expect(r.ok).toBe(true);
    server.fakeBackend.sessionForAgent(recv.id)!.completeTurn();
    await waitUntil(
      () =>
        sentTexts(server!, recv.id).some((t) => t.includes("scheduled-body")),
      "flushed",
    );
    const text = sentTexts(server, recv.id).find((t) =>
      t.includes("scheduled-body"),
    )!;
    expect(text).not.toContain(new Date(scheduledFor).toISOString());
    expect(text).toContain(formatZonedTime(scheduledFor, LA));
  });
});

describe("a schedule keeps the zone it was set in", () => {
  const body = (srv: TestServer, schedule: Schedule) => ({
    name: "Morning check",
    prompt: "Check the build.",
    cwd: srv.workDir,
    schedule,
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
  });
  async function call(
    srv: TestServer,
    method: string,
    path: string,
    auth: { rawSessionId?: string; bearer?: string },
    payload?: unknown,
  ): Promise<{ status: number; body: Cronjob & { error?: { code: string } } }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
    const res = await srv.http(path, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      rawSessionId: auth.rawSessionId,
    });
    return { status: res.status, body: await res.json() };
  }
  const zoneOf = (s: Schedule) =>
    "timeZone" in s ? (s.timeZone ?? null) : null;

  it("a member's new schedule takes their zone; a prompt edit keeps it after they travel; a time edit takes the new one", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    const ownerId = userIdOf(owner.username);
    expect(noteUserTimeZone(ownerId, LA)).not.toBeNull();
    const auth = { rawSessionId: owner.rawSessionId };

    const created = await call(
      server,
      "POST",
      "/api/cronjobs",
      auth,
      body(server, { type: "daily", hour: 9, minute: 0 }),
    );
    expect(created.status).toBe(201);
    expect(zoneOf(created.body.schedule)).toBe(LA);
    const firstFire = created.body.nextFireAt!;
    // 9:00 in Los Angeles, whatever the server's zone.
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: LA,
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(firstFire);
    expect(parts).toBe("09:00");

    // The member flies to New York and edits only the prompt; the client
    // sends the schedule back as it showed it, without a zone.
    expect(noteUserTimeZone(ownerId, NY)).not.toBeNull();
    const promptEdit = await call(
      server,
      "PATCH",
      `/api/cronjobs/${created.body.id}`,
      auth,
      {
        prompt: "Check the build again.",
        schedule: { type: "daily", hour: 9, minute: 0 },
      },
    );
    expect(promptEdit.status).toBe(200);
    expect(zoneOf(promptEdit.body.schedule)).toBe(LA);
    expect(promptEdit.body.nextFireAt).toBe(firstFire);
    // The stored job agrees with the answer.
    const stored = server.cronjobManager
      .listCronjobs()
      .find((j) => j.id === created.body.id)!;
    expect(zoneOf(stored.schedule)).toBe(LA);

    // A time edit from New York takes New York.
    const timeEdit = await call(
      server,
      "PATCH",
      `/api/cronjobs/${created.body.id}`,
      auth,
      { schedule: { type: "daily", hour: 10, minute: 0 } },
    );
    expect(timeEdit.status).toBe(200);
    expect(zoneOf(timeEdit.body.schedule)).toBe(NY);
  });

  it("keeps a valid zone the request names, refuses an invalid one, and gives an interval none", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(noteUserTimeZone(userIdOf(owner.username), LA)).not.toBeNull();
    const auth = { rawSessionId: owner.rawSessionId };

    const named = await call(
      server,
      "POST",
      "/api/cronjobs",
      auth,
      body(server, { type: "daily", hour: 9, minute: 0, timeZone: TOKYO }),
    );
    expect(named.status).toBe(201);
    expect(zoneOf(named.body.schedule)).toBe(TOKYO);

    const before = server.cronjobManager.listCronjobs().length;
    const invalid = await call(
      server,
      "POST",
      "/api/cronjobs",
      auth,
      body(server, {
        type: "daily",
        hour: 9,
        minute: 0,
        timeZone: "Mars/Base",
      }),
    );
    expect(invalid.status).toBe(422);
    expect(server.cronjobManager.listCronjobs().length).toBe(before);
    const invalidEdit = await call(
      server,
      "PATCH",
      `/api/cronjobs/${named.body.id}`,
      auth,
      {
        schedule: { type: "daily", hour: 9, minute: 0, timeZone: "Mars/Base" },
      },
    );
    expect(invalidEdit.status).toBe(422);

    const interval = await call(
      server,
      "POST",
      "/api/cronjobs",
      auth,
      body(server, { type: "interval", minutes: 60 }),
    );
    expect(interval.status).toBe(201);
    expect("timeZone" in interval.body.schedule).toBe(false);
  });

  it("names the server's zone on the wire for a schedule stored with none, and stores none", async () => {
    // A schedule from before task 2f7ee072, or set by a member with no known
    // zone: it fires in the server's zone, so what members and agents read
    // names that zone.
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(getUserByName(owner.username)?.timeZone).toBeUndefined();
    const auth = { rawSessionId: owner.rawSessionId };
    const created = await call(
      server,
      "POST",
      "/api/cronjobs",
      auth,
      body(server, { type: "daily", hour: 9, minute: 0 }),
    );
    expect(created.status).toBe(201);
    const stored = () =>
      server!.cronjobManager
        .listCronjobs()
        .find((j) => j.id === created.body.id)!;
    expect("timeZone" in stored().schedule).toBe(false);
    const read = await call(
      server,
      "GET",
      `/api/cronjobs/${created.body.id}`,
      auth,
    );
    expect(read.status).toBe(200);
    expect(zoneOf(read.body.schedule)).toBe(PROCESS_ZONE);
    expect(zoneOf(created.body.schedule)).toBe(PROCESS_ZONE);
    const listed = await call(server, "GET", "/api/cronjobs", auth);
    const row = (listed.body as unknown as Cronjob[]).find(
      (j) => j.id === created.body.id,
    )!;
    expect(zoneOf(row.schedule)).toBe(PROCESS_ZONE);
    // The read did not write it.
    expect("timeZone" in stored().schedule).toBe(false);
  });

  it("an agent's new schedule takes its manager's zone", async () => {
    server = await startTestServer({ fakeBackend: answeringBackend() });
    const owner = await server.seedOwner("Morgan");
    expect(noteUserTimeZone(userIdOf(owner.username), LA)).not.toBeNull();
    const agent = await spawnAgent(server, "Maker", owner.username);
    await server.agentManager.setPrivileged(agent.id, true);
    const bearer = getAgentTokenRaw(agent.id)!;
    const created = await call(
      server,
      "POST",
      "/api/cronjobs",
      { bearer },
      body(server, { type: "weekly", weekday: 1, hour: 20, minute: 0 }),
    );
    expect(created.status).toBe(201);
    expect(zoneOf(created.body.schedule)).toBe(LA);
  });
});
