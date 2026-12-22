// The agent ceiling of member permission packs (task 134b8f77, part 3)
// through the real HTTP server. The agents a member with a pack manages sit
// at or below pack.agentCeiling: a request that would put one above it is
// refused, whoever asks (the member and their identities 403, an owner 409);
// a pack save, a manager change to the member, a revive and the boot move
// them down; an agent whose engine cannot run at the ceiling blocks the save
// and does not start. The member's agent sends as the member's pack (areas,
// rooms, ceiling) on /api and at the fire. A schedule with no target agent
// runs with a full shell, so a member with a pack has none; their apps run
// only while the pack gives apps write. Part 2's side is member-pack.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { getUserByName } from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { STATE_ROOT } from "../config.ts";
import { appSecretsDir, appSecretsPath } from "../app-secrets.ts";
import {
  createMemberUsageCap,
  setMemberUsageCapForTests,
} from "../member-usage-cap.ts";
import { WEEK_MS } from "../office-usage.ts";
import { buildOfficeEnv } from "../env-loader.ts";
import { effectiveProviderDirectory } from "../provider-folders.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { AgentInfo, Cronjob } from "../../shared/types.ts";

// Protocol values: the refusal codes.
const ABOVE_AGENT_CEILING = "above_agent_ceiling";
const ABOVE_MEMBER_CEILING = "above_member_ceiling";
const CANNOT_MOVE_DOWN = "agents_cannot_move_down";
const NOT_FIT = "agent_does_not_fit";

let server: TestServer | null = null;
const folders: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "member-ceiling-"));
  folders.push(dir);
  return dir;
}

interface Res {
  status: number;
  body: unknown;
}

const errorOf = (res: Res) =>
  ((res.body as { error?: Record<string, unknown> } | null)?.error ??
    {}) as Record<string, unknown>;
const outcome = (res: Res) => ({
  status: res.status,
  code: errorOf(res).code as string | undefined,
});

// Morgan owns the office and Casey is a member with access to its first room.
async function office(
  fakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
  }),
) {
  const srv = await startTestServer({ fakeBackend });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Casey");
  const o = {
    srv,
    owner: owner.rawSessionId,
    ownerName: owner.username,
    ownerId: getUserByName(owner.username)!.id,
    casey: member.rawSessionId,
    caseyName: member.username,
    caseyId: getUserByName(member.username)!.id,
    room: srv.agentManager.getRooms()[0].id,
  };
  expect((await setPack(o, undefined)).status).toBe(200);
  return o;
}
type Office = Awaited<ReturnType<typeof office>>;

async function asSession(
  o: Office,
  session: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await o.srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    rawSessionId: session,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const asOwner = (o: Office, method: string, path: string, body?: unknown) =>
  asSession(o, o.owner, method, path, body);
const asCasey = (o: Office, method: string, path: string, body?: unknown) =>
  asSession(o, o.casey, method, path, body);

async function asBearer(
  o: Office,
  bearer: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await fetch(`${o.srv.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      Connection: "close",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function setPack(o: Office, pack: MemberPack | null | undefined) {
  return asOwner(o, "PUT", `/api/users/${o.caseyName}/access`, {
    allowedRooms: [o.room],
    ...(pack !== undefined ? { pack } : {}),
  });
}

async function packCasey(o: Office, pack: MemberPack | null): Promise<void> {
  const res = await setPack(o, pack);
  expect({
    status: res.status,
    pack: getUserByName(o.caseyName)?.pack,
  }).toEqual({ status: 200, pack: pack ?? undefined });
}

async function spawn(
  o: Office,
  name: string,
  manager: "Morgan" | "Casey" = "Morgan",
  opts: {
    agentType?: AgentInfo["agentType"];
    modelFamily?: string;
    cwd?: string;
  } = {},
): Promise<AgentInfo> {
  const agent = await o.srv.agentManager.spawn(
    name,
    opts.cwd ?? freshFolder(),
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    opts.modelFamily,
    undefined,
    manager === "Morgan" ? o.ownerName : o.caseyName,
    opts.agentType ?? "claude",
    undefined,
    manager === "Morgan" ? o.ownerId : o.caseyId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

// Moves an agent with the owner's slider. At office and folder the agent
// gets the fixed grant (task 82da687b).
async function lower(
  o: Office,
  agent: AgentInfo,
  access: "chat" | "office" | "folder",
): Promise<void> {
  const res = await asOwner(o, "PUT", `/api/agents/${agent.id}/access`, {
    access,
  });
  expect({ agent: agent.name, status: res.status }).toEqual({
    agent: agent.name,
    status: 200,
  });
}

function tokenOf(agentId: string): string {
  const token = getAgentTokenRaw(agentId);
  if (!token) throw new Error(`no live token for ${agentId}`);
  return token;
}

const agentOf = (o: Office, id: string): AgentInfo => {
  const agent = o.srv.agentManager.getAgent(id);
  if (!agent) throw new Error(`no live agent ${id}`);
  return agent;
};
const isLive = (o: Office, id: string) =>
  o.srv.agentManager.getAllAgents().some((a) => a.id === id);

// The stop an agent holds, for one comparison. Below Standard its token
// gets the fixed grant, capped live by its member's pack.
const grantOf = (o: Office, id: string) => {
  const agent = agentOf(o, id);
  return {
    access: agent.access ?? "standard",
    privileged: agent.privileged ?? false,
  };
};

// What an agent's token may do with tasks: the fixed grant has tasks write,
// so a refused write is the member's pack, read live.
async function taskReach(o: Office, agentId: string) {
  const token = tokenOf(agentId);
  const read = await asBearer(o, token, "GET", "/api/tasks");
  const write = await asBearer(o, token, "POST", "/api/tasks", {
    title: "reach",
  });
  return { read: read.status, write: write.status };
}

// The stops of the sessions the backend made for an agent after `mark`.
const stopsSince = (
  o: Office,
  agentId: string,
  mark: ReadonlySet<FakeSession>,
): string[] =>
  o.srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId && !mark.has(s))
    .map((s) => s.opts.access ?? "standard");
const markSessions = (o: Office) => new Set(o.srv.fakeBackend.sessions);

const sentTexts = (o: Office, agentId: string): string[] =>
  o.srv.fakeBackend.sessions
    .filter((s) => s.opts.agentId === agentId)
    .flatMap((s) => s.sent.map((m) => m.text));

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

// The owner talks to an agent, which makes its session.
async function talkTo(o: Office, agent: AgentInfo, text: string) {
  const res = await asOwner(o, "POST", `/api/agents/${agent.id}/messages`, {
    text,
  });
  expect({ agent: agent.name, status: res.status }).toEqual({
    agent: agent.name,
    status: 200,
  });
  await waitUntil(
    () => sentTexts(o, agent.id).some((t) => t.includes(text)),
    `${agent.name} got "${text}"`,
  );
}

// A pack that counts for the messaging rule, and one that does not (memory
// write reaches everything already): the ceiling binds both. The counted one
// covers the fixed grant of an agent at Office (task 82da687b), so its
// agents fit it.
const COUNTED: MemberPack = {
  areas: {
    agents: "write",
    agentManagement: "write",
    tasks: "write",
    asks: "write",
    // The room chats at read: enough to fit an agent at Office (task 5b055cf3).
    membersChat: "read",
  },
  agentCeiling: "office",
};
const UNCOUNTED: MemberPack = {
  areas: { agents: "write", agentManagement: "write", memory: "write" },
  agentCeiling: "office",
};

describe("no request puts a member's agent above the member's ceiling", () => {
  for (const [label, pack] of [
    ["a pack that counts", COUNTED],
    ["a pack that does not count", UNCOUNTED],
  ] as const) {
    it(`the member, their agent and an owner, with ${label}`, async () => {
      const o = await office();
      const mine = await spawn(o, "Mine", "Casey");
      await lower(o, mine, "office");
      await packCasey(o, pack);
      const refusedToCasey = { status: 403, code: ABOVE_AGENT_CEILING };

      // The member raises their agent, or spawns one above the ceiling.
      expect(
        outcome(
          await asCasey(o, "PUT", `/api/agents/${mine.id}/access`, {
            access: "standard",
          }),
        ),
      ).toEqual(refusedToCasey);
      const before = o.srv.agentManager.getAllAgents().length;
      for (const access of [undefined, "standard", "folder"] as const) {
        const res = await asCasey(o, "POST", "/api/agents", {
          name: `New ${access ?? "default"}`,
          cwd: freshFolder(),
          roomId: o.room,
          agentType: "claude",
          ...(access ? { access } : {}),
        });
        expect({ access, ...outcome(res) }).toEqual({
          access,
          ...refusedToCasey,
        });
      }
      // The member's agent spawns above the ceiling: refused before the
      // ceiling, since the fixed grant of an agent below Standard has no
      // agentManagement (task 82da687b).
      const byAgent = await asBearer(
        o,
        tokenOf(mine.id),
        "POST",
        "/api/agents",
        {
          name: "By the agent",
          cwd: freshFolder(),
          roomId: o.room,
          agentType: "claude",
          access: "standard",
        },
      );
      expect(outcome(byAgent)).toEqual({ status: 403, code: "forbidden" });
      expect(o.srv.agentManager.getAllAgents()).toHaveLength(before);
      // The enabling condition: a spawn at the ceiling passes.
      // No folder: the member's agent works in the room's folder (task
      // 329974fe).
      const atCeiling = await asCasey(o, "POST", "/api/agents", {
        name: "At the ceiling",
        roomId: o.room,
        agentType: "claude",
        access: "office",
      });
      expect(atCeiling.status).toBe(201);

      // An owner raises the member's agent: refused with the member's
      // ceiling as the reason; a lowering passes.
      const refusedToOwner = { status: 409, code: ABOVE_MEMBER_CEILING };
      expect(
        outcome(
          await asOwner(o, "PUT", `/api/agents/${mine.id}/access`, {
            access: "standard",
          }),
        ),
      ).toEqual(refusedToOwner);
      expect(grantOf(o, mine.id)).toMatchObject({
        access: "office",
        privileged: false,
      });
      await lower(o, mine, "chat");
      // An owner's own agent is not bound by Casey's ceiling.
      const ownAgent = await spawn(o, "Morgan's");
      await lower(o, ownAgent, "office");
      expect(
        (
          await asOwner(o, "PUT", `/api/agents/${ownAgent.id}/access`, {
            access: "standard",
          })
        ).status,
      ).toBe(200);
    });
  }
});

describe("a manager change and a revive move the agent down", () => {
  const PACK: MemberPack = {
    areas: { agents: "write", tasks: "read" },
    agentCeiling: "office",
  };

  it("an owner hands a Standard agent to a member with a pack: it lands at the ceiling with the member's areas", async () => {
    const o = await office();
    await packCasey(o, PACK);
    const given = await spawn(o, "Given");
    const oldToken = tokenOf(given.id);
    const res = await asOwner(o, "PUT", `/api/agents/${given.id}/manager`, {
      userId: o.caseyId,
    });
    expect(res.status).toBe(200);
    await waitUntil(
      () => agentOf(o, given.id).access === "office",
      "the agent moved down",
    );
    expect({
      manager: agentOf(o, given.id).userId,
      ...grantOf(o, given.id),
    }).toEqual({
      manager: o.caseyId,
      access: "office",
      privileged: false,
    });
    // The fixed grant, capped live by the member's pack: tasks read only.
    expect(await taskReach(o, given.id)).toEqual({ read: 200, write: 403 });
    // The move rotated its token.
    expect(tokenOf(given.id)).not.toBe(oldToken);
    expect(
      (await asBearer(o, oldToken, "GET", "/api/tasks")).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it("refuses to hand over an agent whose engine cannot run at the ceiling, and changes nothing", async () => {
    const o = await office();
    await packCasey(o, PACK);
    // Codex on gpt-5.6-sol runs only at Standard.
    const codex = await spawn(o, "Codex-Unmovable", "Morgan", {
      agentType: "codex",
      modelFamily: "gpt-5.6-sol",
    });
    const res = await asOwner(o, "PUT", `/api/agents/${codex.id}/manager`, {
      userId: o.caseyId,
    });
    expect(outcome(res)).toEqual({ status: 409, code: CANNOT_MOVE_DOWN });
    expect(JSON.stringify(errorOf(res))).toContain(codex.name);
    expect({
      manager: agentOf(o, codex.id).userId,
      access: grantOf(o, codex.id).access,
    }).toEqual({ manager: o.ownerId, access: "standard" });
  });

  it("a revived agent of a member with a pack starts at the ceiling, never at its old stop", async () => {
    const o = await office();
    const old = await spawn(o, "Old", "Casey");
    await talkTo(o, old, "before the kill");
    expect(
      (await asOwner(o, "DELETE", `/api/agents/${old.id}`)).status,
    ).toBeLessThan(300);
    const codex = await spawn(o, "Codex-Unmovable", "Casey", {
      agentType: "codex",
      modelFamily: "gpt-5.6-sol",
    });
    expect(
      (await asOwner(o, "DELETE", `/api/agents/${codex.id}`)).status,
    ).toBeLessThan(300);
    await packCasey(o, PACK);

    const mark = markSessions(o);
    const revived = await asOwner(o, "POST", `/api/agents/${old.id}/revive`, {
      roomId: o.room,
    });
    expect(revived.status).toBe(200);
    expect(grantOf(o, old.id)).toEqual({
      access: "office",
      privileged: false,
    });
    await talkTo(o, agentOf(o, old.id), "after the revive");
    const stops = stopsSince(o, old.id, mark);
    // The enabling condition: the revive made a session, and each one the
    // agent got since is at the ceiling.
    expect(stops.length).toBeGreaterThan(0);
    expect(stops.every((s) => s === "office")).toBe(true);

    // An engine that cannot run at the ceiling: the revive is refused.
    const refused = await asOwner(o, "POST", `/api/agents/${codex.id}/revive`, {
      roomId: o.room,
    });
    expect(outcome(refused)).toEqual({ status: 409, code: CANNOT_MOVE_DOWN });
    expect(isLive(o, codex.id)).toBe(false);
  });

  it("the member revives their own Standard agent: it comes back at the ceiling", async () => {
    const o = await office();
    const old = await spawn(o, "Old", "Casey");
    expect(
      (await asOwner(o, "DELETE", `/api/agents/${old.id}`)).status,
    ).toBeLessThan(300);
    const revive = () =>
      asCasey(o, "POST", `/api/agents/${old.id}/revive`, { roomId: o.room });
    // A pack that counts for the messaging rule, without tasks and asks: the
    // agent at the ceiling gets the fixed grant, which does not fit it.
    await packCasey(o, {
      areas: { agents: "write", agentManagement: "write" },
      agentCeiling: "office",
    });
    expect(outcome(await revive())).toEqual({ status: 403, code: NOT_FIT });
    expect(isLive(o, old.id)).toBe(false);
    // A pack that covers the fixed grant.
    await packCasey(o, COUNTED);
    expect(outcome(await revive())).toEqual({ status: 200, code: undefined });
    expect(grantOf(o, old.id)).toEqual({
      access: "office",
      privileged: false,
    });
  });
});

describe("a pack save moves the member's agents down", () => {
  it("Standard and Privileged go to the ceiling with the member's areas; a folder the rules refuse lands at Office; the rest stays", async () => {
    const o = await office();
    // Under a pack, a Folder agent keeps its files in its room's folder
    // (task 329974fe).
    const roomFolder = freshFolder();
    expect(
      (await asOwner(o, "PATCH", `/api/rooms/${o.room}`, { cwd: roomFolder }))
        .status,
    ).toBeLessThan(300);
    const standard = await spawn(o, "Standard", "Casey", { cwd: roomFolder });
    const privileged = await spawn(o, "Privileged", "Casey", {
      cwd: roomFolder,
    });
    expect(
      (
        await asOwner(o, "PUT", `/api/agents/${privileged.id}/privileged`, {
          privileged: true,
        })
      ).status,
    ).toBe(200);
    // The office state is a folder the folder rules refuse.
    const inState = await spawn(o, "In the state", "Casey", {
      cwd: o.srv.workDir,
    });
    const atOffice = await spawn(o, "At office", "Casey");
    await lower(o, atOffice, "office");
    const atChat = await spawn(o, "At chat", "Casey");
    await lower(o, atChat, "chat");
    // At the ceiling, in a folder that is not the room's.
    const atFolder = await spawn(o, "At folder", "Casey");
    await lower(o, atFolder, "folder");
    const others = await spawn(o, "Morgan's");
    const tokens = Object.fromEntries(
      [standard, privileged, inState, atOffice, atChat, others].map((a) => [
        a.name,
        tokenOf(a.id),
      ]),
    );

    const pack: MemberPack = {
      areas: { agents: "write", tasks: "read" },
      agentCeiling: "folder",
    };
    await packCasey(o, pack);
    await waitUntil(
      () =>
        [standard, privileged, inState, atFolder].every(
          (a) => (agentOf(o, a.id).access ?? "standard") !== "standard",
        ),
      "the moves landed",
    );
    expect({
      standard: grantOf(o, standard.id),
      privileged: grantOf(o, privileged.id),
      inState: grantOf(o, inState.id),
      atOffice: grantOf(o, atOffice.id),
      atChat: grantOf(o, atChat.id),
      atFolder: grantOf(o, atFolder.id),
      others: grantOf(o, others.id),
    }).toEqual({
      standard: { access: "folder", privileged: false },
      privileged: { access: "folder", privileged: false },
      inState: { access: "office", privileged: false },
      // At or below the ceiling: it stays.
      atOffice: { access: "office", privileged: false },
      atChat: { access: "chat", privileged: false },
      // Not in its room's folder: Office.
      atFolder: { access: "office", privileged: false },
      others: { access: "standard", privileged: false },
    });
    // Moved or not, the token of an agent below Standard is the fixed grant
    // capped live by the member's pack (tasks read).
    for (const agent of [standard, atOffice, atFolder])
      expect({ agent: agent.name, ...(await taskReach(o, agent.id)) }).toEqual({
        agent: agent.name,
        read: 200,
        write: 403,
      });
    // A moved agent's token is rotated; the others keep theirs.
    expect({
      standard: tokenOf(standard.id) === tokens[standard.name],
      privileged: tokenOf(privileged.id) === tokens[privileged.name],
      inState: tokenOf(inState.id) === tokens[inState.name],
      atOffice: tokenOf(atOffice.id) === tokens[atOffice.name],
      atChat: tokenOf(atChat.id) === tokens[atChat.name],
      others: tokenOf(others.id) === tokens[others.name],
    }).toEqual({
      standard: false,
      privileged: false,
      inState: false,
      atOffice: true,
      atChat: true,
      others: true,
    });

    // A lower ceiling moves the agents at folder down again.
    const lowered: MemberPack = { ...pack, agentCeiling: "office" };
    await packCasey(o, lowered);
    await waitUntil(
      () => agentOf(o, standard.id).access === "office",
      "the second move landed",
    );
    expect(grantOf(o, privileged.id).access).toBe("office");
  });

  it("a save that would leave an agent on an engine that cannot run at the ceiling is refused, naming it, and writes nothing", async () => {
    const o = await office();
    const claude = await spawn(o, "Claude", "Casey");
    const codex = await spawn(o, "Codex-Unmovable", "Casey", {
      agentType: "codex",
      modelFamily: "gpt-5.6-sol",
    });
    const claudeToken = tokenOf(claude.id);
    const res = await setPack(o, COUNTED);
    expect(outcome(res)).toEqual({ status: 409, code: CANNOT_MOVE_DOWN });
    expect(JSON.stringify(errorOf(res))).toContain(codex.name);
    expect(JSON.stringify(errorOf(res))).not.toContain(claude.name);
    await Bun.sleep(50);
    expect({
      pack: getUserByName(o.caseyName)?.pack,
      claude: grantOf(o, claude.id).access,
      codex: grantOf(o, codex.id).access,
      claudeToken: tokenOf(claude.id) === claudeToken,
    }).toEqual({
      pack: undefined,
      claude: "standard",
      codex: "standard",
      claudeToken: true,
    });

    // The enabling condition: without the Codex agent the save passes.
    expect(
      (await asOwner(o, "DELETE", `/api/agents/${codex.id}`)).status,
    ).toBeLessThan(300);
    await packCasey(o, COUNTED);
    await waitUntil(
      () => agentOf(o, claude.id).access === "office",
      "the Claude agent moved",
    );
  });

  it("at boot, a pack in users.json moves the agents down before any session; one that cannot move does not start", async () => {
    const o = await office();
    const claude = await spawn(o, "Claude", "Casey");
    await talkTo(o, claude, "before the restart");
    const codex = await spawn(o, "Codex-Unmovable", "Casey", {
      agentType: "codex",
      modelFamily: "gpt-5.6-sol",
    });
    // A hand-edited file (or a crash between the save and the moves).
    const file = join(STATE_ROOT, "users.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    Object.values(raw).find((u) => u.name === o.caseyName)!.pack = COUNTED;
    writeFileSync(file, JSON.stringify(raw, null, 2));
    const mark = markSessions(o);
    o.srv = await o.srv.restart();
    server = o.srv;

    await waitUntil(
      () => agentOf(o, claude.id).access === "office",
      "the boot moved the Claude agent",
    );
    expect(grantOf(o, claude.id)).toEqual({
      access: "office",
      privileged: false,
    });
    await talkTo(o, agentOf(o, claude.id), "after the restart");
    const stops = stopsSince(o, claude.id, mark);
    expect(stops.length).toBeGreaterThan(0);
    expect(stops.every((s) => s === "office")).toBe(true);

    // The Codex agent keeps its stop and gets no session: the message waits.
    expect(grantOf(o, codex.id).access).toBe("standard");
    const sent = await asOwner(o, "POST", `/api/agents/${codex.id}/messages`, {
      text: "to the unmovable agent",
    });
    expect(sent.status).toBeLessThan(300);
    await Bun.sleep(200);
    expect(stopsSince(o, codex.id, mark)).toEqual([]);
    expect(sentTexts(o, codex.id)).not.toContainEqual(
      expect.stringContaining("to the unmovable agent"),
    );
  });
});

// Every agent below Standard holds the fixed grant (task 82da687b): agents,
// tasks and asks write, in every room its manager reaches. A target fits the
// member's agent only when the member's pack covers those areas and the
// target's manager reaches no room outside the member's.
// The room chats need read only (task 5b055cf3): the target's post is its own,
// but what it reads it can pass on.
const FULL_FIT: MemberPack = {
  areas: {
    agents: "write",
    tasks: "write",
    asks: "write",
    membersChat: "read",
  },
  agentCeiling: "office",
};

describe("the member's agent sends as the member's pack", () => {
  it("on /api: it reaches no agent whose grant reaches more than the member's pack", async () => {
    const o = await office();
    const mine = await spawn(o, "Mine", "Casey");
    await lower(o, mine, "office");
    // The owner's agent reaches every room; Casey reaches one.
    const everywhere = await spawn(o, "Everywhere");
    await lower(o, everywhere, "office");
    // Casey's own agent reaches Casey's rooms only.
    const peer = await spawn(o, "Peer", "Casey");
    await lower(o, peer, "office");
    const atChat = await spawn(o, "At chat");
    await lower(o, atChat, "chat");
    const send = (to: AgentInfo) =>
      asBearer(o, tokenOf(mine.id), "POST", `/api/agents/${to.id}/messages`, {
        text: `to ${to.name}`,
      });
    const abort = (to: AgentInfo) =>
      asBearer(o, tokenOf(mine.id), "POST", `/api/agents/${to.id}/abort`, {});

    // A pack without tasks and asks: no target at Office fits.
    await packCasey(o, { areas: { agents: "write" }, agentCeiling: "office" });
    expect(outcome(await send(peer))).toEqual({ status: 403, code: NOT_FIT });
    // The enabling condition: an agent at Chat fits every sender.
    expect((await send(atChat)).status).toBe(200);

    // A pack with the fixed grant's areas: Casey's agent fits, the owner's
    // (every room) does not.
    await packCasey(o, FULL_FIT);
    expect(outcome(await send(everywhere))).toEqual({
      status: 403,
      code: NOT_FIT,
    });
    expect((await send(peer)).status).toBe(200);
    // A write that does not go through the message queue: the request's own
    // check. The fitting agent passes it and has no turn to stop.
    expect(outcome(await abort(everywhere))).toEqual({
      status: 403,
      code: NOT_FIT,
    });
    expect(outcome(await abort(peer))).toEqual({
      status: 409,
      code: "nothing_to_abort",
    });
  });

  it("at the fire: a message scheduled before a pack is refused when the target is outside the pack's areas or rooms", async () => {
    const o = await office();
    const mine = await spawn(o, "Mine", "Casey");
    await lower(o, mine, "office");
    const everywhere = await spawn(o, "Everywhere");
    await lower(o, everywhere, "office");
    const peer = await spawn(o, "Peer", "Casey");
    await lower(o, peer, "office");
    const deliverAt = new Date(Date.now() + 3_600_000).toISOString();
    for (const to of [everywhere, peer]) {
      const res = await asBearer(
        o,
        tokenOf(mine.id),
        "POST",
        `/api/agents/${to.id}/messages`,
        { text: "later", deliverAt },
      );
      expect({ to: to.name, status: res.status }).toEqual({
        to: to.name,
        status: 200,
      });
    }

    // The fire enqueues the entry as the agent's message
    // (scheduled-messages.ts tick).
    const fire = (to: AgentInfo) =>
      o.srv.agentManager.enqueueMessage(to.id, {
        sender: {
          kind: "agent",
          agentId: mine.id,
          agentName: mine.name,
          roomName: "Room",
        },
        text: `fired to ${to.name}`,
        scheduledFor: Date.now() - 1_000,
      });
    // The pack has no tasks area. Mine sits at the ceiling, so no move
    // touches it.
    await packCasey(o, { areas: { agents: "write" }, agentCeiling: "office" });
    expect(grantOf(o, mine.id).access).toBe("office");
    expect(fire(peer)).toMatchObject({ ok: false, status: 403 });
    // Every area, but the owner's agent reaches rooms Casey does not.
    await packCasey(o, FULL_FIT);
    expect(fire(everywhere)).toMatchObject({ ok: false, status: 403 });
    // The enabling condition: a target inside the pack gets it.
    expect(fire(peer)).toMatchObject({ ok: true });
  });
});

describe("schedules of a member with a pack", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    name: "Nightly",
    schedule: { type: "interval", minutes: 60 },
    prompt: "do the thing",
    cwd: freshFolder(),
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    roomId: server!.agentManager.getRooms()[0].id,
    ...over,
  });

  async function fire(o: Office, job: Cronjob): Promise<string> {
    const seen = new Set(
      o.srv.cronjobManager.getRunsForCronjob(job.id).map((r) => r.id),
    );
    const res = await asOwner(o, "POST", `/api/cronjobs/${job.id}/runs`, {});
    expect(res.status).toBeLessThan(300);
    const fresh = () =>
      o.srv.cronjobManager
        .getRunsForCronjob(job.id)
        .find((r) => !seen.has(r.id));
    await waitUntil(
      () => fresh() !== undefined && fresh()!.status !== "running",
      "the run ended",
    );
    return fresh()!.status;
  }

  it("a schedule with no target agent is refused at create and edit, and fails at the fire while the pack holds", async () => {
    const o = await office();
    const created = await asCasey(o, "POST", "/api/cronjobs", body());
    expect(created.status).toBe(201);
    const job = created.body as Cronjob;
    expect(await fire(o, job)).toBe("completed");

    // The highest ceiling: a schedule with no target still runs at Standard.
    await packCasey(o, {
      areas: { schedules: "write", agents: "write" },
      agentCeiling: "web",
    });
    expect(
      outcome(await asCasey(o, "POST", "/api/cronjobs", body({ name: "New" }))),
    ).toEqual({ status: 403, code: ABOVE_AGENT_CEILING });
    expect(
      outcome(
        await asCasey(o, "PATCH", `/api/cronjobs/${job.id}`, {
          name: "Renamed",
        }),
      ),
    ).toEqual({ status: 403, code: ABOVE_AGENT_CEILING });
    const sessions = o.srv.fakeBackend.createSessionCount;
    expect(await fire(o, job)).toBe("failed");
    expect(o.srv.fakeBackend.createSessionCount).toBe(sessions);

    // The enabling condition: a schedule with a target agent is created.
    const target = await spawn(o, "Target");
    await lower(o, target, "office");
    const targeted = await asCasey(
      o,
      "POST",
      "/api/cronjobs",
      body({ name: "Targeted", target: { kind: "agent", agentId: target.id } }),
    );
    expect(targeted.status).toBe(201);

    // Read live: without the pack the schedule runs again.
    await packCasey(o, null);
    expect(await fire(o, job)).toBe("completed");
  });

  // Task ab6851f2: a command schedule messages an agent, but first runs a
  // shell as the member with nobody present, so a pack refuses it as it
  // refuses a schedule with no target agent.
  it("a command schedule is refused at create and edit, and runs nothing at the fire, while the pack holds", async () => {
    const o = await office();
    const target = await spawn(o, "Target");
    await lower(o, target, "office");
    const folder = freshFolder();
    const counter = join(folder, "ran");
    const commandBody = (over: Record<string, unknown> = {}) =>
      body({
        name: "Check",
        cwd: folder,
        target: { kind: "agent", agentId: target.id },
        command: "echo x >> ran",
        ...over,
      });
    const ranCount = () => {
      try {
        return readFileSync(counter, "utf8").split("\n").filter(Boolean).length;
      } catch {
        return 0;
      }
    };
    const created = await asCasey(o, "POST", "/api/cronjobs", commandBody());
    expect(created.status).toBe(201);
    const job = created.body as Cronjob;
    expect(job.command).toBe("echo x >> ran");
    expect(await fire(o, job)).toBe("completed");
    expect(ranCount()).toBe(1);
    const messenger = await asCasey(
      o,
      "POST",
      "/api/cronjobs",
      commandBody({ name: "Messenger", command: undefined }),
    );
    expect(messenger.status).toBe(201);

    await packCasey(o, {
      areas: { schedules: "write", agents: "write" },
      agentCeiling: "web",
    });
    expect(
      outcome(
        await asCasey(o, "POST", "/api/cronjobs", commandBody({ name: "New" })),
      ),
    ).toEqual({ status: 403, code: ABOVE_AGENT_CEILING });
    expect(
      outcome(
        await asCasey(o, "PATCH", `/api/cronjobs/${job.id}`, {
          name: "Renamed",
        }),
      ),
    ).toEqual({ status: 403, code: ABOVE_AGENT_CEILING });
    // A job that only messages may not take a command either.
    const messengerJob = messenger.body as Cronjob;
    expect(
      outcome(
        await asCasey(o, "PATCH", `/api/cronjobs/${messengerJob.id}`, {
          command: "true",
        }),
      ),
    ).toEqual({ status: 403, code: ABOVE_AGENT_CEILING });
    // The enabling condition: that job still takes an edit of its own.
    expect(
      (
        await asCasey(o, "PATCH", `/api/cronjobs/${messengerJob.id}`, {
          name: "Messenger 2",
        })
      ).status,
    ).toBe(200);
    expect(await fire(o, job)).toBe("failed");
    expect(ranCount()).toBe(1);

    // Read live: without the pack the command runs again.
    await packCasey(o, null);
    expect(await fire(o, job)).toBe("completed");
    expect(ranCount()).toBe(2);
  });
});

describe("apps of a member with a pack", () => {
  it("a pack without apps write stops the member's apps, and they start only once the pack gives it", async () => {
    const o = await office();
    const maker = await spawn(o, "AppMaker", "Casey");
    const reg = await asBearer(o, tokenOf(maker.id), "POST", "/api/apps", {
      name: "casey-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: freshFolder(),
    });
    expect(reg.status).toBe(201);
    const ownReg = await asOwner(o, "POST", "/api/apps", {
      name: "morgan-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: freshFolder(),
    });
    expect(ownReg.status).toBe(201);
    const calls = o.srv.appSupervisor.calls;
    const mark = calls.length;
    const since = () => calls.slice(mark);

    // The first pack on a full member.
    await packCasey(o, { areas: { agents: "read" }, agentCeiling: "chat" });
    await waitUntil(
      () => since().includes("stop:casey-app"),
      "the member's app stopped",
    );
    expect(since()).not.toContain("stop:morgan-app");

    const start = await asOwner(o, "POST", "/api/apps/casey-app/start", {});
    expect(start.status).toBeGreaterThanOrEqual(400);
    expect(since()).not.toContain("start:casey-app");

    // The enabling condition: with apps write the app starts.
    await packCasey(o, { areas: { apps: "write" }, agentCeiling: "chat" });
    expect(
      (await asOwner(o, "POST", "/api/apps/casey-app/start", {})).status,
    ).toBeLessThan(300);
    expect(since()).toContain("start:casey-app");
  });
});

describe("apps of a member with a pack, at boot", () => {
  it("a pack in users.json without apps write stops the member's apps at boot", async () => {
    const o = await office();
    const maker = await spawn(o, "AppMaker", "Casey");
    const reg = await asBearer(o, tokenOf(maker.id), "POST", "/api/apps", {
      name: "casey-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: freshFolder(),
    });
    expect(reg.status).toBe(201);
    const ownReg = await asOwner(o, "POST", "/api/apps", {
      name: "morgan-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: freshFolder(),
    });
    expect(ownReg.status).toBe(201);
    // A hand-edited file, or a crash between the save and the stops. The
    // app's unit is enabled, so the box's next boot starts it again.
    const file = join(STATE_ROOT, "users.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    Object.values(raw).find((u) => u.name === o.caseyName)!.pack = {
      areas: { agents: "read" },
      agentCeiling: "chat",
    };
    writeFileSync(file, JSON.stringify(raw, null, 2));
    const calls = o.srv.appSupervisor.calls;
    const mark = calls.length;
    o.srv = await o.srv.restart();
    server = o.srv;
    await waitUntil(
      () => calls.slice(mark).includes("stop:casey-app"),
      "the boot stopped the member's app",
    );
    expect(calls.slice(mark)).not.toContain("stop:morgan-app");
  });
});

describe("an owner creates a member with a pack", () => {
  it("in one request; refused for an owner and for a pack that does not parse, storing no user", async () => {
    const o = await office();
    const pack: MemberPack = {
      areas: { tasks: "read" },
      agentCeiling: "chat",
    };
    const created = await asOwner(o, "POST", "/api/users", {
      name: "Drew",
      role: "member",
      allowedRooms: [o.room],
      pack,
    });
    expect(created.status).toBe(201);
    expect(getUserByName("Drew")?.pack).toEqual(pack);

    for (const [name, role, p] of [
      ["Eden", "owner", pack],
      ["Finn", "member", { areas: { tasks: "admin" }, agentCeiling: "chat" }],
    ] as const) {
      const res = await asOwner(o, "POST", "/api/users", {
        name,
        role,
        ...(role === "member" ? { allowedRooms: [o.room] } : {}),
        pack: p,
      });
      expect({ name, status: res.status }).toEqual({ name, status: 400 });
      expect(getUserByName(name)).toBeUndefined();
    }
  });
});

// Task 50eae28d: what already runs at Standard stops when its owner becomes
// a member with a pack. A schedule with no target agent is turned off and
// its live runs end at the pack save and at a manager change to such a
// member; a follow-up or an edit into an earlier run is refused, also when
// the pack lands while the resume waits on its own checks; and an app that
// moves with its agent to a member whose pack has no apps write stops.
describe("what runs at Standard stops when its owner gets a pack", () => {
  const PACK: MemberPack = {
    areas: { schedules: "write", agents: "write" },
    agentCeiling: "office",
  };
  const HOLD = "HOLD-THIS-TURN";
  // Completes every turn except one whose prompt holds HOLD, which stays
  // live; an edit forks into a linked session.
  const backend = () =>
    new FakeBackend({
      storedSessionState: "durable",
      forkResult: {
        kind: "fork",
        sessionId: "forked-session-1",
        forkedFromSessionId: "unused",
      },
      session: {
        onSend: (text, _a, s) => {
          if (!text.includes(HOLD)) s.completeTurn({ text: "ok" });
        },
      },
    });
  const jobBody = (over: Record<string, unknown> = {}) => ({
    name: "Nightly",
    schedule: { type: "interval", minutes: 60 },
    prompt: "do the thing",
    cwd: freshFolder(),
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    roomId: server!.agentManager.getRooms()[0].id,
    ...over,
  });
  const jobOf = (o: Office, id: string): Cronjob => {
    const job = o.srv.cronjobManager.listCronjobs().find((j) => j.id === id);
    if (!job) throw new Error(`no job ${id}`);
    return job;
  };
  const runOf = (o: Office, jobId: string, runId: string) => {
    const run = o.srv.cronjobManager.findRun(jobId, runId);
    if (!run) throw new Error(`no run ${runId}`);
    return run;
  };
  async function create(o: Office, session: string, body: unknown) {
    const res = await asSession(o, session, "POST", "/api/cronjobs", body);
    expect(res.status).toBe(201);
    return res.body as Cronjob;
  }
  // The owner's Run now; it has no enabled check.
  async function runNow(o: Office, job: Cronjob): Promise<string> {
    const seen = new Set(
      o.srv.cronjobManager.getRunsForCronjob(job.id).map((r) => r.id),
    );
    const res = await asOwner(o, "POST", `/api/cronjobs/${job.id}/runs`, {});
    expect(res.status).toBeLessThan(300);
    const fresh = () =>
      o.srv.cronjobManager
        .getRunsForCronjob(job.id)
        .find((r) => !seen.has(r.id));
    await waitUntil(() => fresh() !== undefined, "the run was recorded");
    return fresh()!.id;
  }
  const followUp = (
    o: Office,
    session: string,
    job: Cronjob,
    runId: string,
    text: string,
  ) =>
    asSession(
      o,
      session,
      "POST",
      `/api/cronjobs/${job.id}/runs/${runId}/messages`,
      {
        text,
      },
    );
  const edit = (
    o: Office,
    session: string,
    job: Cronjob,
    runId: string,
    entryId: string,
    newText: string,
  ) =>
    asSession(
      o,
      session,
      "PATCH",
      `/api/cronjobs/${job.id}/runs/${runId}/messages/${entryId}`,
      { newText },
    );
  const errorCount = (o: Office, job: Cronjob, runId: string) =>
    o.srv.cronjobManager
      .getRunTranscript(job.id, runId)
      .entries.filter((e) => e.kind === "error").length;

  // A completed run of Casey's schedule with no target agent, and one
  // follow-up turn in it (its entry is the edit target).
  async function caseyRunWithFollowUp(o: Office) {
    const job = await create(o, o.casey, jobBody());
    const runId = await runNow(o, job);
    await waitUntil(
      () => runOf(o, job.id, runId).status === "completed",
      "the first turn completed",
    );
    const sent = await followUp(o, o.casey, job, runId, "first follow-up");
    expect(sent.status).toBe(200);
    const entryId = (sent.body as { messageId: string }).messageId;
    await waitUntil(
      () =>
        o.srv.fakeBackend.resumeSessionCount === 1 &&
        runOf(o, job.id, runId).status === "completed",
      "the follow-up turn completed",
    );
    // The enabling condition of every edit below: the entry is in the run.
    expect(
      o.srv.cronjobManager
        .getRunTranscript(job.id, runId)
        .entries.filter((e) => e.id === entryId && e.kind === "user_message")
        .length,
    ).toBe(1);
    return { job, runId, entryId };
  }

  it("a pack save turns off the member's schedules with no target agent, also one already off, and ends their live runs; the rest stays", async () => {
    const o = await office(backend());
    const target = await spawn(o, "Target");
    await lower(o, target, "office");
    const live = await create(o, o.casey, jobBody({ prompt: `${HOLD} live` }));
    const off = await create(o, o.casey, jobBody({ prompt: `${HOLD} off` }));
    expect(
      (await asCasey(o, "PATCH", `/api/cronjobs/${off.id}`, { enabled: false }))
        .status,
    ).toBe(200);
    const targeted = await create(
      o,
      o.casey,
      jobBody({ target: { kind: "agent", agentId: target.id } }),
    );
    const morgans = await create(o, o.owner, jobBody({ prompt: `${HOLD} m` }));
    const liveRun = await runNow(o, live);
    const offRun = await runNow(o, off);
    const morganRun = await runNow(o, morgans);
    const heldSessions = () =>
      o.srv.fakeBackend.sessions.filter((s) =>
        s.sent.some((m) => m.text.includes(HOLD)),
      );
    await waitUntil(
      () => heldSessions().length === 3,
      "three runs hold a live session",
    );
    // The enabling condition: all three runs are live, the other jobs on.
    expect([
      runOf(o, live.id, liveRun).status,
      runOf(o, off.id, offRun).status,
      runOf(o, morgans.id, morganRun).status,
    ]).toEqual(["running", "running", "running"]);
    expect(
      [live, off, targeted, morgans].map((j) => jobOf(o, j.id).enabled),
    ).toEqual([true, false, true, true]);
    const held = heldSessions();

    await packCasey(o, PACK);

    await waitUntil(
      () =>
        runOf(o, live.id, liveRun).status !== "running" &&
        runOf(o, off.id, offRun).status !== "running",
      "Casey's live runs ended",
    );
    expect({
      enabled: [live, off, targeted, morgans].map(
        (j) => jobOf(o, j.id).enabled,
      ),
      runs: [
        runOf(o, live.id, liveRun).status,
        runOf(o, off.id, offRun).status,
        runOf(o, morgans.id, morganRun).status,
      ],
      reasons: [
        runOf(o, live.id, liveRun).errorReason !== null,
        runOf(o, off.id, offRun).errorReason !== null,
      ],
    }).toEqual({
      enabled: [false, false, true, true],
      runs: ["failed", "failed", "running"],
      reasons: [true, true],
    });
    // Casey's two sessions closed; Morgan's stays live.
    const closedBy = (marker: string) =>
      held.find((s) =>
        s.sent.some((m) => m.text.includes(`${HOLD} ${marker}`)),
      )!.closed;
    expect([closedBy("live"), closedBy("off"), closedBy("m")]).toEqual([
      true,
      true,
      false,
    ]);
    held.forEach((s) => s.close());
  });

  it("a follow-up or an edit into an earlier run is refused while the pack holds: 403 to the member, 409 to an owner, and nothing resumes", async () => {
    const o = await office(backend());
    const { job, runId, entryId } = await caseyRunWithFollowUp(o);
    const fb = o.srv.fakeBackend;

    await packCasey(o, PACK);
    expect([
      outcome(await followUp(o, o.casey, job, runId, "more")),
      outcome(await followUp(o, o.owner, job, runId, "more")),
      outcome(await edit(o, o.casey, job, runId, entryId, "changed")),
      outcome(await edit(o, o.owner, job, runId, entryId, "changed")),
    ]).toEqual([
      { status: 403, code: ABOVE_AGENT_CEILING },
      { status: 409, code: ABOVE_MEMBER_CEILING },
      { status: 403, code: ABOVE_AGENT_CEILING },
      { status: 409, code: ABOVE_MEMBER_CEILING },
    ]);
    // Let any turn a refused call started reach the backend before counting.
    await Bun.sleep(50);
    expect({ resumes: fb.resumeSessionCount, forks: fb.forkCount }).toEqual({
      resumes: 1,
      forks: 0,
    });

    // Read live: without the pack the edit resumes the run (the schedule
    // itself stays off).
    await packCasey(o, null);
    expect(
      (await edit(o, o.casey, job, runId, entryId, "changed")).status,
    ).toBe(200);
    await waitUntil(() => fb.resumeSessionCount === 2, "the edit resumed");
    expect(fb.forkCount).toBe(1);
  });

  // The route checks before the resume's own awaits; the manager checks
  // again after the last one, so a pack saved meanwhile still refuses. The
  // turn waits on the usage cap's reading: a member's follow-up is capped.
  it("a pack saved while a follow-up waits on the usage cap: the run does not resume", async () => {
    const o = await office(backend());
    const claudeHome = join(o.srv.stateRoot, "office-claude-home");
    setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: claudeHome });
    try {
      const job = await create(o, o.casey, jobBody());
      const runId = await runNow(o, job);
      await waitUntil(
        () => runOf(o, job.id, runId).status === "completed",
        "the first turn completed",
      );
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => (release = r));
      let reads = 0;
      setMemberUsageCapForTests(
        createMemberUsageCap({
          reader: {
            async read() {
              reads++;
              await gate;
              // Behind pace: the cap lets the turn through.
              return {
                kind: "weekly",
                usedPercent: 1,
                resetsAtMs: Date.now() + WEEK_MS / 2,
                observedAtMs: Date.now(),
              };
            },
            invalidate() {},
            close() {},
          },
          officeDir: (provider) =>
            effectiveProviderDirectory(provider, buildOfficeEnv()),
          load: () => true,
        }),
      );
      const fb = o.srv.fakeBackend;
      const errorsBefore = errorCount(o, job, runId);
      const pending = followUp(o, o.casey, job, runId, "more");
      // The enabling condition: the turn passed the route and waits on the
      // cap before the pack is saved.
      await waitUntil(() => reads === 1, "the follow-up waits on the cap");
      await packCasey(o, PACK);
      release();
      const res = await pending;
      await waitUntil(
        () =>
          fb.resumeSessionCount > 0 || errorCount(o, job, runId) > errorsBefore,
        "the follow-up settled",
      );
      expect({
        status: res.status >= 400,
        resumes: fb.resumeSessionCount,
      }).toEqual({ status: true, resumes: 0 });
    } finally {
      setMemberUsageCapForTests(null);
      clearTestManagedOfficeEnv();
    }
  });

  it("a pack saved while an edit forks: the run does not resume", async () => {
    const o = await office(backend());
    const { job, runId, entryId } = await caseyRunWithFollowUp(o);
    const fb = o.srv.fakeBackend;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let forks = 0;
    const fork = fb.forkSessionBeforeMessage.bind(fb);
    fb.forkSessionBeforeMessage = async (...args) => {
      forks++;
      await gate;
      return fork(...args);
    };
    const errorsBefore = errorCount(o, job, runId);
    expect(
      (await edit(o, o.casey, job, runId, entryId, "changed")).status,
    ).toBe(200);
    // The enabling condition: the edit passed the route and its checks and
    // waits in the fork before the pack is saved.
    await waitUntil(() => forks === 1, "the edit waits in the fork");
    await packCasey(o, PACK);
    release();
    await waitUntil(
      () =>
        fb.resumeSessionCount > 1 || errorCount(o, job, runId) > errorsBefore,
      "the edit settled",
    );
    expect(fb.resumeSessionCount).toBe(1);
  });

  it("a manager change to a member with a pack stops the agent's moved apps before their secrets restart them, and turns off its moved schedules; to a member without one, neither", async () => {
    const o = await office(backend());
    const calls = o.srv.appSupervisor.calls;
    // An agent of Morgan's with an app and a schedule with no target agent,
    // both made through its token. Only a privileged agent manages
    // schedules.
    async function maker(name: string, app: string) {
      const agent = await spawn(o, name);
      await o.srv.agentManager.setPrivileged(agent.id, true);
      const token = tokenOf(agent.id);
      const reg = await asBearer(o, token, "POST", "/api/apps", {
        name: app,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: freshFolder(),
      });
      expect(reg.status).toBe(201);
      const cron = await asBearer(o, token, "POST", "/api/cronjobs", jobBody());
      expect(cron.status).toBe(201);
      const job = cron.body as Cronjob;
      expect(jobOf(o, job.id).createdByAgentId).toBe(agent.id);
      return { agent, job };
    }
    const own = await asOwner(o, "POST", "/api/apps", {
      name: "morgan-app",
      command: "bun run serve.ts",
      memoryMb: 256,
      cpus: 0.5,
      cwd: freshFolder(),
    });
    expect(own.status).toBe(201);
    const giveToCasey = async (agent: AgentInfo) =>
      expect(
        (
          await asOwner(o, "PUT", `/api/agents/${agent.id}/manager`, {
            userId: o.caseyId,
          })
        ).status,
      ).toBe(200);

    // To Casey without a pack: the app runs on and the schedule stays on.
    const plain = await maker("Plain", "plain-app");
    let mark = calls.length;
    await giveToCasey(plain.agent);
    expect(calls.slice(mark).filter((c) => c.startsWith("stop:"))).toEqual([]);
    expect(jobOf(o, plain.job.id)).toMatchObject({
      userId: o.caseyId,
      enabled: true,
    });

    // To Casey with a pack that has no apps write. The app reads a secret
    // of Morgan's, which the move takes out of its file: the secrets sync
    // restarts a running app whose file changed, so the stop must come
    // first.
    await packCasey(o, PACK);
    const packed = await maker("Packed", "packed-app");
    const VALUE = "fake-morgan-secret-value-0001";
    expect(
      (
        await asOwner(o, "POST", `/api/users/${o.ownerName}/secrets`, {
          name: "PACKED_KEY",
          value: VALUE,
          hosts: [],
          form: { kind: "authorization" },
          apps: ["packed-app"],
        })
      ).status,
    ).toBe(201);
    const envFile = appSecretsPath(appSecretsDir(STATE_ROOT), "packed-app");
    const env = () =>
      existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
    await waitUntil(() => env().includes(VALUE), "the app reads the secret");
    expect(
      o.srv.appSupervisor.states(["packed-app"]).get("packed-app")?.state,
    ).toBe("running");
    mark = calls.length;

    await giveToCasey(packed.agent);

    const since = calls.slice(mark);
    // The enabling condition: the move took the secret out of the file.
    expect(env().includes(VALUE)).toBe(false);
    expect({
      stopped: since.filter((c) => c.startsWith("stop:")),
      restarted: since.filter(
        (c) => c === "restart:packed-app" || c === "start:packed-app",
      ),
      job: {
        userId: jobOf(o, packed.job.id).userId,
        enabled: jobOf(o, packed.job.id).enabled,
      },
    }).toEqual({
      stopped: ["stop:packed-app"],
      restarted: [],
      job: { userId: o.caseyId, enabled: false },
    });
  });
});
