// Telegram replies (task efd4f9dd): the route check of an agent's reply and
// of a draft's Send (sender.route, a dead mark, a failure of the policy
// core), and the member's answer to a draft whose Send went out or may have
// (Discord's cases, server/discord/replies.test.ts, tasks 6f8bf5b4,
// 8f46c893 and 9bc398c2). A real temp STATE_ROOT, real routes, a real ask
// store and the real sent ring; the bot's send is a fake whose answers the
// test picks. The HTTP path of a reply is in
// server/test-support/routes-telegram.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  TelegramRoute,
  TelegramRouteCreateReq,
} from "../../shared/telegram.ts";
import type { AskEntry } from "../../shared/types.ts";
import { createAskStore } from "../asks.ts";
import type {
  MessagingAnswerInput,
  MessagingAnswerResult,
} from "../messaging/replies.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import { TelegramApiError } from "./api.ts";
import {
  TELEGRAM_DONT_SEND_OPTION,
  TELEGRAM_REPLY_MAX_CHARS,
  createTelegramReplies,
} from "./replies.ts";
import { createTelegramRoutes } from "./routes.ts";
import { SENT_FILE, openSeenRing, readRoutes } from "./store.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { noPosted } from "../test-support/no-posted.ts";

const U = "u-alice";
const CHAT = "-1001234567890";

interface FakeAgent {
  userId: string | null;
  access: AgentAccess;
  name: string;
}

const roots: string[] = [];
afterEach(() => {
  restorePlantedPolicies();
  takePolicyEvents();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function harness() {
  const root = mkdtempSync(join(tmpdir(), "t-efd4f9dd-replies-"));
  roots.push(root);
  const agents = new Map<string, FakeAgent>([
    ["agent-a", { userId: U, access: "office", name: "Helper" }],
    ["agent-b", { userId: U, access: "office", name: "Other" }],
  ]);
  // The agents in a room the member cannot access.
  const outOfRooms = new Set<string>();
  let n = 0;
  const routes = createTelegramRoutes({
    stateRoot: root,
    now: () => 1,
    newId: () => `t_${++n}`,
    agent: (id) => agents.get(id) ?? null,
    isOfficeOwner: () => false,
    memberReachesAgentRoom: (_userId, agentId) => !outOfRooms.has(agentId),
    membersWithBots: () => [U],
    onChange: () => {},
  });
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  const h = {
    root,
    agents,
    outOfRooms,
    routes,
    asks,
    // What reached Telegram, and its answers in order (default: sent).
    sends: [] as { route: TelegramRoute; text: string }[],
    answers: [] as (Error | null)[],
    // The number of sends at each beforeSend call.
    before: [] as number[],
  };
  const make = () =>
    createTelegramReplies({
      routes,
      agent: (id) => {
        const a = agents.get(id);
        return a ? { userId: a.userId, name: a.name } : null;
      },
      botLive: () => true,
      supervisor: {
        send: async (_userId, route, text) => {
          h.sends.push({ route, text });
          const answer = h.answers.shift();
          if (answer) throw answer;
          const messageId = 40 + h.sends.length;
          return { messageId, messageIds: [messageId], botId: "555" };
        },
        edit: async () => {},
        deleteMessages: async () => {},
        botId: () => "555",
      },
      asks,
      posted: noPosted,
      sent: createSentIds("telegram", (userId) =>
        openSeenRing(root, userId, SENT_FILE),
      ),
      probeFile: () => Promise.reject(new Error("no files in this rig")),
      copyFile: () => Promise.reject(new Error("no files in this rig")),
      filePath: () => {
        throw new Error("no files in this rig");
      },
      now: () => 1,
    });
  const replies = make();
  const add = (over: Partial<TelegramRouteCreateReq> = {}): TelegramRoute => {
    const r = routes.create(U, {
      chat: CHAT,
      name: "talk",
      agentId: "agent-a",
      replyMode: "ask",
      ...over,
    });
    if (!r.ok) throw new Error(`route not made: ${r.error}`);
    return r.route;
  };
  const answer = (entry: AskEntry, input: MessagingAnswerInput) =>
    replies.answer(entry, input, () => void h.before.push(h.sends.length));
  return { h, replies, make, add, answer };
}
type Harness = ReturnType<typeof harness>;

const sendAnswer = { dismissed: false, text: "Send" };

async function drafted(t: Harness, route: TelegramRoute, text = "hi") {
  const r = await t.replies.reply("agent-a", route.id, { text });
  if (!r.ok || !("askId" in r)) throw new Error("draft refused");
  const entry = t.h.asks.get(r.askId);
  if (!entry) throw new Error("no ask");
  return entry;
}

// The asks handler's mark after a Send that may have gone out.
const markedDraft = (entry: AskEntry): AskEntry => ({
  ...entry,
  messaging: { ...entry.messaging!, mayHaveGoneOut: true },
});

// The longest opening that every text shares.
const commonOpening = (texts: string[]) =>
  texts.reduce((a, b) => {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(0, i);
  });

const deadOf = (t: Harness) =>
  readRoutes(t.h.root, U).map((r) => r.dead ?? null);

describe("telegram replies: the route check", () => {
  // MUTANT: reply() that re-checks the agent instead of reading the mark
  // first (the sticky case answers ok: dies on its status); a check that
  // does not save the kind (dies on deadOf).
  it("a reply on a dead route, or on one whose agent stopped fitting, is 409 messaging_route_dead and sends nothing; the mark stays when the agent fits again", async () => {
    const t = harness();
    const route = t.add({ replyMode: "bot" });
    // The enabling condition: the route sends.
    expect((await t.replies.reply("agent-a", route.id, { text: "a" })).ok).toBe(
      true,
    );
    t.h.outOfRooms.add("agent-a");
    const found = await t.replies.reply("agent-a", route.id, { text: "b" });
    expect(deadOf(t)).toEqual(["agent_out_of_rooms"]);
    t.h.outOfRooms.delete("agent-a");
    const sticky = await t.replies.reply("agent-a", route.id, { text: "c" });
    expect(
      [found, sticky].map((r) => (r.ok ? "ok" : `${r.status} ${r.code}`)),
    ).toEqual(["409 messaging_route_dead", "409 messaging_route_dead"]);
    expect(t.h.sends.map((s) => s.text)).toEqual(["a"]);
  });

  // MUTANT: the reply or the Send reads a failure as a dead route (409, "no
  // longer reaches you") or as a live one (sends); the check marks it (each
  // dies here).
  it("a failure of the policy core: the reply and a draft's Send answer 500 with the code; nothing goes out, nothing is marked dead, the draft stays open", async () => {
    const t = harness();
    const route = t.add();
    const entry = await drafted(t, route);
    plantFactsInvalid("sender-facts-invalid");
    const reply = await t.replies.reply("agent-a", route.id, { text: "hi" });
    expect(reply.ok === false && [reply.status, reply.code]).toEqual([
      500,
      "policy_facts_invalid",
    ]);
    const send = await t.answer(entry, sendAnswer);
    expect(send.kind === "fail" && [send.status, send.code]).toEqual([
      500,
      "policy_facts_invalid",
    ]);
    expect([t.h.sends, t.h.before, deadOf(t)]).toEqual([[], [], [null]]);
    expect(t.h.asks.get(entry.id)).toBeDefined();
    expect(takePolicyEvents().map((e) => e.action)).toContain("sender.route");
  });
});

describe("telegram replies: a draft whose Send may have gone out", () => {
  // Each case: a change after the draft, and the draft's text.
  type Change = (t: Harness, route: TelegramRoute) => void;
  const refusedSends: [string, Change, string?][] = [
    [
      "Send, route re-pointed",
      (t, r) => void t.h.routes.update(U, r.id, { agentId: "agent-b" }),
    ],
    ["Send, agent gone", (t) => void t.h.agents.delete("agent-a")],
    ["Send, agent out of rooms", (t) => void t.h.outOfRooms.add("agent-a")],
    [
      "Send, route marked dead",
      (t, r) => {
        t.h.outOfRooms.add("agent-a");
        t.h.routes.checkMember(U);
        t.h.outOfRooms.delete("agent-a");
        expect(t.h.routes.get(U, r.id)?.dead).toBe("agent_out_of_rooms");
      },
    ],
    [
      "Send, route made read only",
      (t, r) => void t.h.routes.update(U, r.id, { replyMode: "read" }),
    ],
    [
      "Send, over the cap with the prefix as it is now",
      (t, r) => void t.h.routes.update(U, r.id, { prefix: "[Helper]" }),
      "x".repeat(TELEGRAM_REPLY_MAX_CHARS),
    ],
    ["Send, route deleted", (t, r) => void t.h.routes.remove(U, r.id)],
  ];
  const noSend: [string, MessagingAnswerInput][] = [
    ["Don't send", { dismissed: false, text: TELEGRAM_DONT_SEND_OPTION }],
    ["other words", { dismissed: false, text: "say it nicer please" }],
    ["dismiss with a note", { dismissed: true, text: "not now" }],
    ["bare dismiss", { dismissed: true, text: undefined }],
    [
      "postpone with words",
      { dismissed: false, text: "Not before Monday", tag: "postpone" },
    ],
    ["bare postpone", { dismissed: false, text: undefined, tag: "postpone" }],
    [
      "rewrite with words",
      { dismissed: false, text: "Shorter", tag: "rewrite" },
    ],
    ["bare rewrite", { dismissed: false, text: undefined, tag: "rewrite" }],
  ];
  const cases: [string, MessagingAnswerInput, Change | null, string?][] = [
    ...noSend.map(
      ([label, input]) =>
        [label, input, null] as [string, MessagingAnswerInput, null],
    ),
    ...refusedSends.map(
      ([label, change, text]) =>
        [label, sendAnswer, change, text] as [
          string,
          MessagingAnswerInput,
          Change,
          string?,
        ],
    ),
  ];

  // MUTANT: notSentAnswer without `earlier`, refusedSendAnswer without
  // maybeOut, or the too-long text without its marked branch (each dies on
  // the case that names it).
  it("Don't send, other words, a dismiss, Postpone, Rewrite and a refused Send tell the agent it may have gone out, never Not sent; the outcome, the member's words, the route id and the refusal's status and code stay", async () => {
    const toRoute: string[] = [];
    const plainTexts: string[] = [];
    const plainCodes: (string | null)[] = [];
    for (const [label, input, change, text] of cases) {
      const t = harness();
      const route = t.add();
      const entry = await drafted(t, route, text ?? "hi");
      change?.(t, route);
      const plain = await t.answer(entry, input);
      const marked = await t.answer(markedDraft(entry), input);
      expect([label, t.h.sends.length, t.h.before]).toEqual([label, 0, []]);
      if (plain.kind !== "deliver" || marked.kind !== "deliver")
        throw new Error(`${label}: not delivered`);
      expect([label, plain.text.startsWith("Not sent")]).toEqual([label, true]);
      expect([label, marked.text.includes("Not sent")]).toEqual([label, false]);
      expect([
        label,
        marked.outcome,
        marked.refusal?.status,
        marked.refusal?.code,
      ]).toEqual([
        label,
        plain.outcome,
        plain.refusal?.status,
        plain.refusal?.code,
      ]);
      if (plain.refusal)
        expect([label, marked.refusal?.error === plain.refusal.error]).toEqual([
          label,
          false,
        ]);
      const words = input.text?.trim();
      if (words && plain.text.includes(words))
        expect([label, marked.text.includes(words)]).toEqual([label, true]);
      if (plain.text.includes(route.id))
        expect([label, marked.text.includes(route.id)]).toEqual([label, true]);
      plainTexts.push(plain.text);
      plainCodes.push(plain.refusal?.code ?? null);
      if (label !== "Send, route deleted") {
        expect([label, marked.text.includes('"talk"')]).toEqual([label, true]);
        toRoute.push(marked.text);
      }
    }
    // Each refused Send hit the refusal it names.
    expect(plainCodes).toEqual([
      ...Array(noSend.length).fill(null),
      "messaging_route_gone",
      "messaging_route_gone",
      "messaging_route_gone",
      "messaging_route_gone",
      "messaging_route_gone",
      "messaging_text_too_long",
      "messaging_route_gone",
    ]);
    // One opening says it, the same for every answer, and names the route;
    // no unmarked text opens that way.
    const opening = commonOpening(toRoute);
    expect(opening).toContain('"talk"');
    expect(plainTexts.filter((x) => x.startsWith(opening))).toEqual([]);
  });

  const sentOf = (r: MessagingAnswerResult) =>
    r.kind === "deliver" ? r.sent : "fail";

  // MUTANT: no `sent: true` on the Send that goes out, or on the ring hit
  // (dies on the first list); `sent: true` on a refusal (dies on the loop).
  it("a Send that goes out and every Send after it carry sent, after a failed send, a restart and on a marked draft too; nothing else does", async () => {
    const t = harness();
    const route = t.add();
    const entry = await drafted(t, route);
    t.h.answers.push(new TelegramApiError("network", "timeout"));
    expect((await t.answer(entry, sendAnswer)).kind).toBe("fail");
    const first = await t.answer(entry, sendAnswer);
    const again = await t.answer(entry, sendAnswer);
    const restarted = await t
      .make()
      .answer(markedDraft(entry), sendAnswer, () => {});
    expect(t.h.sends).toHaveLength(2);
    // beforeSend runs before each send, never on a ring hit.
    expect(t.h.before).toEqual([0, 1]);
    for (const r of [first, again, restarted])
      expect(r).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect([first, again, restarted].map(sentOf)).toEqual([true, true, true]);

    for (const [label, input, change, text] of cases) {
      const u = harness();
      const r = u.add();
      const draft = await drafted(u, r, text ?? "hi");
      change?.(u, r);
      const plain = await u.answer(draft, input);
      const marked = await u.answer(markedDraft(draft), input);
      expect([label, sentOf(plain), sentOf(marked)]).toEqual([
        label,
        undefined,
        undefined,
      ]);
    }
  });
});
