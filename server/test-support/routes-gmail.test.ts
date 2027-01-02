// Gmail through the real route table and server (task 1afcdfba): who may call
// its routes, a sign-in from the page to Google and back, an email from the
// mailbox to the log and its two readers, an agent's answer from its call to
// the email that leaves, and the three ends of a connection.
// The rules of a check are in server/gmail/checks.test.ts, those of a
// connection in server/gmail/connection.test.ts.
//
// Seam: startTestServer() with the stand-in for Google under the office's own
// Google client. A pause and its end start a check, so no test waits for the
// five minutes.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  GmailRoute,
  GmailSetup,
  GmailSignInRes,
  GmailStatus,
  GmailWriteMode,
} from "../../shared/gmail.ts";
import type {
  MessageLogItem,
  MessageLogPage,
  MessageSourcesResult,
} from "../../shared/message-log.ts";
import { grantAt } from "../../shared/agent-access.ts";
import { mintApiToken } from "../api-tokens.ts";
import * as googleApi from "../gmail/google.ts";
import { gmailMemberDir } from "../gmail/store.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import * as managers from "../office-managers.ts";
import { signOutEnds } from "../office-sign-out.ts";
import { getUserByName } from "../users.ts";
import { FakeBackend } from "./fake-backend.ts";
import {
  DRAFT_SCOPE,
  FakeGoogle,
  READ_SCOPE,
  SEND_SCOPE,
} from "./gmail-fake-api.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
const spies: { mockRestore(): void }[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  await server?.stop();
  server = null;
  for (const spy of spies.splice(0)) spy.mockRestore();
});

// The office's own supervisor, as its other parts reach it.
const supervisor = () => managers.gmailSupervisor;

interface Who {
  session?: string;
  bearer?: string;
}
async function call(
  srv: TestServer,
  method: string,
  path: string,
  who: Who,
  body?: unknown,
) {
  const res = await srv.http(path, {
    method,
    redirect: "manual",
    headers: {
      ...(who.bearer ? { Authorization: `Bearer ${who.bearer}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(who.session ? { rawSessionId: who.session } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    location: res.headers.get("location"),
    body: (await res.json().catch(() => null)) as unknown,
  };
}

// The code of a refusal.
function errorOf(body: unknown): unknown {
  const { error, code } = body as { error?: unknown; code?: unknown };
  return code ?? (error as { code?: unknown } | undefined)?.code ?? error;
}

async function until(what: string, done: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 1500;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(10);
  }
}

// Each turn writes a word and does not end.
const parkingBackend = () =>
  new FakeBackend({
    session: {
      onSend: (_t, _a, s) => s.push({ kind: "assistant_text", text: "..." }),
    },
  });

// Morgan owns the office; Mia and Ned are members who see its first room. Mia
// has a privileged agent and two standard ones.
async function office(opts: { busy?: boolean } = {}) {
  const google = new FakeGoogle(() => Date.now());
  const real = googleApi.createGoogleApi;
  spies.push(
    spyOn(googleApi, "createGoogleApi").mockImplementation((deps) =>
      real({ ...deps, fetch: google.fetch }),
    ),
  );
  const srv = (server = await startTestServer(
    opts.busy ? { fakeBackend: parkingBackend() } : {},
  ));
  const people = {
    morgan: await srv.seedOwner("Morgan"),
    mia: await srv.seedMember("Mia"),
    ned: await srv.seedMember("Ned"),
  };
  const morgan = { session: people.morgan.rawSessionId };
  const mia = { session: people.mia.rawSessionId };
  const ned = { session: people.ned.rawSessionId };
  const room = srv.agentManager.getRooms()[0].id;
  for (const { username } of [people.mia, people.ned])
    expect(
      (
        await call(srv, "PUT", `/api/users/${username}/access`, morgan, {
          allowedRooms: [room],
        })
      ).status,
    ).toBe(200);
  const miaId = getUserByName(people.mia.username)!.id;
  const spawn = async (name: string, roomId = room, manager = people.mia) => {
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
      manager.username,
      "claude",
      undefined,
      getUserByName(manager.username)!.id,
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  const mail = await spawn("Mail");
  const helper = await spawn("Helper");
  const key = google.client();

  const start = async () => {
    const res = await call(srv, "POST", "/api/gmail/sign-in", mia, {
      clientId: key.id,
      clientSecret: key.secret,
      keyType: "web",
    });
    expect(res.status).toBe(200);
    const { url, redirectUri } = res.body as GmailSignInRes;
    key.redirects.push(redirectUri);
    return `/api/gmail/callback?${google.consent(url)}`;
  };
  // Another sign-in with the stored key, for this route's answers.
  const allowReplies = async (
    routeId: string,
    mode: GmailWriteMode = "ask",
  ) => {
    const res = await call(srv, "POST", "/api/gmail/sign-in", mia, {
      replies: { mode, routeId },
    });
    expect(res.status).toBe(200);
    const { url } = res.body as GmailSignInRes;
    const back = await call(
      srv,
      "GET",
      `/api/gmail/callback?${google.consent(url)}`,
      mia,
    );
    expect(back.location).toContain("gmailSignIn=ok");
  };
  // Connected, with a route of Primary to Mail.
  const connect = async () => {
    const back = await call(srv, "GET", await start(), mia);
    expect(back.location).toContain("gmailSignIn=ok");
    const made = await call(srv, "POST", "/api/gmail/routes", mia, {
      name: "Primary",
      agentId: mail.id,
      match: { kind: "tab", tab: "primary" },
    });
    expect(made.status).toBeLessThan(300);
    return made.body as GmailRoute;
  };
  const checkNow = () => {
    supervisor().pause(miaId);
    supervisor().resume(miaId);
  };
  const log = async () =>
    ((await call(srv, "GET", "/api/messages/log", mia)).body as MessageLogPage)
      .items;
  // An email, once its row says `result`.
  const email = async (result: MessageLogItem["result"]) => {
    const sent = google.mail({
      fromName: "Ana",
      subject: "Your bill",
      text: "Pay by Friday",
      at: Date.now() + 1_000,
    });
    checkNow();
    await until(`the email is ${result}`, async () =>
      (await log()).some((r) => r.messageId === sent.id && r.result === result),
    );
    return sent;
  };
  return {
    srv,
    google,
    key,
    morgan,
    mia,
    ned,
    miaId,
    miaName: people.mia.username,
    mail,
    helper,
    spawn,
    people,
    start,
    connect,
    allowReplies,
    email,
    log,
    privileged: { bearer: mintAgentToken(helper.id, miaId, true) },
    standard: { bearer: mintAgentToken(mail.id, miaId, false) },
  };
}

describe("gmail routes: who may call them", () => {
  const CALLS = [
    ["GET", "/api/gmail", undefined],
    ["GET", "/api/gmail/labels", undefined],
    ["GET", "/api/gmail/routes", undefined],
    ["POST", "/api/gmail/routes", { name: "x" }],
    ["PATCH", "/api/gmail/routes/g_none", { name: "x" }],
    ["DELETE", "/api/gmail/routes/g_none", undefined],
    ["DELETE", "/api/gmail", undefined],
  ] as const;
  const SIGN_IN = [
    ["GET", "/api/gmail/setup", undefined],
    ["POST", "/api/gmail/sign-in", {}],
    ["POST", "/api/gmail/sign-in/finish", { address: "http://127.0.0.1/?a=b" }],
    ["GET", "/api/gmail/callback?state=x&code=y", undefined],
  ] as const;

  it("a standard agent and an API token get 403 on every one, and the mailbox stays", async () => {
    const o = await office();
    await o.connect();
    const api = {
      bearer: (
        await mintApiToken({
          userId: o.miaId,
          name: "Mia API",
          expiresInDays: null,
        })
      ).token,
    };
    for (const who of [o.standard, api])
      for (const [method, path, body] of [...SIGN_IN, ...CALLS])
        expect([
          method,
          path,
          (await call(o.srv, method, path, who, body)).status,
        ]).toEqual([method, path, 403]);
    expect((await call(o.srv, "GET", "/api/gmail", o.mia)).body).toMatchObject({
      keyType: "web",
    });
  });

  it("the member's privileged agent reads and changes the routes; the sign-in stays the member's", async () => {
    const o = await office();
    const route = await o.connect();
    const as = (method: string, path: string, body?: unknown) =>
      call(o.srv, method, path, o.privileged, body);
    for (const [method, path, body] of SIGN_IN)
      expect([path, (await as(method, path, body)).status]).toEqual([
        path,
        403,
      ]);
    expect((await as("GET", "/api/gmail")).status).toBe(200);
    expect((await as("GET", "/api/gmail/routes")).body).toMatchObject([
      { id: route.id },
    ]);
    expect(
      (await as("PATCH", `/api/gmail/routes/${route.id}`, { name: "Inbox" }))
        .body,
    ).toMatchObject({ name: "Inbox", agentId: o.mail.id });
    expect((await as("DELETE", `/api/gmail/routes/${route.id}`)).status).toBe(
      204,
    );
    expect((await as("GET", "/api/gmail/routes")).body).toEqual([]);
  });

  it("nobody sees or changes another member's mailbox, an office owner neither", async () => {
    const o = await office();
    const route = await o.connect();
    for (const who of [o.morgan, o.ned]) {
      expect((await call(o.srv, "GET", "/api/gmail", who)).body).toBeNull();
      expect((await call(o.srv, "GET", "/api/gmail/routes", who)).body).toEqual(
        [],
      );
      const path = `/api/gmail/routes/${route.id}`;
      expect((await call(o.srv, "DELETE", path, who)).status).toBe(404);
      expect(
        (await call(o.srv, "DELETE", "/api/gmail", who)).status,
      ).toBeLessThan(500);
    }
    expect(
      (await call(o.srv, "GET", "/api/gmail/routes", o.mia)).body,
    ).toMatchObject([{ id: route.id }]);
  });
});

it("gmail setup: the key's return address, and who can open each room of the member, in no other room", async () => {
  const o = await office();
  const { agentManager } = o.srv;
  const [first] = agentManager.getRooms();
  const other = agentManager.createRoom("Other");
  const nedName = getUserByName("Ned")!.name;
  const grant = (name: string, allowedRooms: string[]) =>
    call(o.srv, "PUT", `/api/users/${name}/access`, o.morgan, { allowedRooms });
  expect((await grant(nedName, [first.id, other])).status).toBe(200);
  const id = (name: string) => getUserByName(name)!.id;
  const setup = async (who: Who) => {
    const res = await call(o.srv, "GET", "/api/gmail/setup", who);
    expect(res.status).toBe(200);
    const { redirectUri, rooms } = res.body as GmailSetup;
    return {
      redirectUri,
      first: rooms[first.id]?.toSorted(),
      other: rooms[other]?.toSorted(),
      // The lobby is everybody's.
      more: Object.keys(rooms).filter(
        (r) =>
          r !== first.id &&
          r !== other &&
          agentManager.getRooms().find((x) => x.id === r)?.type !== "lobby",
      ),
    };
  };
  const all = [id("Morgan"), id("Mia"), id("Ned")].sort();
  const mia = await setup(o.mia);
  expect(mia).toMatchObject({ first: all, other: undefined, more: [] });
  expect((await setup(o.ned)).other).toEqual([id("Morgan"), id("Ned")].sort());
  // An owner has every room with no grant.
  expect(await setup(o.morgan)).toMatchObject({
    first: all,
    other: [id("Morgan"), id("Ned")].sort(),
  });
  await o.start();
  expect(o.key.redirects.at(-1)).toBe(mia.redirectUri!);

  expect((await grant(nedName, [])).status).toBe(200);
  expect((await setup(o.mia)).first).toEqual([id("Morgan"), id("Mia")].sort());
});

// The office looks at the routes itself: a read of them does too, so this asks
// for the stored ones.
it("gmail routes: one is dead as soon as the member cannot reach its agent", async () => {
  const o = await office();
  await o.connect();
  const stored = () => managers.gmailRoutes.rows(o.miaId)[0];
  const dead = () => stored().dead;
  const rooms = (allowedRooms: string[]) =>
    call(o.srv, "PUT", `/api/users/${o.miaName}/access`, o.morgan, {
      allowedRooms,
    });
  const { agentManager } = o.srv;
  const [first] = agentManager.getRooms();
  const other = agentManager.createRoom("Other");

  expect((await rooms([])).status).toBe(200);
  expect(dead()).toBe("agent_out_of_rooms");
  expect((await rooms([first.id])).status).toBe(200);
  const fixed = await call(
    o.srv,
    "PATCH",
    `/api/gmail/routes/${stored().id}`,
    o.mia,
    { agentId: o.mail.id },
  );
  expect(fixed.status).toBe(200);
  expect(dead()).toBeUndefined();
  agentManager.moveAgent(o.mail.id, other);
  await until("the route is dead", () => dead() === "agent_out_of_rooms");
});

describe("gmail: a sign-in through the office", () => {
  it("connects the member who began it, in their own browser, once", async () => {
    const o = await office();
    const path = await o.start();
    const flag = async (who: Who) =>
      new URL(
        (await call(o.srv, "GET", path, who)).location ?? "http://none",
        "http://office",
      ).searchParams.get("gmailSignIn");
    expect(await flag(o.ned)).toBe("expired");
    expect((await call(o.srv, "GET", "/api/gmail", o.ned)).body).toBeNull();
    expect(await flag(o.mia)).toBe("ok");
    expect(await flag(o.mia)).toBe("expired");
    // One line in the audit log: the refused calls connected nothing.
    const audit = await call(
      o.srv,
      "GET",
      "/api/audit-log?operation=gmail.callback",
      o.morgan,
    );
    expect((audit.body as { items: unknown[] }).items.length).toBe(1);
  });

  it("never gives the key or the sign-in back", async () => {
    const o = await office();
    await o.connect();
    for (const path of [
      "/api/gmail",
      "/api/gmail/routes",
      "/api/gmail/labels",
      "/api/messages/sources",
    ]) {
      const res = await call(o.srv, "GET", path, o.mia);
      expect([path, res.status]).toEqual([path, 200]);
      expect([
        path,
        /GOCSPX|ya29|1\/\/0/.test(JSON.stringify(res.body)),
      ]).toEqual([path, false]);
    }
  });

  it("with a Desktop key ends on the address that the member pastes", async () => {
    const o = await office();
    const started = await call(o.srv, "POST", "/api/gmail/sign-in", o.mia, {
      clientId: o.key.id,
      clientSecret: o.key.secret,
      keyType: "desktop",
    });
    const { url, redirectUri } = started.body as GmailSignInRes;
    expect(new URL(redirectUri).hostname).toBe("127.0.0.1");
    const finish = (address: string) =>
      call(o.srv, "POST", "/api/gmail/sign-in/finish", o.mia, { address });
    for (const bad of ["", "not an address", redirectUri])
      expect([bad, (await finish(bad)).status]).toEqual([bad, 400]);
    const done = await finish(`${redirectUri}?${o.google.consent(url)}`);
    expect(done.status).toBe(200);
    expect(done.body as GmailStatus).toMatchObject({ keyType: "desktop" });
  });
});

describe("gmail: an email through the office", () => {
  it("reaches the agent as outside data; the member's log names the sender and the subject, an agent's does not", async () => {
    const o = await office();
    const route = await o.connect();
    const sent = await o.email("delivered");
    const [row] = await o.log();
    expect(row).toMatchObject({
      source: "gmail",
      app: "gmail",
      chat: "Primary",
      routeId: route.id,
      agentId: o.mail.id,
      subject: "Your bill",
    });
    expect(row.sender).toContain("ana@shop.example");
    expect(row.url).toContain(sent.id);

    const prompts = o.srv.fakeBackend.sessions
      .flatMap((s) => s.sent)
      .map((m) => m.text);
    const prompt = prompts.find((p) => p.includes("Pay by Friday"));
    expect(prompt).toContain("[Gmail ");
    expect(prompt).toContain("<messaging-data>");

    const agents: (() => Who)[] = [
      () => o.standard,
      () => o.privileged,
      // Below Standard it reads the rows of its own routes alone. Its new
      // token ends the one of o.standard.
      () => ({ bearer: mintAgentToken(o.mail.id, o.miaId, grantAt("office")) }),
    ];
    for (const who of agents) {
      const res = await call(o.srv, "GET", "/api/messaging/log", who());
      const items = (res.body as MessageLogPage).items;
      expect(items.map((i) => i.messageId)).toEqual([sent.id]);
      expect(JSON.stringify(items)).not.toMatch(/shop\.example|bill/i);
    }
  });

  it("is in the sources of the member's page, with its time and no count of chats", async () => {
    const o = await office();
    await o.connect();
    const sent = await o.email("delivered");
    const res = await call(o.srv, "GET", "/api/messages/sources", o.mia);
    const source = (res.body as MessageSourcesResult).sources.find(
      (s) => s.id === "gmail",
    );
    expect(source).toMatchObject({ lastAt: sent.at });
    expect(source?.others).toBeUndefined();
  });

  it("takes no reply: the agent's reply on its route is refused, and nothing goes to Google", async () => {
    const o = await office();
    const route = await o.connect();
    await o.email("delivered");
    const calls = o.google.calls.length;
    const messages = `/api/messaging/routes/${route.id}/messages`;
    for (const [method, path] of [
      ["POST", messages],
      ["PATCH", `${messages}/19b1`],
    ]) {
      const res = await call(o.srv, method, path, o.standard, { text: "Paid" });
      expect([method, res.status, errorOf(res.body)]).toEqual([
        method,
        409,
        "messaging_read_only",
      ]);
    }
    expect(o.google.calls.length).toBe(calls);
  });
});

describe("gmail: the choice that the agent may answer", () => {
  it("needs Google's permission; a sign-in for a route sets it, and the page sees both", async () => {
    const o = await office();
    const route = await o.connect();
    const path = `/api/gmail/routes/${route.id}`;
    const patch = async (replyMode: unknown) => {
      const res = await call(o.srv, "PATCH", path, o.mia, { replyMode });
      return res.status === 200 ? 200 : [res.status, errorOf(res.body)];
    };
    expect(await patch("bot")).toEqual([400, "invalid_request"]);
    expect(await patch("ask")).toEqual([409, "gmail_no_permission"]);
    expect(await patch("draft")).toEqual([409, "gmail_no_permission"]);
    expect(await patch("read")).toBe(200);
    for (const replies of [
      "ask",
      {},
      { mode: "read" },
      { mode: "ask", routeId: 5 },
    ]) {
      const bad = await call(o.srv, "POST", "/api/gmail/sign-in", o.mia, {
        replies,
      });
      expect([replies, bad.status, errorOf(bad.body)]).toEqual([
        replies,
        400,
        "invalid_request",
      ]);
    }
    // For no route yet, as the first sign-in with a choice.
    for (const [mode, scope] of [
      ["ask", SEND_SCOPE],
      ["draft", DRAFT_SCOPE],
    ] as const) {
      const begun = await call(o.srv, "POST", "/api/gmail/sign-in", o.mia, {
        replies: { mode },
      });
      const { url } = begun.body as GmailSignInRes;
      expect(new URL(url).searchParams.get("scope")!.split(" ")).toEqual([
        READ_SCOPE,
        scope,
      ]);
    }
    const seen = async () => {
      const status = await call(o.srv, "GET", "/api/gmail", o.mia);
      const routes = await call(o.srv, "GET", "/api/gmail/routes", o.mia);
      const { canSend, canDraft } = status.body as GmailStatus;
      return [
        canSend,
        canDraft,
        (routes.body as GmailRoute[])[0].replyMode ?? "read",
      ];
    };
    expect(await seen()).toEqual([false, false, "read"]);
    await o.allowReplies(route.id, "draft");
    expect(await seen()).toEqual([false, true, "draft"]);
    await o.allowReplies(route.id);
    expect(await seen()).toEqual([true, false, "ask"]);
    const made = await call(o.srv, "POST", "/api/gmail/routes", o.mia, {
      name: "Shop",
      agentId: o.mail.id,
      match: { kind: "sender", value: "shop.example" },
      replyMode: "ask",
    });
    expect((made.body as GmailRoute).replyMode).toBe("ask");
    expect(await patch("read")).toBe(200);
    expect(await seen()).toEqual([true, false, "read"]);
  });
});

// Task 1afcdfba, part 4. What a press can meet is in
// server/gmail/replies-send.test.ts.
describe("gmail: an agent's answer through the office", () => {
  it("is drafted over /mcp, waits for the member's Send and for their answer to Google, and has its place in the log", async () => {
    const o = await office();
    const route = await o.connect();
    await o.allowReplies(route.id);
    const mail = await o.email("delivered");
    await o.srv.agentManager.setAccess(o.mail.id, grantAt("office"));
    const bearer = mintAgentToken(o.mail.id, o.miaId, grantAt("office"));
    const client = new Client({ name: "gmail-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      }),
    );
    clients.push(client);

    // Another agent gets the same email: the answer is not in its row.
    const passed = await call(
      o.srv,
      "POST",
      `/api/messaging/routes/${route.id}/pass-on`,
      { bearer },
      { messageId: mail.id, agentId: o.helper.id },
    );
    expect(passed.status).toBe(200);

    const listed = await call(o.srv, "GET", "/api/messaging/routes", {
      bearer,
    });
    expect(JSON.stringify(listed.body)).toContain(route.id);
    const drafted = await client.callTool({
      name: "messaging_reply",
      arguments: { routeId: route.id, replyTo: mail.id, text: "I paid it." },
    });
    expect([drafted.isError === true, JSON.stringify(drafted)]).toEqual([
      false,
      expect.stringContaining("askId"),
    ]);
    const answers = async () =>
      Object.fromEntries(
        (await o.log())
          .filter((r) => r.messageId === mail.id)
          .map((r) => [r.agentId, r.answer ?? null]),
      );
    expect(await answers()).toEqual({
      [o.mail.id]: "draft",
      [o.helper.id]: null,
    });

    const asks = (await call(o.srv, "GET", "/api/asks", o.mia)).body;
    const [{ id }] = (
      (Array.isArray(asks) ? asks : (asks as { asks: unknown }).asks) as {
        id: string;
        messaging?: unknown;
      }[]
    ).filter((a) => a.messaging);
    const reply = (who: Who, text: string) =>
      call(o.srv, "POST", `/api/asks/${id}/reply`, who, { text });
    // Neither the agent nor another member, the office's owner neither.
    for (const who of [{ bearer }, o.ned, o.morgan])
      expect((await reply(who, "Send")).status).toBeGreaterThanOrEqual(403);
    expect(o.google.count("reply")).toBe(0);

    const asked = await reply(o.mia, "Send");
    expect([asked.status, asked.body]).toEqual([200, { status: "question" }]);
    expect(o.google.sent.length).toBe(0);
    expect((await answers())[o.mail.id]).toBe("draft");
    expect((await reply(o.mia, "Allow once")).status).toBe(204);
    expect(o.google.sent.map((s) => s.args.messageId)).toEqual([mail.id]);
    expect(await answers()).toEqual({
      [o.mail.id]: "approved",
      [o.helper.id]: null,
    });
  });
});

// What a press can meet is in server/gmail/drafts.test.ts.
it("gmail: an answer on a route for drafts ends in the member's Gmail, and the log says that it is there, not that it went out", async () => {
  const o = await office();
  const route = await o.connect();
  await o.allowReplies(route.id, "draft");
  const ends = [];
  for (const lost of [false, true]) {
    const mail = await o.email("delivered");
    const asked = await call(
      o.srv,
      "POST",
      `/api/messaging/routes/${route.id}/messages`,
      o.standard,
      { text: "I paid it.", replyTo: mail.id },
    );
    const { askId } = asked.body as { askId: string };
    if (lost)
      o.google.after = (c) => {
        if (c.name === "create_draft") throw new TypeError("connection lost");
      };
    const answer = async () =>
      (await o.log()).find((r) => r.messageId === mail.id)?.answer;
    const before = await answer();
    const end = await call(o.srv, "POST", `/api/asks/${askId}/reply`, o.mia, {
      text: "Put in Gmail",
    });
    ends.push([before, end.status, lost || end.body, await answer()]);
  }
  const [{ viewUrl }] = o.google.box.drafts;
  expect(ends).toEqual([
    ["draft", 200, { status: "drafted", url: viewUrl }, "in_gmail"],
    ["draft", 504, true, "maybe_in_gmail"],
  ]);
  expect(o.google.sent.length).toBe(0);
});

// Tasks 1afcdfba and 2c7d0523. Mail is at Office access, as the connect form
// makes it: no shell, so /mcp is its only way. Helper is at Office too, so
// Mail may write to it.
describe("gmail: an email that Mail passes on", () => {
  async function passing(opts: { busy?: boolean } = {}) {
    const o = await office(opts);
    const route = await o.connect();
    await o.srv.agentManager.setAccess(o.helper.id, grantAt("office"));
    expect(o.srv.agentManager.getAgent(o.helper.id)?.access).toBe("office");
    const helper = {
      bearer: mintAgentToken(o.helper.id, o.miaId, grantAt("office")),
    };
    const bearer = mintAgentToken(o.mail.id, o.miaId, grantAt("office"));
    const client = new Client({ name: "gmail-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      }),
    );
    clients.push(client);
    const pass = async (messageId: string, agentId = o.helper.id) => {
      const res = await client.callTool({
        name: "messaging_pass_on",
        arguments: { routeId: route.id, messageId, agentId },
      });
      return {
        refused: res.isError === true,
        text: JSON.stringify(res.content),
      };
    };
    const rows = async (id: string) =>
      (await o.log())
        .filter((r) => r.messageId === id)
        .map((r) => [r.agentId, r.result, r.passedBy]);
    return {
      ...o,
      asHelper: helper,
      route,
      pass,
      rows,
      path: `/api/messaging/routes/${route.id}/pass-on`,
    };
  }

  it("reaches the other agent as outside data, and is in the member's log and the audit log", async () => {
    const o = await passing();
    const sent = await o.email("delivered");
    const mine = o.srv.fakeBackend
      .sessionForAgent(o.mail.id)!
      .sent.map((m) => m.text)
      .join();
    expect(mine).toContain("messaging_pass_on");
    expect(mine).toContain(sent.id);

    const done = await o.pass(sent.id);
    expect([done.refused, done.text]).toEqual([
      false,
      expect.stringContaining("passed_on"),
    ]);
    expect(done.text).toContain("Helper");
    await until("Helper has it", async () =>
      (await o.rows(sent.id)).some(
        ([id, result]) => id === o.helper.id && result === "delivered",
      ),
    );
    expect(await o.rows(sent.id)).toEqual([
      [o.helper.id, "delivered", "Mail"],
      [o.mail.id, "delivered", undefined],
    ]);
    const prompt = o.srv.fakeBackend
      .sessionForAgent(o.helper.id)!
      .sent.map((m) => m.text)
      .join();
    expect(prompt).toContain("[Gmail ");
    expect(prompt).toContain("<messaging-data>");
    expect(prompt).toContain("Pay by Friday");
    // Not as a message of an agent.
    expect(prompt).not.toContain("[Agent ");

    const again = await o.pass(sent.id);
    expect([again.refused, again.text]).toEqual([
      true,
      expect.stringContaining("messaging_already_passed_on"),
    ]);
    const audit = await call(
      o.srv,
      "GET",
      "/api/audit-log?operation=messaging.passOn",
      o.morgan,
    );
    const { items } = audit.body as { items: unknown[] };
    expect(items.length).toBe(1);
    // Who passed it, and to whom.
    expect(JSON.stringify(items)).toContain(o.mail.id);
    expect(JSON.stringify(items)).toContain(o.helper.id);
    expect(JSON.stringify(items)).not.toMatch(/bill|shop\.example/i);
  });

  it("is Mail's alone to pass, and not to itself", async () => {
    const o = await passing();
    const sent = await o.email("delivered");
    const other = await o.pass(sent.id, o.mail.id);
    expect([other.refused, other.text]).toEqual([
      true,
      expect.stringContaining("invalid_field"),
    ]);
    const body = { messageId: sent.id, agentId: o.helper.id };
    const api = {
      bearer: (
        await mintApiToken({
          userId: o.miaId,
          name: "Mia API",
          expiresInDays: null,
        })
      ).token,
    };
    // Helper is an agent of the same member.
    for (const [name, who, status] of [
      ["helper", o.asHelper, 404],
      ["the member", o.mia, 403],
      ["an API token", api, 403],
    ] as const)
      expect([
        name,
        (await call(o.srv, "POST", o.path, who, body)).status,
      ]).toEqual([name, status]);
    expect(await o.rows(sent.id)).toEqual([
      [o.mail.id, "delivered", undefined],
    ]);
  });

  it("leaves the other agent's queue too when the member disconnects", async () => {
    const o = await passing({ busy: true });
    const first = await o.email("delivered");
    // Helper's turn takes the first one and does not end.
    expect((await o.pass(first.id)).refused).toBe(false);
    await until("Helper has the first", async () =>
      (await o.rows(first.id)).some(
        ([id, result]) => id === o.helper.id && result === "delivered",
      ),
    );
    const second = await o.email("waiting");
    expect((await o.pass(second.id)).refused).toBe(false);
    expect((await o.rows(second.id)).map((r) => r.slice(0, 2))).toEqual([
      [o.helper.id, "waiting"],
      [o.mail.id, "waiting"],
    ]);
    const queue = async () =>
      (
        (await call(o.srv, "GET", `/api/agents/${o.helper.id}/queue`, o.mia))
          .body as { queue: unknown[] }
      ).queue.length;
    expect(await queue()).toBe(1);
    expect((await call(o.srv, "DELETE", "/api/gmail", o.mia)).status).toBe(204);
    expect([await queue(), await o.log()]).toEqual([0, []]);
  });
});

// Task 2c7d0523: a pass-on goes exactly where a first message of the same agent
// goes. Each answer is compared with that of a real send, so a change of the
// message rule needs no change here.
describe("gmail: whom an email may be passed on to", () => {
  async function agents() {
    const o = await office();
    const route = await o.connect();
    const { agentManager } = o.srv;
    const desk = await o.spawn("Desk");
    await agentManager.setAccess(desk.id, grantAt("office"));
    // Morgan's, in a room that Mia cannot see.
    const far = await o.spawn(
      "Far",
      agentManager.createRoom("Other"),
      o.people.morgan,
    );
    const targets = {
      // At Standard, with a shell.
      helper: o.helper.id,
      desk: desk.id,
      far: far.id,
      nobody: "agent-1-none",
    };
    const as = (access: "office" | "standard") => ({
      bearer: mintAgentToken(o.mail.id, o.miaId, grantAt(access)),
    });
    const write = async (who: Who, id: string) =>
      (
        await call(o.srv, "POST", `/api/agents/${id}/messages`, who, {
          text: "Hi",
        })
      ).status === 200;
    // "ok", or the code of the refusal.
    const pass = async (who: Who, messageId: string, agentId: string) => {
      const path = `/api/messaging/routes/${route.id}/pass-on`;
      const res = await call(o.srv, "POST", path, who, { messageId, agentId });
      return res.status === 200 ? "ok" : `${res.status} ${errorOf(res.body)}`;
    };
    return { ...o, targets, as, write, pass };
  }
  const REFUSED = "403 messaging_pass_on_agent";

  it("each agent that the route's agent may write to first, at Office and at Standard, and no unknown one", async () => {
    const o = await agents();
    const got: Record<string, Record<string, string>> = {};
    for (const access of ["office", "standard"] as const) {
      const { id } = await o.email("delivered");
      const who = o.as(access);
      got[access] = {};
      for (const [name, target] of Object.entries(o.targets)) {
        const answer = await o.pass(who, id, target);
        got[access][name] = answer;
        expect([access, name, answer]).toEqual([
          access,
          name,
          (await o.write(who, target)) ? "ok" : REFUSED,
        ]);
      }
    }
    // Both answers came up, in each way that the rule has.
    expect(got).toMatchObject({
      office: { desk: "ok", far: REFUSED, nobody: REFUSED },
      standard: { helper: "ok", desk: "ok", far: "ok", nobody: REFUSED },
    });
  });

  it("not one that it may only reply to", async () => {
    const o = await agents();
    const { id } = await o.email("delivered");
    const who = o.as("office");
    const { far } = o.targets;
    expect(await o.write(who, far)).toBe(false);
    const morganId = getUserByName(o.people.morgan.username)!.id;
    const asFar = { bearer: mintAgentToken(far, morganId, false) };
    expect(await o.write(asFar, o.mail.id)).toBe(true);
    await until("Mail may reply", () => o.write(who, far));
    expect(await o.pass(who, id, far)).toBe(REFUSED);
  });
});

it("gmail: a restarted office goes on with the mailbox by itself", async () => {
  const o = await office();
  await o.connect();
  await o.email("delivered");
  const sent = o.google.mail();
  const next = (server = await o.srv.restart());
  await until("the email arrives", async () => {
    const { body } = await call(next, "GET", "/api/messages/log", o.mia);
    return (body as MessageLogPage).items.some(
      (r) => r.messageId === sent.id && r.result === "delivered",
    );
  });
});

describe("gmail: the end of a connection", () => {
  // Mail is in a turn that does not end, so the next email waits in its queue.
  async function waiting() {
    const o = await office({ busy: true });
    await o.connect();
    await o.email("delivered");
    await o.email("waiting");
    const queue = () =>
      call(o.srv, "GET", `/api/agents/${o.mail.id}/queue`, o.mia).then(
        (r) => (r.body as { queue: unknown[] }).queue.length,
      );
    expect(await queue()).toBe(1);
    return { ...o, queue };
  }

  it("a disconnect takes the waiting email out of the queue and leaves no file and no row", async () => {
    const o = await waiting();
    expect((await call(o.srv, "DELETE", "/api/gmail", o.mia)).status).toBe(204);
    expect(await o.queue()).toBe(0);
    expect(await o.log()).toEqual([]);
    expect(existsSync(gmailMemberDir(o.srv.stateRoot, o.miaId))).toBe(false);
    expect((await call(o.srv, "GET", "/api/gmail", o.mia)).body).toBeNull();
    await until("the revoke", () => o.google.revoked.length === 1);
  });

  it("the member's sign-out everywhere ends it in the same step", async () => {
    const o = await office();
    await o.connect();
    await o.email("delivered");
    expect(signOutEnds.endChatBridges(o.miaId)).toEqual({
      count: 1,
      saved: true,
    });
    expect(existsSync(gmailMemberDir(o.srv.stateRoot, o.miaId))).toBe(false);
    expect(await o.log()).toEqual([]);
    await until("the revoke", () => o.google.revoked.length === 1);
  });

  it("the removal of the member does the same", async () => {
    const o = await waiting();
    const removed = await call(
      o.srv,
      "DELETE",
      `/api/users/${o.miaName}`,
      o.morgan,
    );
    expect(removed.status).toBeLessThan(300);
    expect(existsSync(gmailMemberDir(o.srv.stateRoot, o.miaId))).toBe(false);
    const queue = o.srv.agentManager.getAgent(o.mail.id)
      ? await call(
          o.srv,
          "GET",
          `/api/agents/${o.mail.id}/queue`,
          o.morgan,
        ).then((r) => JSON.stringify(r.body))
      : "";
    expect(queue).not.toContain("Pay by Friday");
    await until("the revoke", () => o.google.revoked.length === 1);
  });
});
