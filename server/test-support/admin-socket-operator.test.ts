// Admin socket operator verbs (task 78733adf slice 5a): sign-in-link,
// message and revoke, for an operator who has root on the office's box and no
// browser session. The office starts its own socket with its real deps
// (StartServerOpts.adminSocket), so each case runs through the same wiring as
// production. The peer uid is injected; the server's own uid is refused.

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { resetStateRoot } from "./temp-state.ts";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import {
  acceptInvite,
  buildPublicOrigin,
  INVITE_TTL_MS,
  listActiveSessionsForUserId,
  listInvites,
  listInvitesForUser,
  mintInvite,
  peekInvite,
  removeOwnerUnlessStranding,
  sessionCookieName,
  validateSession,
} from "../auth.ts";
import { STATE_ROOT } from "../config.ts";
import { handleRevoke } from "../admin-socket.ts";
import { extensionService } from "../office-managers.ts";
import { extensionSocket } from "./browser-extension-route-fixture.ts";
import {
  connect,
  parsePairingKey,
  socketUrl,
  type OfficeAuth,
  type OfficeConnection,
} from "../../companion/office.ts";
import { createMember, getUserByName, updateUserById } from "../users.ts";
import { isRepliesOnlyDevice } from "../../shared/identity.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { AgentInfo } from "../../shared/types.ts";
import type { ApiTokenCreateRes } from "../../shared/contract-shapes.ts";
import {
  office as emailOffice,
  resetEmailFixture,
  setEmail,
  acceptForm,
  mailsTo,
  tokenOf as mailTokenOf,
  wallAndWait,
  confirmedMember,
  pendingMember,
  emailRowsOf,
  postCode,
  wallTokenOf,
} from "./email-sign-in-fixture.ts";
import { getMemberEmail, MAIL_DIR } from "../mail/member-emails.ts";
import { runEmailSignInJob } from "../mail/email-sign-in.ts";
import { emailCodeOf } from "../mail/email-code.ts";
import { newPendingValue, pendingHashOf } from "../email-code-cookie.ts";

const SERVER_UID = process.getuid?.() ?? -1;
const OWNER_TTL_MS = 15 * 60 * 1000;
const VERBS = ["/admin/sign-in-link", "/admin/message", "/admin/revoke"];

let server: TestServer | null = null;
const folders: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "admin-op-"));
  folders.push(dir);
  return dir;
}

interface Office {
  srv: TestServer;
  peer: { uid: number | null };
  socketPath: string;
}

// An office whose own admin socket answers `peer.uid` (root by default). No
// owner is seeded: each case seeds what it needs.
async function office(): Promise<Office> {
  const peer: { uid: number | null } = { uid: 0 };
  const socketPath = join(freshFolder(), "admin.sock");
  const fakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  });
  const srv = await startTestServer({
    fakeBackend,
    startServer: {
      adminSocket: { socketPath, readPeerUid: () => peer.uid },
    },
  });
  server = srv;
  // The socket starts in the background boot, after the HTTP listener.
  const deadline = Date.now() + 2_000;
  while (!existsSync(socketPath)) {
    if (Date.now() > deadline) throw new Error("admin socket did not start");
    await Bun.sleep(5);
  }
  return { srv, peer, socketPath };
}

async function admin(
  o: Office,
  path: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://localhost${path}`, {
    unix: o.socketPath,
    method: "POST",
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const tokenOf = (url: unknown) => String(url).split("/i/")[1];
const idOf = (name: string) => getUserByName(name)!.id;
const liveLinksOf = (name: string) =>
  listInvites().filter((i) => i.username === name);

// Opens a held request and waits until the office admitted it at the door:
// the session it carries was seen again. Proves the request was in before a
// revoke that follows.
async function admittedAtTheDoor<T>(userId: string, open: () => T): Promise<T> {
  const seen = () =>
    listActiveSessionsForUserId(userId)
      .map((s) => s.lastSeenAt)
      .join(",");
  const before = seen();
  // Two sightings in one millisecond would read as no change.
  await Bun.sleep(2);
  const request = open();
  await waitUntil(() => seen() !== before, "the office admits the request");
  return request;
}

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 2_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(5);
  }
}

async function auditRows(o: Office, ownerSession: string, operation: string) {
  const res = await o.srv.http("/api/audit-log", {
    rawSessionId: ownerSession,
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as {
    items: { operation: string; targets: string[] }[];
  };
  return json.items
    .filter((row) => row.operation === operation)
    .map((row) => row.targets);
}

// The invites_list frames the socket received after index `from`.
function invitesFramesAfter(
  ws: { messages: unknown[] },
  from: number,
): { invites: { tokenPrefix: string; username: string }[] }[] {
  return ws.messages
    .slice(from)
    .filter((m) => (m as { type?: string }).type === "invites_list") as {
    invites: { tokenPrefix: string; username: string }[];
  }[];
}

// Morgan's agent, idle after one turn, in the first room.
async function ownedAgent(
  o: Office,
  name: string,
  owner: { name: string; id: string },
): Promise<AgentInfo> {
  const room = o.srv.agentManager.getRooms()[0].id;
  const agent = await o.srv.agentManager.spawn(
    name,
    freshFolder(),
    "default",
    undefined,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    owner.name,
    "claude",
    undefined,
    owner.id,
  );
  if (!agent) throw new Error("spawn failed");
  return agent;
}

const sentTo = (o: Office, agentId: string) =>
  o.srv.fakeBackend.sessionForAgent(agentId)?.sent.map((m) => m.text) ?? [];

describe("admin socket operator verbs: callers", () => {
  it("refuses the server's own uid on each verb and changes nothing", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    const before = listInvites().length;
    o.peer.uid = SERVER_UID;
    for (const path of VERBS) {
      const res = await admin(o, path, {
        name: "Morgan",
        agent: "x",
        text: "continue",
      });
      expect({ path, status: res.status, ok: res.body.ok }).toEqual({
        path,
        status: 403,
        ok: false,
      });
    }
    expect(listInvites().length).toBe(before);
    expect(validateSession(owner.rawSessionId)).not.toBeNull();
  });
});

describe("POST /admin/sign-in-link", () => {
  it("mints a live 15-minute owner link and a 3-day link for a member who never signed in", async () => {
    const o = await office();
    await o.srv.seedOwner("Morgan");
    expect(createMember("Pat", { role: "member" }).ok).toBe(true);

    const ownerLink = await admin(o, "/admin/sign-in-link", { name: "Morgan" });
    expect(ownerLink.status).toBe(200);
    expect(ownerLink.body).toMatchObject({
      ok: true,
      role: "owner",
      ttlMs: OWNER_TTL_MS,
    });
    const [ownerRow] = liveLinksOf("Morgan");
    expect(ownerRow.expiresAt - ownerRow.createdAt).toBe(OWNER_TTL_MS);
    expect(ownerLink.body.expiresAt).toBe(ownerRow.expiresAt);

    const memberLink = await admin(o, "/admin/sign-in-link", { name: "Pat" });
    expect(memberLink.status).toBe(200);
    expect(memberLink.body).toMatchObject({
      ok: true,
      role: "member",
      ttlMs: INVITE_TTL_MS,
    });
    const [memberRow] = liveLinksOf("Pat");
    expect(memberRow.expiresAt - memberRow.createdAt).toBe(INVITE_TTL_MS);
    // The link signs the member in.
    const accepted = await acceptInvite(tokenOf(memberLink.body.url), {
      userAgent: "test",
    });
    expect(accepted.ok && accepted.username).toBe("Pat");
  });

  it("replaces the user's earlier unused link, shows the change in an open Invites pane, and audits it", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    expect(createMember("Pat", { role: "member" }).ok).toBe(true);
    const earlier = await mintInvite({
      userId: idOf("Pat"),
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!earlier.ok) throw new Error("mint failed");
    const ws = await o.srv.connectWs(owner.rawSessionId);
    const from = ws.messages.length;

    const res = await admin(o, "/admin/sign-in-link", { name: "Pat" });
    expect(res.status).toBe(200);
    expect("error" in peekInvite(earlier.rawToken)).toBe(true);
    const live = liveLinksOf("Pat");
    expect(live.length).toBe(1);
    expect("error" in peekInvite(tokenOf(res.body.url))).toBe(false);

    await waitUntil(
      () => invitesFramesAfter(ws, from).length > 0,
      "invites_list after the mint",
    );
    const frames = invitesFramesAfter(ws, from);
    const shown = frames[frames.length - 1].invites
      .filter((i) => i.username === "Pat")
      .map((i) => i.tokenPrefix);
    expect(shown).toEqual([live[0].tokenPrefix]);
    ws.close();

    expect(await auditRows(o, owner.rawSessionId, "admin.signInLink")).toEqual([
      [idOf("Pat")],
    ]);
  });

  it("answers 404 for an unknown name and 400 before the office has an owner", async () => {
    const o = await office();
    expect(createMember("Pat", { role: "member" }).ok).toBe(true);
    const unclaimed = await admin(o, "/admin/sign-in-link", { name: "Pat" });
    expect(unclaimed.status).toBe(400);
    expect(liveLinksOf("Pat").length).toBe(0);

    await o.srv.seedOwner("Morgan");
    const unknown = await admin(o, "/admin/sign-in-link", { name: "Nobody" });
    expect(unknown.status).toBe(404);
    expect(listInvites().length).toBe(0);
  });
});

describe("POST /admin/message", () => {
  it("sends as the agent's current manager, from a device that is not the data marker, and audits it", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const room = o.srv.agentManager.getRooms()[0].id;
    const access = await o.srv.http(`/api/users/Casey/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowedRooms: [room] }),
      rawSessionId: owner.rawSessionId,
    });
    expect(access.status).toBe(200);
    const agent = await ownedAgent(o, "Helper", {
      name: "Morgan",
      id: idOf("Morgan"),
    });
    // The manager changes after the spawn: the message is from Casey.
    const moved = await o.srv.http(`/api/agents/${agent.id}/manager`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: idOf("Casey") }),
      rawSessionId: owner.rawSessionId,
    });
    expect(moved.status).toBe(200);
    expect(o.srv.agentManager.getAgent(agent.id)?.userId).toBe(idOf("Casey"));
    // Then Casey is renamed: the agent keeps a stale name snapshot, and the
    // message names the manager as they are called now.
    const caseyId = idOf("Casey");
    expect(updateUserById(caseyId, { name: "Cass" }).ok).toBe(true);
    expect(o.srv.agentManager.getAgent(agent.id)?.manager).toBe("Casey");

    const res = await admin(o, "/admin/message", {
      agent: agent.id,
      text: "continue after the move",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, agentId: agent.id });
    await waitUntil(
      () => sentTo(o, agent.id).some((t) => t.includes("continue after")),
      "the message reaches the agent",
    );
    const text = sentTo(o, agent.id).find((t) => t.includes("continue after"))!;
    const label = text.slice(0, text.indexOf("continue after the move"));
    const match = /\[(\w+) \(([^)]+)\)\] $/.exec(label);
    expect(match?.[1]).toBe("Cass");
    expect(match?.[2]).toBeDefined();
    expect(isRepliesOnlyDevice(match![2])).toBe(false);
    expect(validateSession(casey.rawSessionId)).not.toBeNull();

    expect(await auditRows(o, owner.rawSessionId, "admin.message")).toEqual([
      [agent.id],
    ]);
  });

  // An agent with no manager exists only in legacy state (spawn always sets
  // one), and agent names are unique in the office (shared/office-state.ts),
  // so neither has a case here.
  it("finds an agent by its name, and refuses an unknown name and an empty text", async () => {
    const o = await office();
    await o.srv.seedOwner("Morgan");
    const morgan = { name: "Morgan", id: idOf("Morgan") };
    const solo = await ownedAgent(o, "Solo", morgan);
    const other = await ownedAgent(o, "Other", morgan);

    const byName = await admin(o, "/admin/message", {
      agent: "Solo",
      text: "hello",
    });
    expect({ status: byName.status, agentId: byName.body.agentId }).toEqual({
      status: 200,
      agentId: solo.id,
    });
    await waitUntil(
      () => sentTo(o, solo.id).some((t) => t.includes("hello")),
      "Solo got the message",
    );

    const unknown = await admin(o, "/admin/message", {
      agent: "Nobody",
      text: "hello",
    });
    expect(unknown.status).toBe(404);

    const empty = await admin(o, "/admin/message", {
      agent: solo.id,
      text: "  ",
    });
    expect(empty.status).toBe(400);
    expect(sentTo(o, other.id).some((t) => t.includes("hello"))).toBe(false);
  });

  it("never answers a prompt that waits for the member", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    const agent = await ownedAgent(o, "Helper", {
      name: "Morgan",
      id: idOf("Morgan"),
    });
    const opened = await o.srv.http(`/api/agents/${agent.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "/model" }),
      rawSessionId: owner.rawSessionId,
    });
    expect(opened.status).toBe(200);
    const pending = () =>
      o.srv.agentManager
        .getPendingInteractions()
        .filter((item) => item.agentId === agent.id);
    await waitUntil(() => pending().length === 1, "the /model picker opens");
    const before = sentTo(o, agent.id).length;

    const res = await admin(o, "/admin/message", {
      agent: agent.id,
      text: "1",
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("awaits_member_answer");
    expect(pending().length).toBe(1);
    expect(sentTo(o, agent.id).length).toBe(before);
  });

  it("keeps a pack member manager's limits on a command", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    await o.srv.seedMember("Casey");
    const room = o.srv.agentManager.getRooms()[0].id;
    const setPack = async (areas: MemberPack["areas"]) => {
      const pack: MemberPack = { areas, agentCeiling: "chat" };
      const res = await o.srv.http(`/api/users/Casey/access`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowedRooms: [room], pack }),
        rawSessionId: owner.rawSessionId,
      });
      expect(res.status).toBe(200);
      expect(getUserByName("Casey")?.pack).toEqual(pack);
    };
    await setPack({ agents: "write", logs: "read" });
    const agent = await ownedAgent(o, "Helper", {
      name: "Casey",
      id: idOf("Casey"),
    });
    const lowered = await o.srv.http(`/api/agents/${agent.id}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access: "chat" }),
      rawSessionId: owner.rawSessionId,
    });
    expect(lowered.status).toBe(200);
    expect(o.srv.agentManager.getAgent(agent.id)?.userId).toBe(idOf("Casey"));

    // /rename (it sets the topic) needs agentManagement write, which Casey's
    // pack lacks.
    const refused = await admin(o, "/admin/message", {
      agent: agent.id,
      text: "/rename first try",
    });
    expect({ status: refused.status, code: refused.body.code }).toEqual({
      status: 403,
      code: "forbidden",
    });

    // With the area in the pack, the same command runs: the refusal above is
    // the pack, not the socket.
    await setPack({ agents: "write", logs: "read", agentManagement: "write" });
    const allowed = await admin(o, "/admin/message", {
      agent: agent.id,
      text: "/rename second try",
    });
    expect(allowed.status).toBe(200);
    await waitUntil(
      () => o.srv.agentManager.getAgent(agent.id)?.topic === "second try",
      "the rename runs",
    );
    // The refused command left no trace: no echo in the chat.
    const echoes = (text: string) =>
      o.srv.agentManager
        .getAgentLogs(agent.id)
        .filter((e) => e.kind === "user_message" && e.content === text).length;
    expect(echoes("/rename second try")).toBe(1);
    expect(echoes("/rename first try")).toBe(0);
  });
});

describe("POST /admin/revoke", () => {
  it("signs out every device of the last owner and removes their links, with no last-owner guard", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const second = await mintInvite({
      userId: idOf("Morgan"),
      createdBy: "(admin-cli)",
      kind: "owner",
      ttlMs: OWNER_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!second.ok) throw new Error("mint failed");
    const laptop = await acceptInvite(second.rawToken, { userAgent: "test" });
    if (!laptop.ok) throw new Error("accept failed");
    const pending = await mintInvite({
      userId: idOf("Morgan"),
      createdBy: "(admin-cli)",
      kind: "owner",
      ttlMs: OWNER_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!pending.ok) throw new Error("mint failed");
    const ws = await o.srv.connectWs(owner.rawSessionId);

    const res = await admin(o, "/admin/revoke", { name: "Morgan" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sessions: 2, links: 1 });
    expect(validateSession(owner.rawSessionId)).toBeNull();
    expect(validateSession(laptop.rawSessionId)).toBeNull();
    expect("error" in peekInvite(pending.rawToken)).toBe(true);
    await waitUntil(
      () => ws.raw.readyState === WebSocket.CLOSED,
      "the owner's socket closes",
    );
    // Nobody else is signed out.
    expect(validateSession(casey.rawSessionId)).not.toBeNull();

    // Root signs the owner in again at once.
    const link = await admin(o, "/admin/sign-in-link", { name: "Morgan" });
    expect(link.status).toBe(200);
    const back = await acceptInvite(tokenOf(link.body.url), {
      userAgent: "test",
    });
    expect(back.ok).toBe(true);
  });

  it("leaves the member's API tokens working and counts them, shows the removed link in an open Invites pane, and audits it", async () => {
    const o = await office();
    const owner = await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const minted = await o.srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Script", expiresInDays: null }),
      rawSessionId: casey.rawSessionId,
    });
    expect(minted.status).toBe(201);
    const token = ((await minted.json()) as ApiTokenCreateRes).token;
    const withToken = () =>
      fetch(`${o.srv.baseUrl}/agents`, {
        headers: { Authorization: `Bearer ${token}`, Connection: "close" },
      });
    expect((await withToken()).status).toBe(200);
    const link = await mintInvite({
      userId: idOf("Casey"),
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    expect(link.ok).toBe(true);
    const ws = await o.srv.connectWs(owner.rawSessionId);
    const from = ws.messages.length;

    const res = await admin(o, "/admin/revoke", { name: "Casey" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      sessions: 1,
      links: 1,
      apiTokens: 1,
    });
    expect(validateSession(casey.rawSessionId)).toBeNull();
    expect((await withToken()).status).toBe(200);
    expect(validateSession(owner.rawSessionId)).not.toBeNull();

    await waitUntil(
      () => invitesFramesAfter(ws, from).length > 0,
      "invites_list after the revoke",
    );
    const frames = invitesFramesAfter(ws, from);
    expect(
      frames[frames.length - 1].invites.filter((i) => i.username === "Casey")
        .length,
    ).toBe(0);
    ws.close();

    expect(await auditRows(o, owner.rawSessionId, "admin.revoke")).toEqual([
      [idOf("Casey")],
    ]);
  });

  it("ends the sessions now, still removes the links, and answers 500 when the sessions file cannot be written", async () => {
    const o = await office();
    await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const link = await mintInvite({
      userId: idOf("Casey"),
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!link.ok) throw new Error("mint failed");
    const ws = await o.srv.connectWs(casey.rawSessionId);
    // A folder where the write puts its temp file: the write fails, the file
    // on disk keeps the session.
    const blocker = join(STATE_ROOT, "sessions.json.tmp");
    mkdirSync(blocker);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    let res: { status: number; body: Record<string, unknown> };
    try {
      res = await admin(o, "/admin/revoke", { name: "Casey" });
    } finally {
      errors.mockRestore();
      rmSync(blocker, { recursive: true, force: true });
    }
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ ok: false, sessions: 1 });
    // Fail closed: the session is gone from memory and the socket closes, and
    // the links go too: a live link would sign the person in again.
    expect(validateSession(casey.rawSessionId)).toBeNull();
    expect("error" in peekInvite(link.rawToken)).toBe(true);
    await waitUntil(
      () => ws.raw.readyState === WebSocket.CLOSED,
      "Casey's socket closes",
    );
  });

  it("answers 500 and keeps the link when the invites file cannot be written, after the sessions end", async () => {
    const o = await office();
    await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const link = await mintInvite({
      userId: idOf("Casey"),
      createdBy: "Morgan",
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!link.ok) throw new Error("mint failed");
    const blocker = join(STATE_ROOT, "invites.json.tmp");
    mkdirSync(blocker);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    let res: { status: number; body: Record<string, unknown> };
    try {
      res = await admin(o, "/admin/revoke", { name: "Casey" });
    } finally {
      errors.mockRestore();
      rmSync(blocker, { recursive: true, force: true });
    }
    expect(res.status).toBe(500);
    expect(res.body.ok).toBe(false);
    expect(validateSession(casey.rawSessionId)).toBeNull();
    expect("error" in peekInvite(link.rawToken)).toBe(false);
  });
});

// Task 7dfadcb8: admin revoke and member delete end every way in, as one
// step: sessions, sign-in links, paired browsers and computers, and pending
// pairing codes. Agents stay.
describe("admin revoke and member delete end every way in", () => {
  const json = { "Content-Type": "application/json" };
  const post = (o: Office, who: { rawSessionId: string }, path: string) =>
    o.srv.http(path, {
      method: "POST",
      headers: json,
      body: "{}",
      rawSessionId: who.rawSessionId,
    });
  const browserCode = async (o: Office, who: { rawSessionId: string }) => {
    const res = await post(o, who, "/api/me/browser/pair");
    expect(res.status).toBe(200);
    return String(((await res.json()) as { code: string }).code);
  };
  const computerKey = async (o: Office, who: { rawSessionId: string }) => {
    const res = await post(o, who, "/api/me/computer/pair");
    expect(res.status).toBe(200);
    return parsePairingKey(
      String(((await res.json()) as { key: string }).key),
    )!;
  };
  const hello = (auth: { code: string } | { credential: unknown }) => ({
    kind: "hello",
    version: 4,
    ...auth,
  });
  // A paired browser: its credential and its live socket.
  async function pairBrowser(o: Office, who: { rawSessionId: string }) {
    const socket = await extensionSocket(
      o.srv,
      hello({ code: await browserCode(o, who) }),
    );
    const paired = await socket.wait("paired");
    await socket.wait("ready");
    return { credential: String(paired.credential), socket };
  }
  // What the office answers a browser hello: "ready" or "refused".
  async function browserAnswer(
    o: Office,
    auth: { code: string } | { credential: string },
  ): Promise<string> {
    const socket = await extensionSocket(o.srv, hello(auth));
    for (let i = 0; i < 400; i++) {
      const kind = socket.messages
        .map((m) => String(m.kind))
        .find((k) => k === "ready" || k === "refused");
      if (kind) {
        socket.ws.close();
        return kind;
      }
      if (socket.closed()) return "closed";
      await Bun.sleep(5);
    }
    socket.ws.close();
    throw new Error("no answer to the browser hello");
  }
  const companions: OfficeConnection[] = [];
  afterEach(() => {
    for (const c of companions.splice(0)) c.close();
  });
  const companionOf = (key: { origin: string }, auth: OfficeAuth) => {
    const events = { credential: "", refused: false };
    const c = connect(
      socketUrl(key.origin)!,
      auth,
      () => Promise.resolve({ ok: true, content: [] } as never),
      { companion: "test", os: "linux", computerName: "Desk" },
      {
        paired: (cred) => (events.credential = cred),
        refused: () => (events.refused = true),
        reconnectMs: 50,
      },
    );
    companions.push(c);
    return { c, events };
  };
  async function pairComputer(o: Office, who: { rawSessionId: string }) {
    const key = await computerKey(o, who);
    const live = companionOf(key, { code: key.code });
    await waitUntil(() => live.events.credential !== "", "computer paired");
    return { key, credential: live.events.credential, live };
  }
  // What the office answers a companion hello: true when it refuses.
  async function computerRefused(
    key: { origin: string },
    auth: OfficeAuth,
  ): Promise<boolean> {
    const probe = companionOf(key, auth);
    const how = await Promise.race([
      probe.c.done,
      Bun.sleep(1_500).then(() => "still connected" as const),
    ]);
    probe.c.close();
    return how === "refused";
  }

  it("admin revoke removes the member's paired browsers and computers and their pending codes, and nobody else's", async () => {
    const o = await office();
    const morgan = await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const dana = await o.srv.seedMember("Dana");
    const agent = await ownedAgent(o, "Casey's agent", {
      name: "Casey",
      id: idOf("Casey"),
    });
    const browser = await pairBrowser(o, casey);
    const pendingBrowser = await browserCode(o, casey);
    const computer = await pairComputer(o, casey);
    const pendingComputer = await computerKey(o, casey);
    const danaBrowser = await pairBrowser(o, dana);
    const danaPending = await browserCode(o, dana);

    const res = await admin(o, "/admin/revoke", { name: "Casey" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sessions: 1, devices: 2 });

    // The live connections end, and neither device can come back.
    expect(await browser.socket.waitClosed()).toBe(4003);
    await waitUntil(() => computer.live.events.refused, "computer refused");
    expect(await browserAnswer(o, { credential: browser.credential })).toBe(
      "refused",
    );
    expect(
      await computerRefused(computer.key, { credential: computer.credential }),
    ).toBe(true);
    // A code minted before the revoke does not pair after it.
    expect(await browserAnswer(o, { code: pendingBrowser })).toBe("refused");
    expect(
      await computerRefused(pendingComputer, { code: pendingComputer.code }),
    ).toBe(true);

    // Another member keeps their browser and their pending code, and the
    // member's agent stays (agents are not a sign-in).
    expect(danaBrowser.socket.closed()).toBe(false);
    expect(await browserAnswer(o, { code: danaPending })).toBe("ready");
    expect(validateSession(dana.rawSessionId)).not.toBeNull();
    expect(validateSession(morgan.rawSessionId)).not.toBeNull();
    expect(
      o.srv.agentManager.getAllAgents().some((a) => a.id === agent.id),
    ).toBe(true);
    browser.socket.ws.close();
    danaBrowser.socket.ws.close();
  });

  it("a link accepted while the revoke runs gives no session that outlives it", async () => {
    const o = await office();
    await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const link = await admin(o, "/admin/sign-in-link", { name: "Casey" });
    expect(link.status).toBe(200);
    // Started in this order with no await between: today the accept lands
    // between the sessions step and the links step.
    const revoke = handleRevoke({ name: "Casey" }, undefined);
    const accept = acceptInvite(tokenOf(link.body.url), { userAgent: "test" });
    const [res, accepted] = await Promise.all([revoke, accept]);
    expect(res.status).toBe(200);
    expect(validateSession(casey.rawSessionId)).toBeNull();
    // Either the link was gone, or its session ended with the others.
    const live = accepted.ok ? validateSession(accepted.rawSessionId) : null;
    expect(live).toBeNull();
    expect("error" in peekInvite(tokenOf(link.body.url))).toBe(true);
  });

  // A POST as `who` that sends its headers now (the office resolves who is
  // calling and waits for the body) and its body only on finish().
  function held(
    o: Office,
    who: { rawSessionId: string },
    path: string,
    body: string,
  ) {
    let finish!: () => void;
    const ready = new Promise<void>((r) => (finish = r));
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await ready;
        if (body) controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    const res = fetch(`${o.srv.baseUrl}${path}`, {
      method: "POST",
      body: stream,
      headers: {
        ...json,
        Origin: buildPublicOrigin().origin,
        Connection: "close",
        Cookie: `${sessionCookieName()}=${who.rawSessionId}`,
      },
    } as RequestInit);
    return { res, finish };
  }
  // The code of a pair answer, or null when the office refused.
  const codeOf = async (res: Response, field: "code" | "key") =>
    res.status === 200
      ? String(((await res.json()) as Record<string, string>)[field])
      : null;

  it("a pairing code or browser made while a member delete runs does not work after a restore", async () => {
    const o = await office();
    const morgan = await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    const caseyId = idOf("Casey");
    const store = extensionService!.store;
    // A computer pair request already in flight when the delete starts (the
    // computer's own code store, so the browser codes below do not void it).
    const inFlight = held(o, casey, "/api/me/computer/pair", "{}");
    await Bun.sleep(100);
    // Hold the auth mutex from the moment the delete removes the member's
    // devices: the delete then waits at its next auth step, and Casey's
    // session acts in that window.
    let release!: () => void;
    const holding = new Promise<void>((r) => (release = r));
    let gateQueued = false;
    const revokeDevices = store.revoke.bind(store);
    const revokeSpy = spyOn(store, "revoke").mockImplementation((member) => {
      const count = revokeDevices(member);
      if (member === caseyId && !gateQueued) {
        gateQueued = true;
        void removeOwnerUnlessStranding("no-such-user", () => holding);
      }
      return count;
    });
    let deleteDone = false;
    try {
      const deleting = o.srv
        .http("/api/users/Casey", {
          method: "DELETE",
          rawSessionId: morgan.rawSessionId,
        })
        .then((r) => {
          deleteDone = true;
          return r;
        });
      await waitUntil(() => gateQueued, "the delete removes the devices");
      await Bun.sleep(20);
      // In the window: the in-flight request ends, a new request pairs a
      // browser, and another mints a code.
      inFlight.finish();
      const inFlightRes = await inFlight.res;
      const inFlightKey = await codeOf(inFlightRes, "key");
      const first = await post(o, casey, "/api/me/browser/pair");
      const firstCode = await codeOf(first, "code");
      let windowCredential: string | null = null;
      if (firstCode !== null) {
        const socket = await extensionSocket(o.srv, hello({ code: firstCode }));
        for (let i = 0; i < 200 && !socket.closed(); i++) {
          const paired = socket.messages.find((m) => m.kind === "paired");
          if (paired) {
            windowCredential = String(paired.credential);
            break;
          }
          if (socket.messages.some((m) => m.kind === "refused")) break;
          await Bun.sleep(5);
        }
        socket.ws.close();
      }
      const second = await post(o, casey, "/api/me/browser/pair");
      const windowCode = await codeOf(second, "code");
      // The window was open for all three: the delete had not finished.
      expect(deleteDone).toBe(false);
      release();
      expect((await deleting).ok).toBe(true);
      expect(getUserByName("Casey")).toBeUndefined();

      const restored = await o.srv.http(
        `/api/removed-members/${caseyId}/restore`,
        {
          method: "POST",
          headers: json,
          body: "{}",
          rawSessionId: morgan.rawSessionId,
        },
      );
      expect(restored.status).toBe(200);
      expect(idOf("Casey")).toBe(caseyId);
      const works = async (auth: { code: string } | { credential: string }) =>
        (await browserAnswer(o, auth)) === "ready";
      expect({
        statuses: [inFlightRes.status, first.status, second.status],
        inFlightCodeWorks:
          inFlightKey !== null &&
          !(await computerRefused(parsePairingKey(inFlightKey)!, {
            code: parsePairingKey(inFlightKey)!.code,
          })),
        windowBrowserWorks:
          windowCredential !== null &&
          (await works({ credential: windowCredential })),
        windowCodeWorks:
          windowCode !== null && (await works({ code: windowCode })),
      }).toEqual({
        statuses: [401, 401, 401],
        inFlightCodeWorks: false,
        windowBrowserWorks: false,
        windowCodeWorks: false,
      });
    } finally {
      release();
      revokeSpy.mockRestore();
    }
  });

  it("a pairing or link request whose body arrives after the revoke is refused and mints nothing", async () => {
    const o = await office();
    await o.srv.seedOwner("Morgan");
    const casey = await o.srv.seedMember("Casey");
    // Each request is in at the door as Casey's before the revoke. The
    // executor reads the session again after the body (task 6998dc65), so the
    // 401 comes from there, before each route's own check.
    const caseyId = idOf("Casey");
    const browser = await admittedAtTheDoor(caseyId, () =>
      held(o, casey, "/api/me/browser/pair", "{}"),
    );
    const computer = await admittedAtTheDoor(caseyId, () =>
      held(o, casey, "/api/me/computer/pair", "{}"),
    );
    const selfLink = await admittedAtTheDoor(caseyId, () =>
      held(o, casey, "/api/invites/self", ""),
    );
    const res = await admin(o, "/admin/revoke", { name: "Casey" });
    expect(res.status).toBe(200);
    expect(validateSession(casey.rawSessionId)).toBeNull();
    for (const r of [browser, computer, selfLink]) r.finish();
    const answers = await Promise.all(
      [browser, computer, selfLink].map(async (r) => (await r.res).status),
    );
    expect(answers).toEqual([401, 401, 401]);
    // Nothing was minted: Casey has no unused link.
    expect(
      listInvitesForUser({ id: idOf("Casey"), name: "Casey" }).length,
    ).toBe(0);
  });
});

// Task d8c886bc: a stolen owner session sets the owner's own sign-in email to
// an address the attacker holds and confirms it. Admin revoke then also
// removes the member's sign-in email, so the email sign-in wall no longer
// signs the attacker in. Email sign-in is on (mail, Public URL, the switch).
describe("admin revoke removes the sign-in email", () => {
  afterEach(resetEmailFixture);

  // The email fixture's office (Morgan, owner, morgan@example.com confirmed;
  // switch on) with this file's admin socket.
  async function mailOffice() {
    const peer: { uid: number | null } = { uid: 0 };
    const socketPath = join(freshFolder(), "admin.sock");
    const { srv, owner } = await emailOffice({
      server: {
        startServer: {
          adminSocket: { socketPath, readPeerUid: () => peer.uid },
        },
      },
    });
    await waitUntil(() => existsSync(socketPath), "the admin socket starts");
    const o: Office = { srv, peer, socketPath };
    return { o, srv, owner };
  }

  // The stolen session sets Morgan's own address to the attacker's, and the
  // attacker confirms it from the mailbox.
  async function attackerAddress(srv: TestServer, owner: SeededIdentity) {
    const set = await setEmail(srv, owner, "Morgan", ATTACKER);
    expect(set.status).toBe(200);
    const confirm = mailsTo(ATTACKER, "confirm");
    expect(confirm.length).toBe(1);
    await acceptForm(srv, mailTokenOf(confirm[0]), owner.rawSessionId);
    const now = getMemberEmail(idOf("Morgan"));
    expect({ email: now?.email, confirmed: now?.confirmedAt != null }).toEqual({
      email: ATTACKER,
      confirmed: true,
    });
  }
  const ATTACKER = "attacker@example.com";

  // Type the code of each sign-in mail to `to` in the browser that holds
  // `pending` (the wall mails only a code, task c87cb819); the member's live
  // sessions after it.
  async function signInsFromMails(
    srv: TestServer,
    to: string,
    name: string,
    pending: string,
  ) {
    for (const mail of mailsTo(to, "signIn"))
      await postCode(srv, emailCodeOf(wallTokenOf(mail)), pending);
    return listActiveSessionsForUserId(idOf(name)).length;
  }

  it("removes the revoked member's address and says so; the wall then signs that address in as nobody, and other addresses stay", async () => {
    const { o, srv, owner } = await mailOffice();
    await attackerAddress(srv, owner);
    const casey = await confirmedMember(
      srv,
      owner,
      "Casey",
      "casey@example.com",
    );
    await srv.seedMember("Dana");

    const res = await admin(o, "/admin/revoke", { name: "Morgan" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sessions: 1, email: true });
    expect(getMemberEmail(idOf("Morgan"))).toBeNull();
    expect(validateSession(owner.rawSessionId)).toBeNull();

    // The attacker asks the wall for a link: no link, no mail, no session.
    await wallAndWait(srv, ATTACKER);
    expect(mailsTo(ATTACKER, "signIn").length).toBe(0);
    expect(emailRowsOf("Morgan").length).toBe(0);
    expect(listActiveSessionsForUserId(idOf("Morgan")).length).toBe(0);

    // The control: the wall is live, and Casey's address still signs Casey in.
    const caseyAddress = getMemberEmail(casey.id);
    expect(caseyAddress?.email).toBe("casey@example.com");
    expect(caseyAddress?.confirmedAt).not.toBeNull();
    await wallAndWait(srv, "casey@example.com");
    expect(mailsTo("casey@example.com", "signIn").length).toBe(1);

    // A member with no address: the answer says nothing was removed.
    const dana = await admin(o, "/admin/revoke", { name: "Dana" });
    expect(dana.status).toBe(200);
    expect(dana.body).toMatchObject({ ok: true, email: false });
  });

  it("a wall row minted after the revoke, for an address matched before it: its code does not sign in", async () => {
    const { srv, owner } = await mailOffice();
    await attackerAddress(srv, owner);
    // Started in this order with no await between: the revoke takes the auth
    // mutex first, the job matches the address now and mints after the
    // revoke.
    const revoke = handleRevoke({ name: "Morgan" }, undefined);
    // The job's match runs while the address is still Morgan's.
    expect(getMemberEmail(idOf("Morgan"))?.email).toBe(ATTACKER);
    const pending = newPendingValue();
    const job = runEmailSignInJob(
      ATTACKER,
      null,
      pendingHashOf(pending),
      () => true,
    );
    const [res] = await Promise.all([revoke, job]);
    expect(res.status).toBe(200);
    // The job minted and mailed: the race window was hit.
    expect(mailsTo(ATTACKER, "signIn").length).toBe(1);
    expect(await signInsFromMails(srv, ATTACKER, "Morgan", pending)).toBe(0);
    expect(getMemberEmail(idOf("Morgan"))).toBeNull();
  });

  // A request as `who` that sends its headers now (the office resolves who
  // is calling and waits for the body) and its body only on finish().
  function heldRequest(
    srv: TestServer,
    who: { rawSessionId: string },
    method: "PUT" | "POST",
    path: string,
    body: string,
  ) {
    let finish!: () => void;
    const ready = new Promise<void>((r) => (finish = r));
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await ready;
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    const res = fetch(`${srv.baseUrl}${path}`, {
      method,
      body: stream,
      headers: {
        "Content-Type": "application/json",
        Origin: buildPublicOrigin().origin,
        Connection: "close",
        Cookie: `${sessionCookieName()}=${who.rawSessionId}`,
      },
    } as RequestInit);
    return { res, finish };
  }

  it("an email change whose body arrives after the revoke of its caller is refused and saves nothing", async () => {
    const { o, srv, owner } = await mailOffice();
    // Pat never signed in: an unconfirmed address of Pat's is one the wall
    // matches.
    const patId = await pendingMember(srv, owner, "Pat", "pat@example.com");
    // Each request is in at the door as Morgan's before the revoke; the
    // executor reads the session again after the body (task 6998dc65).
    const morganId = idOf("Morgan");
    const ownAddress = await admittedAtTheDoor(morganId, () =>
      heldRequest(
        srv,
        owner,
        "PUT",
        "/api/users/Morgan/email",
        JSON.stringify({ email: ATTACKER }),
      ),
    );
    const patAddress = await admittedAtTheDoor(morganId, () =>
      heldRequest(
        srv,
        owner,
        "PUT",
        "/api/users/Pat/email",
        JSON.stringify({ email: "attacker2@example.com" }),
      ),
    );
    const res = await admin(o, "/admin/revoke", { name: "Morgan" });
    expect(res.status).toBe(200);
    for (const r of [ownAddress, patAddress]) r.finish();
    expect(
      await Promise.all(
        [ownAddress, patAddress].map(async (r) => (await r.res).status),
      ),
    ).toEqual([401, 401]);
    expect(getMemberEmail(idOf("Morgan"))).toBeNull();
    expect(getMemberEmail(patId)?.email).toBe("pat@example.com");
    // The attacker's address signs nobody in as Pat.
    await wallAndWait(srv, "attacker2@example.com");
    expect(mailsTo("attacker2@example.com", "signIn").length).toBe(0);
  });

  it("answers 500 with every count when the address cannot be removed, after the sessions and links end", async () => {
    const { o, srv, owner } = await mailOffice();
    await attackerAddress(srv, owner);
    const link = await mintInvite({
      userId: idOf("Morgan"),
      createdBy: "(admin-cli)",
      kind: "owner",
      ttlMs: OWNER_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!link.ok) throw new Error("mint failed");
    // A folder where the write puts its temp file: the write fails.
    const blocker = join(MAIL_DIR, "member-emails.json.tmp");
    mkdirSync(blocker);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    let res: { status: number; body: Record<string, unknown> };
    try {
      res = await admin(o, "/admin/revoke", { name: "Morgan" });
    } finally {
      errors.mockRestore();
      rmSync(blocker, { recursive: true, force: true });
    }
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      ok: false,
      sessions: 1,
      links: expect.any(Number),
      devices: 0,
      email: false,
    });
    expect(validateSession(owner.rawSessionId)).toBeNull();
    expect("error" in peekInvite(link.rawToken)).toBe(true);
    // The answer is honest: the address is still there.
    expect(getMemberEmail(idOf("Morgan"))?.email).toBe(ATTACKER);
  });
});

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
