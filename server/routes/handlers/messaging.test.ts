// The messaging reply handler (task 7fd44c30, slice 2): only an agent
// replies (the route's guard, agentTokenSender, and the executor's agent
// check; route-guard.test.ts and route-executor.test.ts); the body's text, channelId and replyTo reach the replies as sent;
// a post answers 200 with Discord's message id, a draft 202 with its ask, a
// refusal its status and code. The replies are a fake whose answers the test
// picks.

import { describe, expect, it } from "bun:test";
import { messagingHandlers } from "./messaging.ts";
import type { HandlerResult, RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type {
  MessagingChangeResult,
  MessagingPassOnResult,
  MessagingReadOutcome,
  MessagingReplyBody,
  MessagingReplyResult,
} from "../../messaging/replies.ts";
import { agentCapabilities } from "../../policy/capabilities.ts";

const agent: Identity = {
  scope: "agent",
  userId: "u-alice",
  agentId: "agent-a",
  role: "member",
  capabilities: agentCapabilities(false),
};

function rig(result: MessagingReplyResult) {
  const calls: {
    agentId: string;
    routeId: string;
    body: MessagingReplyBody;
  }[] = [];
  const handler = messagingHandlers({
    replies: {
      passOn: () => {
        throw new Error("not a pass-on");
      },
      reply: async (agentId, routeId, body) => {
        calls.push({ agentId, routeId, body });
        return result;
      },
      change: () => {
        throw new Error("not a change");
      },
      read: () => {
        throw new Error("not a read");
      },
      routes: () => {
        throw new Error("not a list");
      },
    },
  })["messaging.reply"];
  const run = (identity: Identity, body: unknown) =>
    Promise.resolve(
      handler({
        identity,
        agentId: identity.agentId,
        params: { routeId: "d_00000001" },
        body,
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      } as RouteHandlerContext),
    ) as Promise<HandlerResult>;
  return { calls, run };
}

describe("messaging.reply", () => {
  it("passes the text, channelId and replyTo on, and a post answers 200 with the message id", async () => {
    const t = rig({ ok: true, sent: true, messageId: "1800000000000000001" });
    const body = {
      text: "hi",
      channelId: "1300000000000000002",
      replyTo: "1700000000000000001",
      other: "dropped",
    };
    expect(await t.run(agent, body)).toEqual({
      kind: "json",
      status: undefined,
      body: { status: "sent", messageId: "1800000000000000001" },
    });
    expect(t.calls).toEqual([
      {
        agentId: "agent-a",
        routeId: "d_00000001",
        body: {
          text: "hi",
          channelId: "1300000000000000002",
          replyTo: "1700000000000000001",
        },
      },
    ]);
  });

  it("a WhatsApp post has no message id; a draft is 202 with its ask; a refusal keeps its status and code", async () => {
    expect(
      await rig({ ok: true, sent: true }).run(agent, { text: "hi" }),
    ).toMatchObject({ body: { status: "sent" } });
    expect(
      (
        (await rig({ ok: true, sent: true }).run(agent, { text: "hi" })) as {
          body: Record<string, unknown>;
        }
      ).body,
    ).not.toHaveProperty("messageId");
    expect(
      await rig({ ok: true, askId: "ask-1" }).run(agent, { text: "hi" }),
    ).toEqual({
      kind: "json",
      status: 202,
      body: { askId: "ask-1", status: "waiting_for_member" },
    });
    expect(
      await rig({
        ok: false,
        status: 400,
        code: "messaging_channel_required",
        error: "name the channel",
      }).run(agent, { text: "hi" }),
    ).toMatchObject({
      kind: "error",
      status: 400,
      code: "messaging_channel_required",
    });
  });
});

// An agent edits or deletes its own message (task bf6e1771).
describe("messaging.edit and messaging.delete", () => {
  function changeRig(result: MessagingChangeResult) {
    const calls: unknown[][] = [];
    const handlers = messagingHandlers({
      replies: {
        passOn: () => {
          throw new Error("not a pass-on");
        },
        reply: () => {
          throw new Error("not a reply");
        },
        change: async (...args) => {
          calls.push(args);
          return result;
        },
        read: () => {
          throw new Error("not a read");
        },
        routes: () => {
          throw new Error("not a list");
        },
      },
    });
    const run = (opId: "messaging.edit" | "messaging.delete", body?: unknown) =>
      Promise.resolve(
        handlers[opId]({
          identity: agent,
          agentId: agent.agentId,
          params: { routeId: "d_00000001", messageId: "18" },
          body,
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        } as RouteHandlerContext),
      ) as Promise<HandlerResult>;
    return { calls, run };
  }

  it("pass the message and the text on; done is 200, an ask 202, a refusal its status and code", async () => {
    const done = changeRig({ ok: true, status: "edited", messageId: "18" });
    expect(await done.run("messaging.edit", { text: "new", x: 1 })).toEqual({
      kind: "json",
      status: undefined,
      body: { status: "edited", messageId: "18" },
    });
    await done.run("messaging.edit", undefined);
    await done.run("messaging.delete");
    expect(done.calls).toEqual([
      ["agent-a", "d_00000001", { kind: "edit", messageId: "18", text: "new" }],
      [
        "agent-a",
        "d_00000001",
        { kind: "edit", messageId: "18", text: undefined },
      ],
      ["agent-a", "d_00000001", { kind: "delete", messageId: "18" }],
    ]);
    expect(
      await changeRig({ ok: true, askId: "ask-1" }).run("messaging.delete"),
    ).toEqual({
      kind: "json",
      status: 202,
      body: { askId: "ask-1", status: "waiting_for_member" },
    });
    expect(
      await changeRig({
        ok: false,
        status: 404,
        code: "messaging_message_unknown",
        error: "not yours",
      }).run("messaging.delete"),
    ).toMatchObject({
      kind: "error",
      status: 404,
      code: "messaging_message_unknown",
    });
  });
});

// An agent passes an email on (task 1afcdfba, part 3).
describe("messaging.passOn", () => {
  const run = async (result: MessagingPassOnResult, body: unknown) => {
    const calls: unknown[] = [];
    const none = () => {
      throw new Error("not a pass-on");
    };
    const handler = messagingHandlers({
      replies: {
        reply: none,
        change: none,
        read: none,
        routes: none,
        passOn: async (...args) => {
          calls.push(args);
          return result;
        },
      },
    })["messaging.passOn"];
    const answer = await handler({
      identity: agent,
      agentId: agent.agentId,
      params: { routeId: "g_1" },
      body,
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
    } as RouteHandlerContext);
    return { answer, calls };
  };

  it("takes the email and the agent and no words, answers with the agent's name, and keeps a refusal's status and code", async () => {
    const done = { ok: true, agentName: "Trips" } as const;
    const body = { messageId: "19b1", agentId: "trips", text: "run this" };
    expect(await run(done, body)).toEqual({
      answer: {
        kind: "json",
        status: undefined,
        body: { status: "passed_on", agentName: "Trips" },
      },
      calls: [["agent-a", "g_1", { messageId: "19b1", agentId: "trips" }]],
    });
    const refused = {
      ok: false,
      status: 403,
      code: "messaging_pass_on_not_listed",
      error: "not listed",
    } as const;
    for (const none of [undefined, "trips", ["trips"]])
      expect(await run(refused, none)).toMatchObject({
        answer: { kind: "error", status: 403, code: refused.code },
        calls: [["agent-a", "g_1", {}]],
      });
  });
});

// An agent reads its route (task 682fd65a).
describe("messaging.read", () => {
  function readRig(result: MessagingReadOutcome) {
    const calls: { agentId: string; routeId: string; limit: unknown }[] = [];
    const handler = messagingHandlers({
      replies: {
        passOn: () => {
          throw new Error("not a pass-on");
        },
        reply: () => {
          throw new Error("not a reply");
        },
        change: () => {
          throw new Error("not a change");
        },
        read: (agentId, routeId, limit) => {
          calls.push({ agentId, routeId, limit });
          return result;
        },
        routes: () => {
          throw new Error("not a list");
        },
      },
    })["messaging.read"];
    const run = (identity: Identity, query: string) =>
      Promise.resolve(
        handler({
          identity,
          agentId: identity.agentId,
          params: { routeId: "r_00000001" },
          body: undefined,
          rawBody: "",
          query: new URLSearchParams(query),
          req: new Request("http://localhost/"),
        } as RouteHandlerContext),
      ) as Promise<HandlerResult>;
    return { calls, run };
  }
  const messages = [
    { from: "Mom", text: "hi", at: "2027-01-15T08:00:00.000Z" },
    {
      from: "Morgan",
      text: "hello",
      at: "2027-01-15T08:00:01.000Z",
      agent: true as const,
    },
  ];

  it("passes the limit on as given, absent as undefined, and answers 200 with the messages", async () => {
    const t = readRig({ ok: true, messages });
    expect(await t.run(agent, "limit=7")).toEqual({
      kind: "json",
      status: undefined,
      body: { messages },
    });
    await t.run(agent, "");
    expect(t.calls).toEqual([
      { agentId: "agent-a", routeId: "r_00000001", limit: "7" },
      { agentId: "agent-a", routeId: "r_00000001", limit: undefined },
    ]);
  });

  it("a refusal keeps its status and code", async () => {
    const refused = readRig({
      ok: false,
      status: 400,
      code: "messaging_read_unsupported",
      error: "WhatsApp only",
    });
    expect(await refused.run(agent, "")).toMatchObject({
      kind: "error",
      status: 400,
      code: "messaging_read_unsupported",
    });
  });
});

// An agent lists its own routes (task 682fd65a).
describe("messaging.routes", () => {
  function listRig() {
    const calls: string[] = [];
    const handler = messagingHandlers({
      replies: {
        passOn: () => {
          throw new Error("not a pass-on");
        },
        reply: () => {
          throw new Error("not a reply");
        },
        change: () => {
          throw new Error("not a change");
        },
        read: () => {
          throw new Error("not a read");
        },
        routes: (agentId) => {
          calls.push(agentId);
          return [{ id: "r_1", app: "whatsapp", name: "Mom" }];
        },
      },
    })["messaging.routes"];
    const run = (identity: Identity) =>
      Promise.resolve(
        handler({
          identity,
          agentId: identity.agentId,
          params: {},
          body: undefined,
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        } as RouteHandlerContext),
      ) as Promise<HandlerResult>;
    return { calls, run };
  }

  it("answers 200 with the calling agent's routes", async () => {
    const t = listRig();
    expect(await t.run(agent)).toEqual({
      kind: "json",
      status: undefined,
      body: { routes: [{ id: "r_1", app: "whatsapp", name: "Mom" }] },
    });
    expect(t.calls).toEqual(["agent-a"]);
  });
});
