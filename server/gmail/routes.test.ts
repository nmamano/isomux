// The rules of a Gmail route that the other apps' routes do not have: what it
// matches, that it takes no reply, and what a label of Gmail does to it. The
// check of its agent is theirs (server/telegram/routes.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  GMAIL_ROUTE_NAME_MAX,
  GMAIL_ROUTES_MAX,
  type GmailMatch,
} from "../../shared/gmail.ts";
import { createGmailRoutes } from "./routes.ts";
import { writeAccount } from "./store.ts";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const AGENTS: Record<string, { userId: string; access: AgentAccess }> = {
  mail: { userId: "u1", access: "office" },
  trips: { userId: "u1", access: "office" },
  chat: { userId: "u1", access: "chat" },
  other: { userId: "u2", access: "office" },
};

function routesOf(connected = ["u1"]) {
  const stateRoot = mkdtempSync(join(tmpdir(), "isomux-gmail-routes-"));
  roots.push(stateRoot);
  for (const userId of connected)
    writeAccount(stateRoot, userId, {
      clientId: "111-k.apps.googleusercontent.com",
      clientSecret: "s",
      keyType: "web",
      refreshToken: "r",
      connectedAt: 1,
    });
  let seq = 0;
  const agents = { ...AGENTS };
  const boot = { restoring: false };
  const routes = createGmailRoutes({
    stateRoot,
    now: () => 1,
    newId: () => `g_${++seq}`,
    agent: (id) => (agents[id] ? { ...agents[id], name: id } : null),
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    onChange: () => {},
    agentsRestored: () => !boot.restoring,
  });
  const add = (match: unknown, agentId = "mail", name = "Mail") =>
    routes.create("u1", { name, agentId, match: match as GmailMatch });
  return { routes, add, agents, boot };
}

const PRIMARY: GmailMatch = { kind: "tab", tab: "primary" };
const bills: GmailMatch = { kind: "label", labelId: "Label_1", name: "Bills" };

describe("a new route", () => {
  it("is refused for a match that is none, and for an agent that may not have it", () => {
    const { routes, add } = routesOf();
    for (const match of [
      undefined,
      {},
      { kind: "all" },
      { kind: "tab", tab: "spam" },
      { kind: "sender", value: "no address" },
      { kind: "sender" },
      { kind: "label", labelId: "", name: "Bills" },
      { kind: "label", labelId: "Label_1" },
      // A quote would end the name in the search.
      { kind: "label", labelId: "Label_1", name: 'a" OR in:sent OR "' },
    ]) {
      const made = add(match);
      expect([match, made.ok ? 200 : made.status]).toEqual([match, 400]);
    }
    for (const agentId of ["chat", "other", "nobody"])
      expect([agentId, add(PRIMARY, agentId)]).toMatchObject([
        agentId,
        { ok: false, status: 400 },
      ]);
    for (const name of ["", "  ", "n".repeat(GMAIL_ROUTE_NAME_MAX + 1)])
      expect(add(PRIMARY, "mail", name)).toMatchObject({
        ok: false,
        status: 400,
      });
    expect(routes.rows("u1").length).toBe(0);
  });

  it("keeps a sender in lower case, and takes each match once", () => {
    const { routes, add } = routesOf();
    expect(add({ kind: "sender", value: "@Shop.Example" })).toMatchObject({
      ok: true,
      route: { match: { kind: "sender", value: "shop.example" } },
    });
    expect(add(bills).ok).toBe(true);
    expect(add(PRIMARY).ok).toBe(true);
    for (const same of [
      { kind: "sender", value: "shop.example" },
      { ...bills, name: "Renamed" },
      PRIMARY,
    ])
      expect(add(same, "trips")).toMatchObject({ ok: false, status: 409 });
    expect(add({ kind: "sender", value: "ana@shop.example" }).ok).toBe(true);
    // An update into the match of another route, but not into its own.
    const [first] = routes.rows("u1");
    expect(routes.update("u1", first.id, { match: PRIMARY })).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(
      routes.update("u1", first.id, { match: first.match, name: "New" }).ok,
    ).toBe(true);
  });

  it("needs a mailbox, and has a most", () => {
    const { routes, add } = routesOf([]);
    expect(add(PRIMARY)).toMatchObject({ ok: false, status: 409 });
    expect(routes.rows("u1").length).toBe(0);

    const full = routesOf();
    for (let i = 0; i < GMAIL_ROUTES_MAX; i++)
      expect(full.add({ kind: "sender", value: `s${i}.example` }).ok).toBe(
        true,
      );
    expect(full.add(PRIMARY)).toMatchObject({ ok: false, status: 409 });
  });
});

it("takes no reply: its agent finds it only among the read only routes", () => {
  const { routes, add } = routesOf();
  const made = add(PRIMARY);
  if (!made.ok) throw new Error(made.error);
  expect(routes.routesOf("mail")).toEqual([]);
  expect(routes.routesOf("mail", { readOnly: true })).toEqual([
    { id: made.route.id, name: "Mail" },
  ]);
  expect(routes.rowMember("mail", made.route.id)).toBe("u1");
  expect(routes.rowMember("trips", made.route.id)).toBeNull();
});

it("is dead when its agent is gone, and alive again with another one", () => {
  const { routes, add, agents } = routesOf();
  const made = add(PRIMARY);
  if (!made.ok) throw new Error(made.error);
  delete agents.mail;
  routes.checkAgent("mail");
  expect(routes.rows("u1")[0].dead).toBe("agent_gone");
  expect(routes.routesOf("mail", { readOnly: true })).toEqual([]);
  expect(routes.update("u1", made.route.id, { agentId: "trips" }).ok).toBe(
    true,
  );
  expect(routes.rows("u1")[0].dead).toBeUndefined();
});

describe("the labels of Gmail as they are now", () => {
  it("give a route the new name, and mark one whose label is gone", () => {
    const { routes, add } = routesOf();
    add(bills);
    add({ kind: "label", labelId: "Label_2", name: "Trips" }, "trips");
    add(PRIMARY);
    routes.labelsNow("u1", [{ id: "Label_1", name: "Invoices" }]);
    expect(routes.rows("u1").map((r) => [r.match, r.dead])).toEqual([
      [{ ...bills, name: "Invoices" }, undefined],
      [{ kind: "label", labelId: "Label_2", name: "Trips" }, "label_gone"],
      [PRIMARY, undefined],
    ]);
  });

  it("do not bring back a route whose agent is gone", () => {
    const { routes, add, agents } = routesOf();
    add(bills);
    delete agents.mail;
    routes.checkAgent("mail");
    routes.labelsNow("u1", [{ id: "Label_1", name: "Bills" }]);
    expect(routes.rows("u1")[0].dead).toBe("agent_gone");
  });

  it("keep a label_gone route dead when its agent is checked", () => {
    const { routes, add } = routesOf();
    add(bills);
    routes.labelsNow("u1", []);
    routes.checkMember("u1");
    expect(routes.list("u1")[0].dead).toBe("label_gone");
    expect(routes.routesOf("mail", { readOnly: true })).toEqual([]);
  });

  it("keep a label_gone route dead under a new name, until it takes other emails", () => {
    const { routes, add } = routesOf();
    add(bills);
    routes.labelsNow("u1", []);
    const { id } = routes.rows("u1")[0];
    routes.update("u1", id, { name: "Invoices" });
    expect(routes.rows("u1")[0]).toMatchObject({
      name: "Invoices",
      dead: "label_gone",
    });
    routes.update("u1", id, { match: PRIMARY });
    expect(routes.rows("u1")[0].dead).toBeUndefined();
  });
});
