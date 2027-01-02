// The reply route's dispatch by app (task 7fd44c30, slice 2): a route that is
// not the caller's is the same 404 in either app, before any field check; a
// WhatsApp row refuses Discord's fields; each app gets its own replies and
// its own drafts' answers. The apps are fakes that record their calls; what
// each app does is in server/whatsapp/replies.test.ts and
// server/discord/replies.test.ts.

import { describe, expect, it } from "bun:test";
import type { AskEntry } from "../../shared/types.ts";
import {
  createMessagingReplies,
  type MessagingAppChanges,
  type MessagingAppReplies,
  type MessagingReadOutcome,
  type MessagingReplyBody,
} from "./replies.ts";

function fakeApp(
  name: string,
  calls: string[],
): MessagingAppReplies & MessagingAppChanges {
  return {
    reply: async (agentId, routeId, body: MessagingReplyBody) => {
      calls.push(`${name}.reply ${agentId} ${routeId} ${JSON.stringify(body)}`);
      return { ok: true, sent: true };
    },
    change: async (agentId, routeId, change) => {
      calls.push(
        `${name}.change ${agentId} ${routeId} ${JSON.stringify(change)}`,
      );
      return { ok: true, status: "edited", messageId: change.messageId };
    },
    answer: async (entry) => {
      calls.push(`${name}.answer ${entry.id}`);
      return { kind: "deliver", outcome: "replied", text: name };
    },
  };
}

function harness() {
  const calls: string[] = [];
  // Routes by caller: agent-a owns d_1 (Discord), r_1 (WhatsApp) and t_1
  // (Telegram).
  const own: Record<string, "whatsapp" | "discord" | "telegram" | "gmail"> = {
    "agent-a d_1": "discord",
    "agent-a r_1": "whatsapp",
    "agent-a t_1": "telegram",
    "agent-a g_1": "gmail",
  };
  const replies = createMessagingReplies({
    whatsapp: {
      ...fakeApp("whatsapp", calls),
      read: (agentId, routeId, limit): MessagingReadOutcome => {
        calls.push(`whatsapp.read ${agentId} ${routeId} ${String(limit)}`);
        return { ok: true, messages: [] };
      },
    },
    discord: fakeApp("discord", calls),
    telegram: fakeApp("telegram", calls),
    gmail: {
      reply: fakeApp("gmail", calls).reply,
      answer: fakeApp("gmail", calls).answer,
      passOn: async (agentId, routeId, body) => {
        calls.push(
          `gmail.passOn ${agentId} ${routeId} ${JSON.stringify(body)}`,
        );
        return { ok: true, agentName: "Trips" };
      },
    },
    routeApp: (agentId, routeId) => {
      calls.push(`routeApp ${agentId} ${routeId}`);
      return own[`${agentId} ${routeId}`] ?? null;
    },
    routesOf: {
      gmail: (agentId) => {
        calls.push(`gmail.routesOf ${agentId}`);
        return agentId === "agent-a" ? [{ id: "g_1", name: "Primary" }] : [];
      },
      whatsapp: (agentId) => {
        calls.push(`whatsapp.routesOf ${agentId}`);
        return agentId === "agent-a"
          ? [
              { id: "r_1", name: "Mom" },
              { id: "r_2", name: "Family" },
            ]
          : [];
      },
      discord: (agentId) => {
        calls.push(`discord.routesOf ${agentId}`);
        return agentId === "agent-a" ? [{ id: "d_1", name: "general" }] : [];
      },
      telegram: (agentId) => {
        calls.push(`telegram.routesOf ${agentId}`);
        return agentId === "agent-a"
          ? [{ id: "t_1", name: "reading room" }]
          : [];
      },
    },
  });
  return { calls, replies };
}

const entry = (app: string): AskEntry =>
  ({
    id: `ask-${app}`,
    agentId: "agent-a",
    memberUserId: "u-alice",
    prompt: "draft",
    messaging: { app, routeId: "x", text: "hi" },
  }) as AskEntry;

describe("messaging replies: the dispatch", () => {
  it("a route that is not the caller's is one 404 for every agent and body, and no app is asked", async () => {
    const { calls, replies } = harness();
    const results = [];
    for (const [agentId, routeId, body] of [
      ["agent-a", "d_9", { text: "hi" }],
      ["agent-b", "d_1", { text: "hi" }],
      ["agent-b", "r_1", { text: 5, channelId: "x" }],
      ["agent-b", "r_1", { text: "hi", channelId: "1300000000000000002" }],
    ] as const)
      results.push(await replies.reply(agentId, routeId, body));
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0]).toMatchObject({
      ok: false,
      status: 404,
      code: "not_found",
    });
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual([]);
  });

  // Task bf6e1771.
  it("a change goes to the route's app as sent; a WhatsApp route has none, and a route that is not the caller's is the 404 first", async () => {
    const { calls, replies } = harness();
    const change = { kind: "edit", messageId: "5", text: "x" } as const;
    const outcomeOf = async (agentId: string, routeId: string) => {
      const r = await replies.change(agentId, routeId, change);
      return r.ok ? "ok" : `${r.status} ${r.code}`;
    };
    expect(await outcomeOf("agent-a", "d_1")).toBe("ok");
    expect(await outcomeOf("agent-a", "t_1")).toBe("ok");
    expect(await outcomeOf("agent-a", "r_1")).toBe(
      "400 messaging_edit_unsupported",
    );
    expect(await outcomeOf("agent-b", "r_1")).toBe("404 not_found");
    expect(await outcomeOf("agent-b", "d_1")).toBe("404 not_found");
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual([
      `discord.change agent-a d_1 ${JSON.stringify(change)}`,
      `telegram.change agent-a t_1 ${JSON.stringify(change)}`,
    ]);
  });

  // Task 1afcdfba, part 3.
  it("a pass-on goes to Gmail as sent; another app has none, and a route that is not the caller's is the 404 first", async () => {
    const { calls, replies } = harness();
    const body = { messageId: "19b1", agentId: 5 };
    expect(await replies.passOn("agent-a", "g_1", body)).toEqual({
      ok: true,
      agentName: "Trips",
    });
    for (const [agentId, routeId, status, code] of [
      ["agent-a", "d_1", 400, "messaging_pass_on_unsupported"],
      ["agent-a", "r_1", 400, "messaging_pass_on_unsupported"],
      ["agent-a", "t_1", 400, "messaging_pass_on_unsupported"],
      ["agent-b", "g_1", 404, "not_found"],
      ["agent-b", "d_1", 404, "not_found"],
    ] as const)
      expect([
        agentId,
        routeId,
        await replies.passOn(agentId, routeId, body),
      ]).toMatchObject([agentId, routeId, { ok: false, status, code }]);
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual([
      `gmail.passOn agent-a g_1 ${JSON.stringify(body)}`,
    ]);
  });

  it("each app gets its own route's replies with the body as sent", async () => {
    const { calls, replies } = harness();
    const discordBody = {
      text: "hi",
      channelId: "1300000000000000002",
      replyTo: "1700000000000000001",
    };
    expect((await replies.reply("agent-a", "d_1", discordBody)).ok).toBe(true);
    expect((await replies.reply("agent-a", "r_1", { text: "yo" })).ok).toBe(
      true,
    );
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual([
      `discord.reply agent-a d_1 ${JSON.stringify(discordBody)}`,
      `whatsapp.reply agent-a r_1 ${JSON.stringify({ text: "yo" })}`,
    ]);
  });

  // Task 1afcdfba. Gmail checks every field itself.
  it("a Gmail route's reply goes to Gmail as sent; an email that went out has no edit and no delete", async () => {
    const { calls, replies } = harness();
    for (const body of [
      { text: "hi", replyTo: "19b1" },
      { text: 5, channelId: "x", files: "a" },
    ])
      expect((await replies.reply("agent-a", "g_1", body)).ok).toBe(true);
    const asked = calls.filter((c) => !c.startsWith("routeApp"));
    expect(asked).toEqual([
      `gmail.reply agent-a g_1 ${JSON.stringify({ text: "hi", replyTo: "19b1" })}`,
      `gmail.reply agent-a g_1 ${JSON.stringify({ text: 5, channelId: "x", files: "a" })}`,
    ]);
    for (const change of [
      { kind: "edit", messageId: "19b1", text: "x" },
      { kind: "delete", messageId: "19b1" },
    ] as const)
      expect(await replies.change("agent-a", "g_1", change)).toMatchObject({
        ok: false,
        status: 409,
      });
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual(asked);
  });

  it("a WhatsApp row with a channelId or a replyTo is 400 and WhatsApp is not asked", async () => {
    const { calls, replies } = harness();
    for (const body of [
      { text: "hi", channelId: "1300000000000000002" },
      { text: "hi", replyTo: "1700000000000000001" },
    ]) {
      const r = await replies.reply("agent-a", "r_1", body);
      expect({ body, status: r.ok ? 200 : r.status }).toEqual({
        body,
        status: 400,
      });
    }
    expect(calls.filter((c) => c.startsWith("whatsapp"))).toEqual([]);
  });

  // Task 7ba3ea5d: every app takes files and checks them itself, so the
  // routing passes the field as sent, whatever it holds.
  it("each app gets its route's files as sent, a list or not, and checks them itself", async () => {
    const { calls, replies } = harness();
    const bodies = [
      { text: "hi", files: ["shot.png", "notes.txt"] },
      { text: "hi", files: "shot.png" },
      { text: "hi", files: [] },
    ];
    for (const routeId of ["r_1", "t_1", "d_1"])
      for (const body of bodies)
        expect((await replies.reply("agent-a", routeId, body)).ok).toBe(true);
    const app = { r_1: "whatsapp", t_1: "telegram", d_1: "discord" };
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual(
      (["r_1", "t_1", "d_1"] as const).flatMap((routeId) =>
        bodies.map(
          (body) =>
            `${app[routeId]}.reply agent-a ${routeId} ${JSON.stringify(body)}`,
        ),
      ),
    );
  });

  it("a draft's answer goes to its own app; a draft of an app this release does not know never reaches Discord", async () => {
    const { calls, replies } = harness();
    expect(
      await replies.answer(
        entry("discord"),
        {
          dismissed: false,
          text: "Send",
        },
        () => {},
      ),
    ).toMatchObject({ text: "discord" });
    expect(
      await replies.answer(
        entry("whatsapp"),
        {
          dismissed: false,
          text: "Send",
        },
        () => {},
      ),
    ).toMatchObject({ text: "whatsapp" });
    expect(
      await replies.answer(
        entry("telegram"),
        { dismissed: false, text: "Send" },
        () => {},
      ),
    ).toMatchObject({ text: "telegram" });
    expect(
      await replies.answer(
        entry("gmail"),
        { dismissed: false, text: "Send" },
        () => {},
      ),
    ).toMatchObject({ text: "gmail" });
    // An app this release does not know still goes to WhatsApp, which answers
    // messaging_app_unknown rather than the office guessing.
    await replies.answer(
      entry("carrier-pigeon"),
      { dismissed: false, text: "Send" },
      () => {},
    );
    expect(calls.filter((c) => c.includes(".answer"))).toEqual([
      "discord.answer ask-discord",
      "whatsapp.answer ask-whatsapp",
      "telegram.answer ask-telegram",
      "gmail.answer ask-gmail",
      "whatsapp.answer ask-carrier-pigeon",
    ]);
  });
});

// An agent reads its route (task 682fd65a): WhatsApp only.
describe("messaging replies: read", () => {
  it("a route that is not the caller's is the reply's 404, and no app is asked", async () => {
    const { calls, replies } = harness();
    const reply404 = await replies.reply("agent-b", "r_1", { text: "hi" });
    for (const [agentId, routeId] of [
      ["agent-b", "r_1"],
      ["agent-b", "d_1"],
      ["agent-a", "r_9"],
    ])
      expect({
        agentId,
        routeId,
        r: replies.read(agentId, routeId, "5"),
      }).toEqual({ agentId, routeId, r: reply404 as never });
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual([]);
  });

  it("a WhatsApp row is read with the limit as given; a Discord route is 400 and Discord is not asked", () => {
    const { calls, replies } = harness();
    expect(replies.read("agent-a", "r_1", "7")).toEqual({
      ok: true,
      messages: [],
    });
    replies.read("agent-a", "r_1", undefined);
    const discord = replies.read("agent-a", "d_1", "7");
    expect(discord.ok === false && [discord.status, discord.code]).toEqual([
      400,
      "messaging_read_unsupported",
    ]);
    expect(calls.filter((c) => !c.startsWith("routeApp"))).toEqual([
      "whatsapp.read agent-a r_1 7",
      "whatsapp.read agent-a r_1 undefined",
    ]);
  });
});

// An agent lists its own routes (task 682fd65a).
describe("messaging replies: routes", () => {
  it("each app's routes to the agent, WhatsApp first, tagged with the app; none is an empty list", () => {
    const { calls, replies } = harness();
    expect(replies.routes("agent-a")).toEqual([
      { id: "r_1", app: "whatsapp", name: "Mom" },
      { id: "r_2", app: "whatsapp", name: "Family" },
      { id: "d_1", app: "discord", name: "general" },
      { id: "t_1", app: "telegram", name: "reading room" },
      { id: "g_1", app: "gmail", name: "Primary" },
    ]);
    expect(replies.routes("agent-b")).toEqual([]);
    expect(calls).toEqual([
      "whatsapp.routesOf agent-a",
      "discord.routesOf agent-a",
      "telegram.routesOf agent-a",
      "gmail.routesOf agent-a",
      "whatsapp.routesOf agent-b",
      "discord.routesOf agent-b",
      "telegram.routesOf agent-b",
      "gmail.routesOf agent-b",
    ]);
  });
});
