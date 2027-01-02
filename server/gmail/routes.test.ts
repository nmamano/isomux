// The rules of a Gmail route that the other apps' routes do not have: what it
// matches, that it takes no reply, and what a label of Gmail does to it. The
// check of its agent is theirs (server/telegram/routes.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  GMAIL_PASS_TO_MAX,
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

// Task 1afcdfba, part 3.
describe("the agents that a route may pass an email to", () => {
  const withList = (...passTo: string[]) => {
    const bench = routesOf();
    bench.agents.bank = { userId: "u1", access: "standard" };
    const made = bench.routes.create("u1", {
      name: "Mail",
      agentId: "mail",
      match: PRIMARY,
      passTo,
    });
    if (!made.ok) throw new Error(made.error);
    const { id } = made.route;
    const stored = () => bench.routes.rows("u1")[0];
    const update = (req: Parameters<typeof bench.routes.update>[2]) =>
      bench.routes.update("u1", id, req);
    return { ...bench, id, stored, update };
  };

  it("are kept as given, until null or an empty list clears them", () => {
    const { stored, update } = withList("trips", "bank");
    expect(stored().passTo).toEqual(["trips", "bank"]);
    expect(update({ name: "Inbox" }).ok).toBe(true);
    expect(stored().passTo).toEqual(["trips", "bank"]);
    for (const none of [null, []]) {
      expect(update({ passTo: ["bank"] }).ok).toBe(true);
      expect(stored().passTo).toEqual(["bank"]);
      expect(update({ passTo: none }).ok).toBe(true);
      expect("passTo" in stored()).toBe(false);
    }
    expect("passTo" in withList().stored()).toBe(false);
  });

  it("are refused when the member may not route to one, and for a list that is none", () => {
    const { agents, routes, stored, update } = withList("trips");
    const many = Array.from({ length: GMAIL_PASS_TO_MAX + 1 }, (_, i) => {
      agents[`a${i}`] = { userId: "u1", access: "office" };
      return `a${i}`;
    });
    for (const passTo of [
      ["nobody"],
      ["other"],
      ["chat"],
      ["trips", "other"],
      // The route's own agent, and one twice.
      ["mail"],
      ["trips", "trips"],
      many,
      "trips",
      { 0: "trips" },
      [5],
      [null],
    ]) {
      const req = { passTo: passTo as string[] };
      expect([passTo, update(req)]).toMatchObject([
        passTo,
        { ok: false, status: 400 },
      ]);
      expect([
        passTo,
        routes.create("u1", {
          name: "B",
          agentId: "mail",
          match: bills,
          ...req,
        }),
      ]).toMatchObject([passTo, { ok: false, status: 400 }]);
    }
    expect(stored().passTo).toEqual(["trips"]);
    expect(routes.rows("u1").length).toBe(1);
    expect(update({ passTo: many.slice(1) }).ok).toBe(true);
  });

  it("never have the route's own agent: an update that makes a listed one the agent takes it off the list", () => {
    const { stored, update } = withList("trips", "bank");
    expect(update({ agentId: "trips" })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(stored()).toMatchObject({
      agentId: "mail",
      passTo: ["trips", "bank"],
    });
    expect(update({ agentId: "trips", passTo: ["bank"] }).ok).toBe(true);
    expect(stored()).toMatchObject({ agentId: "trips", passTo: ["bank"] });
  });

  it("stay on the list with a problem, which the member reads and can take off; the route works on", () => {
    const { agents, boot, routes, stored, update } = withList("trips", "bank");
    const { trips } = agents;
    const now = () => routes.passToNow("u1", stored());
    expect(now()).toEqual([
      { agentId: "trips", name: "trips" },
      { agentId: "bank", name: "bank" },
    ]);
    expect("passToProblems" in routes.list("u1")[0]).toBe(false);

    for (const [problem, as] of [
      ["agent_not_yours", { ...trips, userId: "u2" }],
      ["agent_chat_only", { ...trips, access: "chat" as const }],
      ["agent_gone", null],
    ] as const) {
      if (as) agents.trips = as;
      else delete agents.trips;
      expect(routes.passToProblem("u1", "trips")).toBe(problem);
      const [listed] = routes.list("u1");
      expect(listed.passToProblems).toEqual({ trips: problem });
      expect([listed.dead, listed.passTo]).toEqual([
        undefined,
        ["trips", "bank"],
      ]);
      expect(now()).toEqual([{ agentId: "bank", name: "bank" }]);
      // Told, never stored: a stored one would outlive the problem.
      expect("passToProblems" in stored()).toBe(false);
    }
    // While the boot restores the agents, each one seems gone.
    boot.restoring = true;
    expect("passToProblems" in routes.list("u1")[0]).toBe(false);
    boot.restoring = false;
    // It is no reason to refuse another change, also with the list as it is.
    expect(update({ name: "Inbox" }).ok).toBe(true);
    expect(update({ passTo: ["bank", "trips"] }).ok).toBe(true);
    agents.trips = trips;
    expect(now().map((a) => a.agentId)).toEqual(["bank", "trips"]);
    // Taken off, it is a new one again.
    delete agents.trips;
    expect(update({ passTo: ["bank"] }).ok).toBe(true);
    expect(update({ passTo: ["bank", "trips"] })).toMatchObject({
      ok: false,
      status: 400,
    });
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
