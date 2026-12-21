// A computer prompt card (task 1557fc23, server/computer-prompts.ts) is
// answered only through asks.computerAnswer: every other ask route that
// writes refuses it, as the member, the agent or an app, and the card stays
// as it was with nothing sent to the agent. Shared rig:
// server/test-support/ask-routes-fixture.ts.

import { describe, expect, it } from "bun:test";
import { createComputerPrompts } from "../../computer-prompts.ts";
import { askHandlers } from "./asks.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import { member, rig } from "../../test-support/ask-routes-fixture.ts";
import {
  agentCapabilities,
  apiCapabilities,
  appCapabilities,
} from "../../policy/capabilities.ts";

const agentIdentity: Identity = {
  scope: "agent",
  userId: "u1",
  agentId: "a1",
  role: "member",
  capabilities: agentCapabilities(false),
};
const appIdentity: Identity = {
  scope: "app",
  userId: "u1",
  role: "member",
  appName: "one",
  capabilities: appCapabilities(null),
};
const tokenIdentity: Identity = {
  scope: "api",
  userId: "u1",
  apiTokenId: "t1",
  role: "member",
  capabilities: apiCapabilities(),
};

function cardRig() {
  // The agent takes each message at once: a writer that lets the card
  // through ends on the assertion, not on a delivery held forever.
  const delivered: string[] = [];
  const t = rig({
    deliver: (_identity, _entry, text) => {
      delivered.push(text);
      return Promise.resolve({ ok: true });
    },
  });
  const sent: unknown[][] = [];
  const prompts = createComputerPrompts({
    asks: t.store,
    agent: (id) =>
      id === "a1" ? { name: "Helper", managerUserId: "u1" } : null,
    memberName: () => "pat",
    sendAnswer: (...args) => {
      sent.push(args);
      return true;
    },
    notify: () => {},
  });
  prompts.opened(
    { member: "u1", computerId: "c1", computerName: "Laptop" },
    {
      kind: "prompt",
      id: "p1",
      agent: { id: "a1", name: "Helper" },
      app: { name: "Calculator", whole: false },
    },
  );
  const card = t.store.listAll().find((e) => e.computer !== undefined);
  if (!card) throw new Error("no card opened");
  const handlers = askHandlers({ ...t.deps, computerPrompts: prompts });
  const call = (
    opId: string,
    identity: Identity,
    params: Record<string, string>,
    body: unknown,
  ) =>
    t.outcome(
      handlers[opId]({
        identity,
        params,
        body,
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      } satisfies RouteHandlerContext),
    );
  return { ...t, delivered, card, sent, prompts, call, handlers };
}

// Every ask route that changes, answers, runs or closes an ask, as its
// caller calls it.
const WRITERS: Array<
  [string, Identity, "member" | "agent" | "app", Record<string, unknown>]
> = [
  ["asks.reply", member, "member", { text: "Yes" }],
  ["asks.reply", member, "member", { text: "Yes", automate: "" }],
  ["asks.dismiss", member, "member", {}],
  ["asks.postpone", member, "member", { text: "Monday" }],
  ["asks.rewrite", member, "member", { text: "Say which" }],
  ["asks.simplify", member, "member", {}],
  ["asks.simplifyUndo", member, "member", {}],
  ["asks.setPriority", member, "member", { priority: "P1" }],
  ["asks.runAction", member, "member", {}],
  ["asks.runCommand", member, "member", { command: "ls" }],
  ["agents.editAsk", agentIdentity, "agent", { text: "Allow it?" }],
  ["agents.editAsk", agentIdentity, "agent", { priority: "P0" }],
  ["agents.deleteAsk", agentIdentity, "agent", {}],
  ["asks.appEdit", appIdentity, "app", { text: "Allow it?" }],
  ["asks.appDelete", appIdentity, "app", {}],
];

describe("a computer prompt card and the other ask routes (task 1557fc23)", () => {
  it("every other ask writer refuses the card: nothing sent, the card unchanged", async () => {
    for (const [opId, identity, caller, body] of WRITERS) {
      const t = cardRig();
      const before = structuredClone(t.store.get(t.card.id));
      const params: Record<string, string> =
        caller === "agent"
          ? { id: "a1", askId: t.card.id }
          : { askId: t.card.id };
      const got = await t.call(opId, identity, params, {
        ...body,
        updatedAt: t.card.updatedAt,
      });
      const row = { opId, body };
      // An app never reaches an ask it did not open; the member and the
      // agent hear that the card is answered only on its own route.
      if (caller === "app")
        expect({ row, refused: !got.startsWith("json") }).toEqual({
          row,
          refused: true,
        });
      else expect({ row, got }).toEqual({ row, got: "409 computer_prompt" });
      expect({ row, after: t.store.get(t.card.id) }).toEqual({
        row,
        after: before,
      });
      expect({ row, delivered: t.delivered }).toEqual({ row, delivered: [] });
      expect({ row, sent: t.sent }).toEqual({ row, sent: [] });
    }
  });

  it("the answer route sends the member's answer, and refuses an API token, an agent and an app", async () => {
    for (const identity of [tokenIdentity, agentIdentity, appIdentity]) {
      const t = cardRig();
      const got = await t.call(
        "asks.computerAnswer",
        identity,
        { askId: t.card.id },
        { answer: "always", updatedAt: t.card.updatedAt },
      );
      expect({ scope: identity.scope, refused: got.startsWith("4") }).toEqual({
        scope: identity.scope,
        refused: true,
      });
      expect({ scope: identity.scope, sent: t.sent }).toEqual({
        scope: identity.scope,
        sent: [],
      });
    }
    const t = cardRig();
    expect(
      await t.call(
        "asks.computerAnswer",
        member,
        { askId: t.card.id },
        { answer: "always", updatedAt: t.card.updatedAt },
      ),
    ).toBe("json 202");
    expect(t.sent).toEqual([["u1", "c1", "p1", "always"]]);
  });
});
