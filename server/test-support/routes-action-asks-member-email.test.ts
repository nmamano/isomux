// The member-email action step (task 3be8a01f part 5): an agent asks an
// office owner to set or remove a member's sign-in email; the owner runs it
// from the card. Agents cannot set an email themselves (the routes are
// human-only), and no agent read returns a member's stored address.
//
// What this freezes:
//   - create: an unknown member (422); a member's ask refused before any
//     answer about the member's email (403); not one address (400);
//     no_change (409) for the state the member already has; an address
//     another member holds is NOT checked at create (an agent could test any
//     address), the route refuses it at Apply;
//   - Apply runs PUT {email} or DELETE on the member's email with the
//     owner's session, by the member's live name; a member who never signed
//     in gets no mail, one who signed in before gets one confirm mail;
//   - the ask closes once the stored address is the step's, by the card or by
//     hand, unconfirmed included; the agent hears one line naming the member;
//   - the member profile read carries no address.
//
// Seam: the email sign-in fixture (Public URL, captured mail), the real ask
// routes. Zero LLM.

import { afterEach, describe, expect, it } from "bun:test";
import type { TestServer, SeededIdentity } from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getMemberEmail } from "../mail/member-emails.ts";
import { getUserByName } from "../users.ts";
import type { AgentInfo, AskEntry } from "../../shared/types.ts";
import {
  sent,
  resetEmailFixture,
  api,
  code,
  setEmail,
  mailsTo,
  office,
  pendingMember,
} from "./email-sign-in-fixture.ts";

afterEach(resetEmailFixture);

interface Res {
  status: number;
  body: unknown;
}

async function spawn(
  srv: TestServer,
  name: string,
  manager: string,
): Promise<AgentInfo> {
  const managerId = getUserByName(manager)!.id;
  const agent = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    manager,
    "claude",
    undefined,
    managerId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

async function asAgent(
  srv: TestServer,
  agentId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const res = await srv.http(path, {
    method,
    headers: {
      Authorization: `Bearer ${getAgentTokenRaw(agentId)!}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const codeOf = (r: Res) =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;
const outcome = (r: Res) => ({ status: r.status, code: codeOf(r) });

function ask(
  srv: TestServer,
  agentId: string,
  username: string,
  email: string | null,
): Promise<Res> {
  return asAgent(srv, agentId, "POST", `/api/agents/${agentId}/asks`, {
    text: "Please set this.",
    step: { kind: "member-email", username, email },
  });
}

async function opened(
  srv: TestServer,
  agentId: string,
  username: string,
  email: string | null,
): Promise<AskEntry> {
  const r = await ask(srv, agentId, username, email);
  expect(outcome(r)).toEqual({ status: 201, code: undefined });
  return r.body as AskEntry;
}

async function askStatus(srv: TestServer, agentId: string, askId: string) {
  const r = await asAgent(
    srv,
    agentId,
    "GET",
    `/api/agents/${agentId}/asks/${askId}`,
  );
  if (r.status !== 200) return String(r.status);
  return (r.body as { closed?: { outcome: string } }).closed?.outcome ?? "open";
}

async function closedAsDone(srv: TestServer, agentId: string, askId: string) {
  const deadline = Date.now() + 3000;
  while ((await askStatus(srv, agentId, askId)) !== "done") {
    if (Date.now() > deadline) throw new Error("the ask did not close");
    await Bun.sleep(10);
  }
}

const apply = (srv: TestServer, who: SeededIdentity, askId: string) =>
  api(srv, `/api/asks/${askId}/action`, {
    method: "POST",
    session: who.rawSessionId,
  });

const stepLines = (srv: TestServer, agentId: string) =>
  srv.agentManager
    .getAgentLogs(agentId)
    .filter((e) => e.kind === "system")
    .map((e) => JSON.stringify(e).match(/systemEntries\.stepAsk\.\w+/)?.[0])
    .filter((key): key is string => key !== undefined);

const emailOf = (name: string) =>
  getMemberEmail(getUserByName(name)!.id)?.email ?? null;

// The agents sit in room 0; a member's agent there needs that room.
async function giveRoom0(srv: TestServer, owner: SeededIdentity, name: string) {
  const r = await api(srv, `/api/users/${name}/access`, {
    method: "PUT",
    session: owner.rawSessionId,
    body: { allowedRooms: [srv.agentManager.getRooms()[0].id] },
  });
  expect(r.status).toBe(200);
}

const setRole = (
  srv: TestServer,
  owner: SeededIdentity,
  name: string,
  role: "owner" | "member",
) =>
  api(srv, `/api/users/${name}`, {
    method: "PATCH",
    session: owner.rawSessionId,
    body: { role },
  });

describe("a member-email ask at create", () => {
  it("opens for an owner with the address normalized, stored by member id", async () => {
    const { srv } = await office();
    await srv.seedMember("Casey");
    const agent = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, agent.id, "Casey", "  Casey@Example.COM ");
    expect(entry.step).toEqual({
      kind: "member-email",
      userId: getUserByName("Casey")!.id,
      email: "casey@example.com",
    });
    expect(await askStatus(srv, agent.id, entry.id)).toBe("open");
  });

  it("refuses an unknown member (422), a member's ask (403) before any answer about the email, and not one address (400)", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Casey");
    await setEmail(srv, owner, "Casey", "casey@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    expect(
      outcome(await ask(srv, helper.id, "Nobody", "x@example.com")),
    ).toEqual({ status: 422, code: "unknown_member" });
    expect(
      outcome(
        await ask(srv, helper.id, "Casey", "a@example.com, b@example.com"),
      ),
    ).toMatchObject({ status: 400 });

    // Casey's own agent asks Casey (a member): refused as not allowed, also
    // for the address Casey already has (no no_change answer).
    await giveRoom0(srv, owner, "Casey");
    const own = await spawn(srv, "CaseyBot", "Casey");
    for (const email of ["casey@example.com", "new@example.com", null])
      expect(outcome(await ask(srv, own.id, "Casey", email))).toEqual({
        status: 403,
        code: "member_not_allowed",
      });
  });

  it("no_change for the address the member has and for a remove with none; an address another member holds opens", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Casey");
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    expect(
      outcome(await ask(srv, helper.id, "Neo", "NEO@example.com")),
    ).toEqual({ status: 409, code: "no_change" });
    expect(outcome(await ask(srv, helper.id, "Casey", null))).toEqual({
      status: 409,
      code: "no_change",
    });
    // Neo holds it; the create does not say so.
    await opened(srv, helper.id, "Casey", "neo@example.com");
  });
});

describe("a member-email ask run from the card", () => {
  it("sets a never-signed-in member's email with no mail; the ask closes and the agent hears one line", async () => {
    const { srv, owner } = await office();
    const made = await api(srv, "/api/users", {
      method: "POST",
      session: owner.rawSessionId,
      body: { name: "Neo", role: "member" },
    });
    expect(made.status).toBeLessThan(300);
    const helper = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, helper.id, "Neo", "neo@example.com");
    sent.length = 0;
    const r = await apply(srv, owner, entry.id);
    expect(r.status).toBeLessThan(300);
    expect(emailOf("Neo")).toBe("neo@example.com");
    expect(sent).toEqual([]);
    await closedAsDone(srv, helper.id, entry.id);
    expect(stepLines(srv, helper.id)).toEqual([
      "systemEntries.stepAsk.memberEmailSet",
    ]);
  });

  it("a member who signed in before gets one confirm mail; the ask closes while the address is unconfirmed", async () => {
    const { srv, owner } = await office();
    await srv.seedMember("Casey");
    const helper = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, helper.id, "Casey", "casey@example.com");
    sent.length = 0;
    expect((await apply(srv, owner, entry.id)).status).toBeLessThan(300);
    expect(mailsTo("casey@example.com", "confirm").length).toBe(1);
    expect(sent.length).toBe(1);
    expect(
      getMemberEmail(getUserByName("Casey")!.id)?.confirmedAt ?? null,
    ).toBeNull();
    await closedAsDone(srv, helper.id, entry.id);
  });

  it("a remove runs DELETE; the agent hears the removed line", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, helper.id, "Neo", null);
    expect((await apply(srv, owner, entry.id)).status).toBeLessThan(300);
    expect(emailOf("Neo")).toBeNull();
    await closedAsDone(srv, helper.id, entry.id);
    expect(stepLines(srv, helper.id)).toEqual([
      "systemEntries.stepAsk.memberEmailRemoved",
    ]);
  });

  it("runs by the member's live name after a rename", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, helper.id, "Neo", "neo2@example.com");
    const renamed = await api(srv, "/api/users/Neo", {
      method: "PATCH",
      session: owner.rawSessionId,
      body: { name: "Nea" },
    });
    expect(renamed.status).toBeLessThan(300);
    expect(getUserByName("Nea")).toBeTruthy();
    expect((await apply(srv, owner, entry.id)).status).toBeLessThan(300);
    expect(emailOf("Nea")).toBe("neo2@example.com");
  });

  it("an address another member took is refused at Apply (email_taken); nothing changes and the ask stays open", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    await pendingMember(srv, owner, "Ivy", "ivy@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, helper.id, "Ivy", "neo@example.com");
    const r = await apply(srv, owner, entry.id);
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain("email_taken");
    expect(emailOf("Ivy")).toBe("ivy@example.com");
    expect(await askStatus(srv, helper.id, entry.id)).toBe("open");
  });

  it("an owner demoted to member since the create cannot run it (403), and nothing changes", async () => {
    // Only a member's own asks reach their card, and the create refuses a
    // member: Casey is an owner at the create and a member at Apply.
    const { srv, owner } = await office();
    const casey = await srv.seedMember("Casey");
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    expect((await setRole(srv, owner, "Casey", "owner")).status).toBe(200);
    const own = await spawn(srv, "CaseyBot", "Casey");
    const entry = await opened(srv, own.id, "Neo", "neo2@example.com");
    expect((await setRole(srv, owner, "Casey", "member")).status).toBe(200);
    await giveRoom0(srv, owner, "Casey");
    // Casey still sees the ask (not 404); the email route refuses her
    // session at Apply.
    const r = await apply(srv, casey, entry.id);
    expect({ status: r.status, code: code(r) }).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(emailOf("Neo")).toBe("neo@example.com");
    expect(await askStatus(srv, own.id, entry.id)).toBe("open");
  });

  it("an email set by hand on the member's page closes it", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    const entry = await opened(srv, helper.id, "Neo", "neo2@example.com");
    expect((await setEmail(srv, owner, "Neo", "neo2@example.com")).status).toBe(
      200,
    );
    await closedAsDone(srv, helper.id, entry.id);
  });
});

describe("member-email: what agents read", () => {
  it("the member profile read carries no address, and the email route refuses an agent", async () => {
    const { srv, owner } = await office();
    await pendingMember(srv, owner, "Neo", "zq7member@example.com");
    const helper = await spawn(srv, "Helper", "Morgan");
    const res = await srv.http("/api/users/Neo", {
      headers: { Authorization: `Bearer ${getAgentTokenRaw(helper.id)!}` },
    });
    // The profile read works (the case is live) and has no address.
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("zq7member");
    // The routes that set it refuse an agent.
    expect(
      (
        await asAgent(srv, helper.id, "PUT", "/api/users/Neo/email", {
          email: "x@example.com",
        })
      ).status,
    ).toBe(403);
  });
});
