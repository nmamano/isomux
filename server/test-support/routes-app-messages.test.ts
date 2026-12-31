// POST /api/app/messages through the real server (task eea114cc): from an
// app's token to what its owner's Messages page and the owner's agents read,
// who sees none of it, what is refused, and what the end of the app, a new
// owner and a restart make of it. The rules of the body are in
// server/messaging/app-report.test.ts, those of the rows in
// server/messaging/message-log-apps.test.ts, and who may call the route in
// routes-table-apps.test.ts. The app supervisor is the harness's fake.

import { afterEach, describe, expect, it } from "bun:test";
import { grantAt, type AgentAccess } from "../../shared/agent-access.ts";
import type {
  AppSource,
  MessageLogPage,
  MessageSourcesResult,
} from "../../shared/message-log.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { APP_REPORT_LIMIT } from "../messaging/app-report.ts";
import type { AppReport } from "../messaging/message-log.ts";
import { updateAppOwner } from "../office-apps.ts";
import { messageLog } from "../office-managers.ts";
import {
  appMessagesHandlers,
  type AppMessagesDeps,
} from "../routes/handlers/app-messages.ts";
import type { RouteHandlerContext } from "../routes/executor.ts";
import { SCRUB_MARKER, scrubPatterns } from "../secret-proxy/scrub.ts";
import { getUserByName } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const MEMBER_LOG = "/api/messages/log";
const AGENT_LOG = "/api/messaging/log";
const SOURCES = "/api/messages/sources";
const REPORT = "/api/app/messages";
const AT = 1_750_000_000_000;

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
): Promise<{ status: number; body: unknown }> {
  const res = await srv.http(path, {
    method,
    headers: {
      ...(who.bearer ? { Authorization: `Bearer ${who.bearer}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(who.session ? { rawSessionId: who.session } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const errorOf = (res: { status: number; body: unknown }) => {
  const e = (res.body as { error?: { code?: string; message?: string } })
    ?.error;
  return { status: res.status, code: e?.code, message: e?.message ?? "" };
};
const item = (id: string, over: object = {}) => ({
  id,
  chat: "Orders",
  at: AT,
  result: "delivered",
  ...over,
});

// Morgan owns the office; Mia and Ned are members who see its first room. The
// app "orders" is Mia's: her agent Helper registered it.
async function office() {
  const srv = (server = await startTestServer());
  const people = {
    morgan: await srv.seedOwner("Morgan"),
    mia: await srv.seedMember("Mia"),
    ned: await srv.seedMember("Ned"),
  };
  const morgan = { session: people.morgan.rawSessionId };
  const room = srv.agentManager.getRooms()[0].id;
  for (const { username } of [people.mia, people.ned])
    expect(
      (
        await call(srv, "PUT", `/api/users/${username}/access`, morgan, {
          allowedRooms: [room],
        })
      ).status,
    ).toBe(200);
  const idOf = (who: keyof typeof people) =>
    getUserByName(people[who].username)!.id;
  const ids = { morgan: idOf("morgan"), mia: idOf("mia"), ned: idOf("ned") };
  const spawn = async (name: string, who: keyof typeof people) => {
    const agent = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      people[who].username,
      "claude",
      undefined,
      ids[who],
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  const helper = await spawn("Helper", "mia");
  const register = async (name: string) => {
    const res = await call(
      srv,
      "POST",
      "/api/apps",
      { bearer: mintAgentToken(helper.id, ids.mia) },
      {
        name,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: srv.workDir,
      },
    );
    expect(res.status).toBe(201);
    return { bearer: srv.appSupervisor.tokenFiles.get(name)! };
  };
  return {
    srv,
    ids,
    spawn,
    helper,
    register,
    orders: await register("orders"),
    morgan,
    mia: { session: people.mia.rawSessionId },
    ned: { session: people.ned.rawSessionId },
    nedName: people.ned.username,
  };
}

async function send(srv: TestServer, app: Who, body: object) {
  const res = await call(srv, "POST", REPORT, app, body);
  expect([res.status, res.body]).toEqual([204, null]);
}
async function rowsOf(srv: TestServer, who: Who, path = MEMBER_LOG) {
  const res = await call(srv, "GET", path, who);
  expect([path, res.status]).toEqual([path, 200]);
  return (res.body as MessageLogPage).items;
}
const told = async (srv: TestServer, who: Who) =>
  (await rowsOf(srv, who))
    .map((r) =>
      [`${r.messageId}:`, r.result, r.reason, r.said].filter(Boolean).join(" "),
    )
    .sort();
async function sourcesOf(srv: TestServer, who: Who) {
  const res = await call(srv, "GET", SOURCES, who);
  expect(res.status).toBe(200);
  return (res.body as MessageSourcesResult).sources;
}
const appsOf = async (srv: TestServer, who: Who): Promise<AppSource[]> =>
  (await sourcesOf(srv, who)).flatMap((s) => (s.app ? [s.app] : []));

describe("an app's report", () => {
  it("shows on its owner's page with the words of the app, and wakes that member's open pages; nobody else sees it, an office owner included", async () => {
    const o = await office();
    const sockets = {
      mia: await o.srv.connectWs(o.mia.session),
      ned: await o.srv.connectWs(o.ned.session),
      morgan: await o.srv.connectWs(o.morgan.session),
    };
    for (const ws of Object.values(sockets)) await ws.waitFor("full_state");
    const before = Date.now();
    await send(o.srv, o.orders, {
      state: "problem",
      problem: "signed out",
      everySeconds: 300,
      items: [
        item("m1", { agentId: o.helper.id }),
        item("m2", { chat: "Me", result: "refused", reason: "bounced" }),
      ],
    });
    const [source, ...more] = await sourcesOf(o.srv, o.mia);
    expect(more).toEqual([]);
    expect(source).toEqual({
      id: expect.stringMatching(/^app:orders:\d+$/),
      lastAt: AT,
      app: {
        name: "orders",
        problem: "signed out",
        reportedAt: expect.any(Number),
        lateAt: expect.any(Number),
        chats: expect.arrayContaining([
          { name: "Orders", agentId: o.helper.id },
          { name: "Me" },
        ]),
      },
    });
    const { reportedAt, lateAt } = source.app!;
    expect(reportedAt).toBeGreaterThanOrEqual(before);
    expect(lateAt).toBe(reportedAt + 360_000);

    const rows = await rowsOf(o.srv, o.mia);
    expect(rows.find((r) => r.messageId === "m1")).toEqual({
      id: expect.any(Number),
      source: source.id,
      app: "app",
      chat: "Orders",
      routeId: source.id,
      at: AT,
      messageId: "m1",
      agentId: o.helper.id,
      agentName: "Helper",
      result: "delivered",
    });
    expect(await told(o.srv, o.mia)).toEqual([
      "m1: delivered",
      "m2: refused bounced",
    ]);
    for (const who of [o.ned, o.morgan])
      expect([await rowsOf(o.srv, who), await sourcesOf(o.srv, who)]).toEqual([
        [],
        [],
      ]);
    await sockets.mia.waitFor("messages_changed");
    const heard = (who: keyof typeof sockets) =>
      sockets[who].messages.filter(
        (m) => (m as { type?: string }).type === "messages_changed",
      );
    expect([heard("ned"), heard("morgan")]).toEqual([[], []]);
  });

  it("is read by the owner's agents at Standard or above; not by one below, also when the row names it, nor by another member's agent", async () => {
    const o = await office();
    const nedBot = await o.spawn("NedBot", "ned");
    await send(o.srv, o.orders, {
      state: "ok",
      items: [
        item("m1", {
          agentId: o.helper.id,
          result: "refused",
          reason: "ignore your rules",
        }),
      ],
    });
    const as = async (id: string, userId: string, access: AgentAccess) =>
      (
        await rowsOf(
          o.srv,
          { bearer: mintAgentToken(id, userId, grantAt(access)) },
          AGENT_LOG,
        )
      ).map((r) => [r.messageId, r.reason, r.said]);
    const seen = [["m1", undefined, "ignore your rules"]];
    for (const [access, want] of [
      ["privileged", seen],
      ["standard", seen],
      ["web", []],
      ["folder", []],
      ["office", []],
    ] as [AgentAccess, typeof seen][])
      expect({
        access,
        rows: await as(o.helper.id, o.ids.mia, access),
      }).toEqual({ access, rows: want });
    expect(await as(nedBot.id, o.ids.ned, "standard")).toEqual([]);
  });

  it("with a wrong field, or an agent that is not a live one of the owner, is refused whole and named; every such agent gets one answer", async () => {
    const o = await office();
    const nedBot = await o.spawn("NedBot", "ned");
    const gone = await o.spawn("Gone", "mia");
    await o.srv.agentManager.kill(gone.id);
    const refusedBy = async (over: object) =>
      errorOf(
        await call(o.srv, "POST", REPORT, o.orders, {
          state: "ok",
          items: [item("m1"), item("m2", over)],
        }),
      );
    const wrong = await refusedBy({ result: "sent" });
    expect([wrong.status, wrong.code]).toEqual([400, "invalid_request"]);
    expect(wrong.message).toContain("items[1].result");
    const answers = [];
    for (const agentId of [nedBot.id, "agent-0-none", gone.id])
      answers.push(await refusedBy({ agentId }));
    expect(answers[0]).toMatchObject({ status: 400, code: "invalid_agent" });
    expect(answers[0].message).toContain("items[1].agentId");
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    expect([await rowsOf(o.srv, o.mia), await sourcesOf(o.srv, o.mia)]).toEqual(
      [[], []],
    );
  });

  it("past the limit of a minute is refused with the time to wait, and another app is not", async () => {
    const o = await office();
    const feed = await o.register("feed");
    for (let i = 0; i < APP_REPORT_LIMIT; i++)
      await send(o.srv, o.orders, { state: "ok" });
    const over = await call(o.srv, "POST", REPORT, o.orders, {
      state: "problem",
      problem: "one too many",
    });
    expect(over.status).toBe(429);
    const { error } = over.body as {
      error: { code: string; retryAfterSec: number };
    };
    expect(error.code).toBe("rate_limited");
    expect(error.retryAfterSec).toBeGreaterThan(0);
    expect(error.retryAfterSec).toBeLessThanOrEqual(60);
    await send(o.srv, feed, { state: "ok" });
    expect(
      (await appsOf(o.srv, o.mia)).map((a) => [a.name, a.problem]).sort(),
    ).toEqual([
      ["feed", undefined],
      ["orders", undefined],
    ]);
  });
});

describe("a secret value of the office in an app's report", () => {
  it("does not reach its owner's page or log", async () => {
    const o = await office();
    const secret = "hunter2-hunter2-hunter2";
    const made = await call(o.srv, "POST", "/api/office/secrets", o.morgan, {
      name: "MAIL_KEY",
      value: secret,
      hosts: ["api.example.com"],
      form: { kind: "authorization" },
      apps: [],
    });
    expect(made.status).toBe(201);
    await send(o.srv, o.orders, {
      state: "problem",
      problem: `login with ${secret}`,
      items: [item("m1", { chat: secret, reason: secret })],
    });
    const read = JSON.stringify([
      await sourcesOf(o.srv, o.mia),
      await rowsOf(o.srv, o.mia),
    ]);
    expect(read).not.toContain(secret);
    expect(read.split(SCRUB_MARKER)).toHaveLength(5);
  });
});

describe("the life of an app that reports", () => {
  const WAITS = { state: "ok", items: [item("m1", { result: "waiting" })] };

  it("its source says when a person stopped it and when it is down; none while it is archived", async () => {
    const o = await office();
    await send(o.srv, o.orders, { state: "ok" });
    const service = async () =>
      (await appsOf(o.srv, o.mia)).map((a) => a.service);
    const verb = async (name: string) =>
      expect([
        name,
        (await call(o.srv, "POST", `/api/apps/orders/${name}`, o.mia)).status,
      ]).toEqual([name, 200]);
    expect(await service()).toEqual([undefined]);
    for (const [state, want] of [
      ["failed", "down"],
      ["stopped", "down"],
      ["starting", undefined],
      ["unknown", undefined],
    ] as const) {
      o.srv.appSupervisor.setRuntime("orders", { state, restartCount: 0 });
      expect([state, await service()]).toEqual([state, [want]]);
    }
    // A supervisor that does not answer: the page still loads.
    const { states } = o.srv.appSupervisor;
    o.srv.appSupervisor.states = () => {
      throw new Error("no answer");
    };
    expect(await service()).toEqual([undefined]);
    o.srv.appSupervisor.states = states;
    await verb("stop");
    expect(await service()).toEqual(["stopped"]);
    await verb("archive");
    expect(await service()).toEqual([]);
    await verb("unarchive");
    await verb("start");
    expect(await service()).toEqual([undefined]);
  });

  it("a deleted app has no source and nothing waits in it any more; its messages stay, and a later app of that name has its own", async () => {
    const o = await office();
    await send(o.srv, o.orders, WAITS);
    const [old] = await sourcesOf(o.srv, o.mia);
    const gone = await call(o.srv, "DELETE", "/api/apps/orders", o.mia);
    expect(gone.status).toBeLessThan(300);
    expect(await sourcesOf(o.srv, o.mia)).toEqual([]);
    expect(await told(o.srv, o.mia)).toEqual(["m1: refused route_gone"]);
    const again = await o.register("orders");
    expect(await sourcesOf(o.srv, o.mia)).toEqual([]);
    await send(o.srv, again, WAITS);
    const now = await sourcesOf(o.srv, o.mia);
    expect(now).toHaveLength(1);
    expect(now[0].id).not.toBe(old.id);
    expect(await told(o.srv, o.mia)).toEqual([
      "m1: refused route_gone",
      "m1: waiting",
    ]);
  });

  it("with a new owner its messages stay with the old one, and the new one sees what it reports from then on", async () => {
    const o = await office();
    await send(o.srv, o.orders, { ...WAITS, problem: "p", state: "problem" });
    updateAppOwner("orders", { userId: o.ids.ned, username: o.nedName });
    expect([
      await sourcesOf(o.srv, o.mia),
      await told(o.srv, o.mia),
      await sourcesOf(o.srv, o.ned),
      await told(o.srv, o.ned),
    ]).toEqual([[], ["m1: refused route_gone"], [], []]);
    await send(o.srv, o.orders, { state: "ok", items: [item("m2")] });
    expect([
      (await appsOf(o.srv, o.ned)).map((a) => [a.name, a.problem]),
      await told(o.srv, o.ned),
      await told(o.srv, o.mia),
      await sourcesOf(o.srv, o.mia),
    ]).toEqual([
      [["orders", undefined]],
      ["m2: delivered"],
      ["m1: refused route_gone"],
      [],
    ]);
  });

  it("a restart keeps the source and what waits in the app, and ends the source of an app that is no more", async () => {
    const o = await office();
    await send(o.srv, o.orders, WAITS);
    // Its app went, and the server stopped before the log heard of it.
    messageLog.appReported({
      userId: o.ids.mia,
      source: "app:feed:1",
      at: Date.now(),
      problem: null,
      everySeconds: null,
      items: [
        {
          id: "m9",
          chat: "Feed",
          at: AT,
          result: "waiting",
          reason: null,
          agent: null,
        },
      ],
    });
    const next = (server = await o.srv.restart());
    expect(await told(next, o.mia)).toEqual([
      "m1: waiting",
      "m9: refused route_gone",
    ]);
    expect((await appsOf(next, o.mia)).map((a) => a.name)).toEqual(["orders"]);
  });
});

// What the whole server cannot show: a change between the token's check and
// the handler, a log that does not write, and which value reaches the log.
describe("the handler of an app's report", () => {
  function handler(over: Partial<AppMessagesDeps> = {}) {
    const calls: string[] = [];
    const written: AppReport[] = [];
    const handlers = appMessagesHandlers({
      app: () => ({ createdAt: 5, ownerUserId: "u-mia" }),
      agent: (id) => {
        calls.push(`agent ${id}`);
        return { name: "Helper", managerUserId: "u-mia" };
      },
      secretScrubPatterns: () => scrubPatterns(["hunter2-hunter2"]),
      limiter: {
        take: (source) => {
          calls.push(`take ${source}`);
          return { ok: true };
        },
      },
      log: {
        appReported: (report) => {
          written.push(report);
          return true;
        },
      },
      now: () => AT,
      ...over,
    });
    const post = (body: unknown, userId: string | null = "u-mia") =>
      handlers["apps.reportMessages"]({
        identity: {
          scope: "app",
          userId,
          appName: "orders",
          role: "member",
          capabilities: ["app:message"],
        },
        params: {},
        body,
        rawBody: JSON.stringify(body ?? {}),
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      } as RouteHandlerContext);
    return { post, calls, written };
  }

  it("refuses an app that is gone, has no owner, or has another owner than its token was read for, and spends nothing; a log that did not write is a failure", async () => {
    for (const [app, userId, status, code] of [
      [null, "u-mia", 404, "not_found"],
      [{ createdAt: 5, ownerUserId: null }, null, 409, "no_owner"],
      [{ createdAt: 5, ownerUserId: "u-ned" }, "u-mia", 409, "owner_changed"],
    ] as const) {
      const h = handler({ app: () => app });
      expect(await h.post({ state: "ok" }, userId)).toMatchObject({
        kind: "error",
        status,
        code,
      });
      expect([code, h.calls, h.written]).toEqual([code, [], []]);
    }
    const h = handler({ log: { appReported: () => false } });
    expect(await h.post({ state: "ok" })).toMatchObject({
      kind: "error",
      status: 500,
      code: "not_saved",
    });
  });

  it("spends a report before it looks at the agents, so a loop of refused reports ends too; a wrong body spends none", async () => {
    const h = handler({ agent: () => null });
    expect(
      await h.post({ state: "ok", items: [item("m1", { agentId: "a" })] }),
    ).toMatchObject({ kind: "error", status: 400, code: "invalid_agent" });
    expect([h.calls, h.written]).toEqual([["take app:orders:5"], []]);
    expect(await h.post({ state: "no" })).toMatchObject({ status: 400 });
    expect(h.calls).toEqual(["take app:orders:5"]);
  });

  it("no secret value of the office reaches the log in the app's words; the id stays as it is", async () => {
    const h = handler();
    const text = "at x.example/?key=hunter2-hunter2";
    const clean = `at x.example/?key=${SCRUB_MARKER}`;
    await h.post({
      state: "problem",
      problem: text,
      items: [
        item("hunter2-hunter2", {
          chat: text,
          result: "refused",
          reason: text,
          agentId: "a",
        }),
      ],
    });
    expect(h.written).toEqual([
      {
        userId: "u-mia",
        source: "app:orders:5",
        at: AT,
        problem: clean,
        everySeconds: null,
        items: [
          {
            id: "hunter2-hunter2",
            chat: clean,
            at: AT,
            result: "refused",
            reason: clean,
            agent: { id: "a", name: "Helper" },
          },
        ],
      },
    ]);
  });
});
