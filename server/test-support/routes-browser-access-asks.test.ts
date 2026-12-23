// Task 09e2ea81: a member's browser access setting (which agents may use the
// browser, the picked members, whether agents open their own tabs) can be
// changed from an ask. An agent opens a browser-access action ask for its
// manager's browser; the member taps Apply; the card's run dispatches PUT
// /api/me/browser/browsers/:id/access as the member, and the office has the
// extension set it, only while the extension's access still equals the
// value the card showed. The ask closes when the browser reports the asked
// value, by the card or by hand in the extension's popup.
//
// The safety bar is the computer prompt card's (task 1557fc23): only the
// owning member, in a browser session, changes the setting. No agent, cron
// run or API token does, and no other member.
//
// The extension here is a stand-in on a real socket that keeps its access
// and answers setAccess as background.ts does (browser-extension/
// background-agent-tabs.test.ts covers the real one). The timeout is covered in
// server/browser-extension-set-access.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness";
import {
  extensionSocket,
  memberRequest,
  ownedAgent,
} from "./browser-extension-route-fixture";
import { getAgentTokenRaw, mintRunToken } from "../identity/tokens";
import { mintApiToken } from "../api-tokens";
import { getUserByName } from "../users";
import {
  EXTENSION_SET_ACCESS_PACKAGE,
  type BrowserAccess,
} from "../../shared/browser-extension-protocol";
import type { AskEntry } from "../../shared/types";

let server: TestServer | undefined;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await server?.stop();
  server = undefined;
});

const MINE_OFF: BrowserAccess = {
  agents: "mine",
  members: [],
  openTabs: false,
};
const MINE_ON: BrowserAccess = { agents: "mine", members: [], openTabs: true };

interface Res {
  status: number;
  body: unknown;
}
const read = async (res: Response): Promise<Res> => ({
  status: res.status,
  body: await res.json().catch(() => null),
});
const codeOf = (res: Res) =>
  (res.body as { error?: { code?: string } } | null)?.error?.code;
const messageOf = (res: Res) =>
  (res.body as { error?: { message?: string } } | null)?.error?.message ?? "";
const outcome = (res: Res) => ({ status: res.status, code: codeOf(res) });

async function until(check: () => Promise<boolean> | boolean, label: string) {
  const deadline = Date.now() + 3000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(5);
  }
}

// Morgan owns the office and the browsers; Casey and Dana are members.
// Morgan's agent and Casey's agent.
async function office() {
  const srv = await startTestServer();
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const casey = await srv.seedMember("Casey");
  const dana = await srv.seedMember("Dana");
  const mine = await ownedAgent(srv, morgan, "Mine");
  const theirs = await ownedAgent(srv, casey, "Theirs");
  // Casey reaches the room of their agent, so its asks may name them.
  const rooms = await memberRequest(
    srv,
    morgan,
    "PUT",
    `/api/users/${casey.username}/access`,
    { allowedRooms: [theirs.roomId] },
  );
  expect(rooms.status).toBe(200);
  const idOf = (name: string) => getUserByName(name)!.id;
  return {
    srv,
    morgan,
    casey,
    mine,
    theirs,
    morganId: idOf(morgan.username),
    caseyId: idOf(casey.username),
    danaId: idOf(dana.username),
  };
}
type Office = Awaited<ReturnType<typeof office>>;

const asMember = (
  o: Office,
  who: Office["morgan"],
  method: string,
  path: string,
  body?: unknown,
) => memberRequest(o.srv, who, method, path, body).then(read);

const asBearer = (
  o: Office,
  raw: string,
  method: string,
  path: string,
  body?: unknown,
) =>
  o.srv
    .http(path, {
      method,
      headers: {
        Authorization: `Bearer ${raw}`,
        "Content-Type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    .then(read);

const asAgent = (
  o: Office,
  agentId: string,
  method: string,
  path: string,
  body?: unknown,
) => asBearer(o, getAgentTokenRaw(agentId)!, method, path, body);

type Status = {
  browsers: { id: string; name: string; online: boolean; access?: unknown }[];
};
const browsers = async (o: Office) =>
  ((await asMember(o, o.morgan, "GET", "/api/me/browser")).body as Status)
    .browsers;

// A browser of Morgan's on a real socket: it reports its access, keeps it,
// and answers each setAccess as the extension does (set only while its
// access equals `from`, then report the new value). `hold` keeps it from
// answering. `install` is the hello's: "store" for a Chrome Web Store install,
// absent for a ZIP one.
async function browser(
  o: Office,
  name: string,
  pkg = EXTENSION_SET_ACCESS_PACKAGE,
  start: BrowserAccess = MINE_OFF,
  install?: "store",
) {
  const { code } = (
    await asMember(o, o.morgan, "POST", "/api/me/browser/pair", { name })
  ).body as { code: string };
  const socket = await extensionSocket(o.srv, {
    kind: "hello",
    version: 4,
    code,
    package: pkg,
    ...(install ? { install } : {}),
  });
  sockets.push(socket.ws);
  const generation = String((await socket.wait("ready")).generation);
  const send = (frame: Record<string, unknown>) =>
    socket.ws.send(JSON.stringify({ generation, ...frame }));
  const b = {
    socket,
    access: start,
    hold: false,
    id: "",
    // The member changes the setting in the popup.
    report(access: BrowserAccess) {
      b.access = access;
      send({ kind: "access", access });
    },
    setAccessFrames: () =>
      socket.messages.filter((m) => m.kind === "setAccess"),
  };
  socket.ws.addEventListener("message", (event) => {
    const m = JSON.parse(String(event.data)) as Record<string, unknown>;
    if (m.kind !== "setAccess" || b.hold) return;
    if (JSON.stringify(m.from) !== JSON.stringify(b.access)) {
      send({ kind: "setAccessResult", id: m.id, ok: false, error: "changed" });
      return;
    }
    send({ kind: "setAccessResult", id: m.id, ok: true });
    b.report(m.access as BrowserAccess);
  });
  b.report(start);
  b.id = (await browsers(o)).find((x) => x.name === name)!.id;
  await until(
    async () =>
      JSON.stringify((await browsers(o)).find((x) => x.id === b.id)?.access) ===
      JSON.stringify(start),
    "the office knows the browser's access",
  );
  return b;
}

const accessOf = async (o: Office, id: string) =>
  (await browsers(o)).find((x) => x.id === id)?.access;

const accessPath = (id: string) => `/api/me/browser/browsers/${id}/access`;

describe("PUT /api/me/browser/browsers/:id/access", () => {
  it("is a member's browser session only: Morgan's agent, cron run and API token are refused, and another member gets the 404 of an unknown id", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const body = { from: MINE_OFF, access: MINE_ON };
    const refusals = {
      agent: (await asAgent(o, o.mine.id, "PUT", accessPath(laptop.id), body))
        .status,
      run: (
        await asBearer(
          o,
          mintRunToken("job-1", "run-1", o.morganId),
          "PUT",
          accessPath(laptop.id),
          body,
        )
      ).status,
      apiToken: (
        await asBearer(
          o,
          (
            await mintApiToken({
              userId: o.morganId,
              name: "t",
              expiresInDays: null,
            })
          ).token,
          "PUT",
          accessPath(laptop.id),
          body,
        )
      ).status,
    };
    expect(refusals).toEqual({ agent: 403, run: 403, apiToken: 403 });
    const foreign = await asMember(
      o,
      o.casey,
      "PUT",
      accessPath(laptop.id),
      body,
    );
    const unknown = await asMember(
      o,
      o.morgan,
      "PUT",
      accessPath("unknown"),
      body,
    );
    expect([foreign.status, unknown.status]).toEqual([404, 404]);
    expect(foreign.body).toEqual(unknown.body);
    expect(laptop.setAccessFrames().length).toBe(0);
    expect(await accessOf(o, laptop.id)).toEqual(MINE_OFF);
  });

  it("sets the access through the extension, with the from and access of the body; a stale from is 409 access_changed", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const set = await asMember(o, o.morgan, "PUT", accessPath(laptop.id), {
      from: MINE_OFF,
      access: MINE_ON,
    });
    expect(set.status).toBe(204);
    expect(laptop.setAccessFrames()).toMatchObject([
      { kind: "setAccess", from: MINE_OFF, access: MINE_ON },
    ]);
    await until(
      async () =>
        JSON.stringify(await accessOf(o, laptop.id)) ===
        JSON.stringify(MINE_ON),
      "the office shows the new access",
    );
    // The member's picked members, by id.
    const members: BrowserAccess = {
      agents: "members",
      members: [o.caseyId, o.danaId],
      openTabs: true,
    };
    expect(
      (
        await asMember(o, o.morgan, "PUT", accessPath(laptop.id), {
          from: MINE_ON,
          access: members,
        })
      ).status,
    ).toBe(204);
    // The value the caller saw is no longer the browser's.
    const stale = await asMember(o, o.morgan, "PUT", accessPath(laptop.id), {
      from: MINE_OFF,
      access: { ...MINE_OFF, agents: "office" },
    });
    expect(outcome(stale)).toEqual({ status: 409, code: "access_changed" });
    expect(laptop.access).toEqual(members);
  });

  it("refuses an invalid body or an unknown member id with 422 and sends nothing", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const rows: [string, unknown][] = [
      ["no access", { from: MINE_OFF }],
      ["no from", { access: MINE_ON }],
      ["bad agents", { from: MINE_OFF, access: { ...MINE_ON, agents: "all" } }],
      ["bad from", { from: { agents: "mine" }, access: MINE_ON }],
      [
        "unknown member",
        {
          from: MINE_OFF,
          access: { agents: "members", members: ["nobody"], openTabs: false },
        },
      ],
    ];
    for (const [name, body] of rows)
      expect({
        name,
        ...outcome(
          await asMember(o, o.morgan, "PUT", accessPath(laptop.id), body),
        ),
      }).toEqual({ name, status: 422, code: "invalid_request" });
    expect(laptop.setAccessFrames().length).toBe(0);
  });

  it("a pick the browser already holds of a member who is gone does not block another change", async () => {
    const o = await office();
    const start: BrowserAccess = {
      agents: "members",
      members: ["u-gone"],
      openTabs: false,
    };
    const laptop = await browser(
      o,
      "Laptop",
      EXTENSION_SET_ACCESS_PACKAGE,
      start,
    );
    const set = await asMember(o, o.morgan, "PUT", accessPath(laptop.id), {
      from: start,
      access: { ...start, openTabs: true },
    });
    expect(set.status).toBe(204);
    expect(laptop.access).toEqual({ ...start, openTabs: true });
  });

  it("refuses an older extension (409 extension_outdated) and an offline browser (409 browser_offline)", async () => {
    const o = await office();
    const old = await browser(o, "Old", "0.10.10");
    const gone = await browser(o, "Gone");
    gone.socket.ws.close();
    await until(
      async () => !(await browsers(o)).find((b) => b.id === gone.id)!.online,
      "the browser is offline",
    );
    const body = { from: MINE_OFF, access: MINE_ON };
    expect(
      outcome(await asMember(o, o.morgan, "PUT", accessPath(old.id), body)),
    ).toEqual({ status: 409, code: "extension_outdated" });
    expect(
      outcome(await asMember(o, o.morgan, "PUT", accessPath(gone.id), body)),
    ).toEqual({ status: 409, code: "browser_offline" });
    expect(old.setAccessFrames().length).toBe(0);
  });
});

// The ask, as an agent opens it.
const ask = (
  o: Office,
  agentId: string,
  step: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) =>
  asAgent(o, agentId, "POST", `/api/agents/${agentId}/asks`, {
    text: "May I open my own tabs?",
    step,
    ...extra,
  });
const accessStep = (browserId: string, set: Record<string, unknown>) => ({
  kind: "browser-access",
  browserId,
  set,
});
async function opened(o: Office, step: Record<string, unknown>) {
  const res = await ask(o, o.mine.id, step);
  expect(outcome(res)).toEqual({ status: 201, code: undefined });
  return res.body as AskEntry;
}
// "open", or the closed ask's outcome.
async function askStatus(o: Office, askId: string) {
  const res = await asAgent(
    o,
    o.mine.id,
    "GET",
    `/api/agents/${o.mine.id}/asks/${askId}`,
  );
  if (res.status !== 200) return String(res.status);
  return (
    (res.body as { closed?: { outcome: string } }).closed?.outcome ?? "open"
  );
}
const closedAsDone = (o: Office, askId: string) =>
  until(async () => (await askStatus(o, askId)) === "done", "closed as done");
const stepLines = (o: Office) =>
  o.srv.agentManager
    .getAgentLogs(o.mine.id)
    .filter((e) => e.kind === "system")
    .map((e) => JSON.stringify(e).match(/systemEntries\.stepAsk\.\w+/)?.[0])
    .filter((key): key is string => key !== undefined);

describe("a browser-access ask", () => {
  it("an agent opens one for its manager's browser; members named by username are stored as ids", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const entry = await opened(
      o,
      accessStep(laptop.id, {
        agents: "members",
        members: [o.casey.username, o.danaId],
      }),
    );
    expect(entry.step).toEqual({
      kind: "browser-access",
      browserId: laptop.id,
      set: { agents: "members", members: [o.caseyId, o.danaId] },
    });
    expect(entry.memberUserId).toBe(o.morganId);
    expect(await askStatus(o, entry.id)).toBe("open");
  });

  it("the create refuses an unknown browser, a bad set, an unknown member, a set that already holds, an older extension and an offline browser", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const old = await browser(o, "Old", "0.10.10");
    const gone = await browser(o, "Gone");
    gone.socket.ws.close();
    await until(
      async () => !(await browsers(o)).find((b) => b.id === gone.id)!.online,
      "the browser is offline",
    );
    const rows: [string, Record<string, unknown>, number, string][] = [
      [
        "unknown browser",
        accessStep("unknown", { openTabs: true }),
        422,
        "unknown_browser",
      ],
      ["empty set", accessStep(laptop.id, {}), 400, "invalid_request"],
      [
        "bad agents",
        accessStep(laptop.id, { agents: "all" }),
        400,
        "invalid_request",
      ],
      [
        "bad openTabs",
        accessStep(laptop.id, { openTabs: "yes" }),
        400,
        "invalid_request",
      ],
      [
        "unknown key",
        accessStep(laptop.id, { openTabs: true, extra: 1 }),
        400,
        "invalid_request",
      ],
      [
        "unknown member",
        accessStep(laptop.id, { agents: "members", members: ["Nobody"] }),
        422,
        "unknown_member",
      ],
      [
        "already holds",
        accessStep(laptop.id, { openTabs: false, agents: "mine" }),
        409,
        "step_done",
      ],
      [
        "older extension",
        accessStep(old.id, { openTabs: true }),
        409,
        "extension_outdated",
      ],
      [
        "offline",
        accessStep(gone.id, { openTabs: true }),
        409,
        "browser_offline",
      ],
    ];
    for (const [name, step, status, code] of rows)
      expect({ name, ...outcome(await ask(o, o.mine.id, step)) }).toEqual({
        name,
        status,
        code,
      });
  });

  it("a browser that has not told its setting since it connected is 409 browser_not_ready, never a guessed value", async () => {
    const o = await office();
    const { code } = (
      await asMember(o, o.morgan, "POST", "/api/me/browser/pair", {
        name: "Fresh",
      })
    ).body as { code: string };
    const socket = await extensionSocket(o.srv, {
      kind: "hello",
      version: 4,
      code,
      package: EXTENSION_SET_ACCESS_PACKAGE,
    });
    sockets.push(socket.ws);
    const { generation } = await socket.wait("ready");
    const [fresh] = await browsers(o);
    expect([fresh.online, "access" in fresh]).toEqual([true, false]);
    // Tabs are off by default: a guess would answer step_done.
    const step = accessStep(fresh.id, { openTabs: false });
    expect(outcome(await ask(o, o.mine.id, step))).toEqual({
      status: 409,
      code: "browser_not_ready",
    });
    socket.ws.send(
      JSON.stringify({ kind: "access", generation, access: MINE_ON }),
    );
    await until(
      async () => (await accessOf(o, fresh.id)) !== undefined,
      "the office knows the browser's access",
    );
    await opened(o, step);
  });

  it("only the browser owner's own agent opens one: another member's agent cannot name Morgan, nor name Morgan's browser for its own manager", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const step = accessStep(laptop.id, { openTabs: true });
    const forMorgan = await ask(o, o.theirs.id, step, {
      member: o.morgan.username,
    });
    expect(outcome(forMorgan)).toEqual({
      status: 400,
      code: "invalid_request",
    });
    const forCasey = await ask(o, o.theirs.id, step);
    expect(outcome(forCasey)).toEqual({ status: 422, code: "unknown_browser" });
  });

  it("the member's Apply sets only the asked keys over the value the card showed, and the ask closes as done with one settled line; a body without that value sends nothing", async () => {
    const o = await office();
    const start: BrowserAccess = {
      agents: "members",
      members: [o.caseyId],
      openTabs: false,
    };
    const laptop = await browser(
      o,
      "Laptop",
      EXTENSION_SET_ACCESS_PACKAGE,
      start,
    );
    const entry = await opened(o, accessStep(laptop.id, { openTabs: true }));
    const linesBefore = stepLines(o).length;
    const path = `/api/asks/${entry.id}/action`;
    for (const bad of [undefined, {}, { from: { openTabs: false } }])
      expect(codeOf(await asMember(o, o.morgan, "POST", path, bad))).toBe(
        "invalid_request",
      );
    expect(laptop.setAccessFrames().length).toBe(0);
    const run = await asMember(o, o.morgan, "POST", path, { from: start });
    expect(run.status).toBe(204);
    const wanted = { ...start, openTabs: true };
    expect(laptop.setAccessFrames()).toMatchObject([
      { kind: "setAccess", from: start, access: wanted },
    ]);
    await closedAsDone(o, entry.id);
    expect(laptop.access).toEqual(wanted);
    await until(
      () => stepLines(o).length === linesBefore + 1,
      "one settled line",
    );
  });

  it("the agent itself, the member's API token and another member cannot Apply it; nothing reaches the browser", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const entry = await opened(o, accessStep(laptop.id, { openTabs: true }));
    const path = `/api/asks/${entry.id}/action`;
    const body = { from: MINE_OFF };
    const agent = await asAgent(o, o.mine.id, "POST", path, body);
    const token = await asBearer(
      o,
      (
        await mintApiToken({
          userId: o.morganId,
          name: "t",
          expiresInDays: null,
        })
      ).token,
      "POST",
      path,
      body,
    );
    const other = await asMember(o, o.casey, "POST", path, body);
    expect({
      agent: agent.status,
      token: token.status,
      other: other.status,
    }).toEqual({ agent: 403, token: 403, other: 404 });
    expect(laptop.setAccessFrames().length).toBe(0);
    expect(await askStatus(o, entry.id)).toBe("open");
  });

  it("an Apply over a value the browser no longer has is refused 409 access_changed and the ask stays open", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const entry = await opened(o, accessStep(laptop.id, { agents: "office" }));
    // The card showed My agents with tabs off; the member then turned tabs
    // on in the popup.
    laptop.report(MINE_ON);
    await until(
      async () =>
        JSON.stringify(await accessOf(o, laptop.id)) ===
        JSON.stringify(MINE_ON),
      "the office has the popup's change",
    );
    const run = await asMember(
      o,
      o.morgan,
      "POST",
      `/api/asks/${entry.id}/action`,
      { from: MINE_OFF },
    );
    expect(outcome(run)).toEqual({ status: 409, code: "access_changed" });
    expect(laptop.access).toEqual(MINE_ON);
    expect(await askStatus(o, entry.id)).toBe("open");
  });

  it("closes as done when the member makes the change in the popup; another change leaves it open; members compare as a set", async () => {
    const o = await office();
    const laptop = await browser(o, "Laptop");
    const tabs = await opened(o, accessStep(laptop.id, { openTabs: true }));
    const picked = await opened(
      o,
      accessStep(laptop.id, {
        agents: "members",
        members: [o.caseyId, o.danaId],
      }),
    );
    // A change that is neither.
    laptop.report({ agents: "office", members: [], openTabs: false });
    await until(
      async () =>
        (await accessOf(o, laptop.id)) !== undefined &&
        ((await accessOf(o, laptop.id)) as BrowserAccess).agents === "office",
      "the office has the change",
    );
    await Bun.sleep(20);
    expect([
      await askStatus(o, tabs.id),
      await askStatus(o, picked.id),
    ]).toEqual(["open", "open"]);
    // Both, with the members in another order.
    laptop.report({
      agents: "members",
      members: [o.danaId, o.caseyId],
      openTabs: true,
    });
    await closedAsDone(o, tabs.id);
    await closedAsDone(o, picked.id);
    expect(laptop.setAccessFrames().length).toBe(0);
  });
});

// Task 9fa79030: only Chrome updates a store install, so a refusal that tells
// the member to update it asks for a step nobody can do. The store refusal
// names the browser, the store and the way out (the extension's popup), for
// the agent at the create and for the member at the Apply. Both kinds of
// install are online at once, so a flag read for the wrong browser shows.
describe("an extension too old for the setting", () => {
  it("a store install's refusals name the store and the popup, each for its reader; a ZIP install's do not", async () => {
    const o = await office();
    const old = "0.10.10";
    const kiosk = await browser(o, "Kiosk", old, MINE_OFF, "store");
    const laptop = await browser(o, "Laptop", old);
    const facts = (res: Res) => {
      const message = messageOf(res);
      return {
        ...outcome(res),
        told: message !== "",
        named: message.includes("Kiosk"),
        store: message.includes("Chrome Web Store"),
        popup: message.includes("popup"),
        toAgent: message.includes("your manager"),
      };
    };
    const create = async (id: string) =>
      facts(await ask(o, o.mine.id, accessStep(id, { openTabs: true })));
    const apply = async (id: string) =>
      facts(
        await asMember(o, o.morgan, "PUT", accessPath(id), {
          from: MINE_OFF,
          access: MINE_ON,
        }),
      );
    const refused = { status: 409, code: "extension_outdated", told: true };
    const store = { ...refused, named: true, store: true, popup: true };
    const zip = { ...refused, named: false, store: false, popup: false };
    expect({
      storeCreate: await create(kiosk.id),
      storeApply: await apply(kiosk.id),
      zipCreate: await create(laptop.id),
      zipApply: await apply(laptop.id),
    }).toEqual({
      storeCreate: { ...store, toAgent: true },
      storeApply: { ...store, toAgent: false },
      zipCreate: { ...zip, toAgent: true },
      zipApply: { ...zip, toAgent: false },
    });
    for (const b of [kiosk, laptop]) expect(b.setAccessFrames().length).toBe(0);
  });
});
