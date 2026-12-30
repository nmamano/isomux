// WhatsApp reply drafts (task d03a61d8, slice 2b): who may draft to a row,
// the ask a draft opens, and what each answer of the row's member does at
// Send time. A real temp STATE_ROOT, real rows, a real ask store and the real
// sent ring; the bridge is a fake send whose answers the test picks (the
// supervisor's own send is pinned in supervisor.test.ts). Who may answer the
// ask is pinned in server/routes/handlers/asks-messaging-drafts.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  WHATSAPP_DIRECT_SENDS_MAX,
  WHATSAPP_DIRECT_SENDS_WINDOW_MS,
  WHATSAPP_DONT_SEND_OPTION,
  WHATSAPP_DRAFTS_PER_ROUTE_MAX,
  WHATSAPP_READ_DEFAULT,
  WHATSAPP_REPLY_MAX_CHARS,
  WHATSAPP_SEND_OPTION,
  createWhatsAppReplies,
  isWhatsAppSendAnswer,
  type WhatsAppReplies,
} from "./replies.ts";
import { createWhatsAppRoutes } from "./routes.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { openIdRing, readRoutes } from "./routes-store.ts";
import { WHATSAPP_CHAT_LOG_MAX, openChatLog } from "./chat-log.ts";
import { memberDir } from "./store.ts";
import type { WhatsAppSendResult } from "./supervisor.ts";
import { createAskStore } from "../asks.ts";
import {
  mayHaveGoneOutOpening,
  wentOutOpening,
  type MessagingAnswerInput,
  type MessagingAnswerResult,
} from "../messaging/replies.ts";
import type { AskEntry } from "../../shared/types.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import { splitAskPrompt } from "../../ui/log-view/ask-prompt-diff.ts";
import { createSentIds } from "../messaging/sent-ids.ts";

const U = "u-alice";
const V = "u-bob";
const MOM = "447700900123@s.whatsapp.net";
const DAD = "447700900124@s.whatsapp.net";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface FakeAgent {
  userId: string | null;
  access: AgentAccess;
  name: string;
}

function harness() {
  const root = mkdtempSync(join(tmpdir(), "t-d03a61d8-replies-"));
  roots.push(root);
  const agents = new Map<string, FakeAgent>([
    ["agent-a", { userId: U, access: "office", name: "Helper" }],
    ["agent-std", { userId: U, access: "standard", name: "Shell" }],
    ["agent-bob", { userId: V, access: "office", name: "Bob's" }],
    ["agent-free", { userId: null, access: "office", name: "Nobody's" }],
  ]);
  let n = 0;
  const routes = createWhatsAppRoutes({
    stateRoot: root,
    now: () => 1_800_000_000_000,
    newId: () => `r${++n}`,
    agent: (id) => agents.get(id) ?? null,
    linkedPhone: (userId) => (userId === U ? "447700900111" : null),
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    linkedMembers: () => [U],
    onChange: () => {},
  });
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  // What reached the bridge, and its answers in order (default: sent).
  const sends: {
    userId: string;
    requestId: string;
    chat: string;
    text: string;
  }[] = [];
  const answers: WhatsAppSendResult[] = [];
  // The replies' clock (the direct-send window).
  const clock = { t: 1_800_000_000_000 };
  // The chat log's disk fails (a full disk): every write throws.
  // sentThrows: the same for the sent ring.
  const flags = { logThrows: false, sentThrows: false };
  const make = (): WhatsAppReplies =>
    createWhatsAppReplies({
      routes,
      agent: (id) => {
        const a = agents.get(id);
        return a ? { userId: a.userId } : null;
      },
      asks,
      supervisor: {
        send: async (userId, req) => {
          sends.push({ userId, ...req });
          return answers.shift() ?? { ok: true, id: `3EB0${sends.length}` };
        },
      },
      sent: createSentIds("whatsapp", (userId) => {
        const ring = openIdRing(root, userId, "sent");
        if (!flags.sentThrows) return ring;
        return {
          has: ring.has,
          add: () => {
            throw new Error("ENOSPC");
          },
        };
      }),
      probeFile: () => Promise.reject(new Error("no files in this rig")),
      copyFile: () => Promise.reject(new Error("no files in this rig")),
      filePath: () => null,
      chatLog: (userId, chat) => {
        const log = openChatLog(root, userId, chat);
        if (!flags.logThrows) return log;
        const fail = () => {
          throw new Error("ENOSPC");
        };
        return { lines: log.lines, append: fail, mark: fail };
      },
      memberName: () => "Morgan",
      now: () => clock.t,
    });
  // Drafts: sendDirect false names the right.
  const drafts = { agentId: "agent-a", sendDirect: false };
  const mom = routes.create(U, { chat: MOM, name: "Mom", ...drafts });
  const dad = routes.create(U, { chat: DAD, name: "Dad", ...drafts });
  if (!mom.ok || !dad.ok) throw new Error("rows not made");
  return {
    root,
    agents,
    routes,
    asks,
    sends,
    answers,
    clock,
    flags,
    make,
    replies: make(),
    momId: mom.route.id,
    dadId: dad.route.id,
  };
}

type Harness = ReturnType<typeof harness>;

// A draft the row's agent opened, as the store holds it.
async function drafted(h: Harness, text = "see you at 5") {
  const r = await h.replies.reply("agent-a", h.momId, text);
  if (!r.ok) throw new Error(`draft refused: ${r.status} ${r.code}`);
  if (!("askId" in r)) throw new Error("sent, not drafted");
  const entry = h.asks.get(r.askId);
  if (!entry) throw new Error("no ask");
  return entry;
}

const sendAnswer = { dismissed: false, text: "Send" };

describe("whatsapp replies: the answer and the text that goes out", () => {
  it("Send is the answer's first line alone, in any case; any other words are not", async () => {
    for (const text of [
      "Send",
      "send",
      "SEND",
      "  Send  ",
      "Send\nthanks",
      "send\r\nok",
    ])
      expect([text, isWhatsAppSendAnswer(text)]).toEqual([text, true]);
    for (const text of [
      "",
      "Sending",
      "Send it",
      "Send.",
      "Don't send",
      "do not send",
      "ok\nSend",
      "\nSend",
    ])
      expect([text, isWhatsAppSendAnswer(text)]).toEqual([text, false]);
  });
});

describe("whatsapp replies: a draft", () => {
  it("the row's agent opens one ask to the row's member: the text as drafted, Send and Don't send, no recommendation", async () => {
    const h = harness();
    const text = "see *you* at 5\nbring the cake";
    const r = await h.replies.reply("agent-a", h.momId, text);
    expect(r.ok).toBe(true);
    const all = h.asks.listForAgent("agent-a");
    expect(all).toHaveLength(1);
    const [entry] = all;
    expect("askId" in r && r.askId).toBe(entry.id);
    expect(entry.memberUserId).toBe(U);
    expect(entry.messaging).toEqual({
      app: "whatsapp",
      routeId: h.momId,
      text,
    });
    expect(entry.options).toEqual([
      WHATSAPP_SEND_OPTION,
      WHATSAPP_DONT_SEND_OPTION,
    ]);
    expect(entry.recommended).toBeUndefined();
    // The member approves what they can read: the text and the row.
    expect(
      splitAskPrompt(entry.prompt).find((s) => s.kind === "quote"),
    ).toEqual({ kind: "quote", text });
    expect(entry.prompt).toContain("Mom");
  });

  // Task 0962b9d2: the card draws the text as a quote (a plain-text draft to
  // copy: the normal font, its own line breaks, no Markdown), never as code.
  it("the card shows the text as one quote under the heading, byte for byte: line breaks, blank lines, WhatsApp's marks, a > line, backticks and leading blanks", async () => {
    const h = harness();
    const text = [
      "Plan for *Saturday*:",
      "1. _pick up_ the cake",
      "2. ~call~ grandma",
      "",
      "> quoted from Dad",
      "```",
      "  two blanks first, a `tick` and >",
      "\tthen a tab",
      "end",
    ].join("\n");
    const r = await h.replies.reply("agent-a", h.momId, text);
    if (!r.ok || !("askId" in r)) throw new Error("not drafted");
    const segments = splitAskPrompt(h.asks.get(r.askId)!.prompt);
    expect(segments.map((s) => s.kind)).toEqual(["text", "quote"]);
    expect(segments[1]).toEqual({ kind: "quote", text });
    // The heading names the row.
    expect(segments[0].kind === "text" && segments[0].text).toContain("Mom");
  });

  it("every agent but the row's gets the same 404, and nothing opens", async () => {
    const h = harness();
    const refusals = [
      await h.replies.reply("agent-std", h.momId, "hi"),
      await h.replies.reply("agent-bob", h.momId, "hi"),
      await h.replies.reply("agent-free", h.momId, "hi"),
      await h.replies.reply("agent-gone", h.momId, "hi"),
      await h.replies.reply("agent-a", "r-none", "hi"),
    ];
    // The row's agent, passed to another manager.
    h.agents.set("agent-a", { userId: V, access: "office", name: "Helper" });
    refusals.push(await h.replies.reply("agent-a", h.momId, "hi"));
    for (const r of refusals) expect(r.ok === false && r.status).toBe(404);
    // One answer for all: the route tells no agent which rows exist.
    expect(new Set(refusals.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(h.asks.listAll()).toEqual([]);

    h.agents.set("agent-a", { userId: U, access: "office", name: "Helper" });
    expect((await h.replies.reply("agent-a", h.momId, "hi")).ok).toBe(true);
  });

  it("a text that is not a string, is blank or is over the cap is 400; the cap itself is fine", async () => {
    const h = harness();
    for (const text of [
      5,
      null,
      undefined,
      "",
      "  \n\t",
      "x".repeat(WHATSAPP_REPLY_MAX_CHARS + 1),
    ]) {
      const r = await h.replies.reply("agent-a", h.momId, text);
      expect([
        JSON.stringify(text)?.slice(0, 12),
        r.ok === false && r.status,
      ]).toEqual([JSON.stringify(text)?.slice(0, 12), 400]);
    }
    expect(h.asks.listAll()).toEqual([]);
    expect(
      (
        await h.replies.reply(
          "agent-a",
          h.momId,
          "x".repeat(WHATSAPP_REPLY_MAX_CHARS),
        )
      ).ok,
    ).toBe(true);
  });

  it("a row whose agent fails the check is 409, and nothing opens", async () => {
    const h = harness();
    h.agents.set("agent-a", { userId: U, access: "chat", name: "Helper" });
    const r = await h.replies.reply("agent-a", h.momId, "hi");
    expect(r.ok === false && r.status).toBe(409);
    expect(h.asks.listAll()).toEqual([]);
  });

  it("at most the cap of open drafts per row: one more is 429, another row still takes one, and an answered one frees a place", async () => {
    const h = harness();
    // A plain ask of the same agent is no draft and takes no place.
    expect(
      h.asks.create({ agentId: "agent-a", memberUserId: U, prompt: "Plain?" })
        .ok,
    ).toBe(true);
    const ids: string[] = [];
    for (let i = 0; i < WHATSAPP_DRAFTS_PER_ROUTE_MAX; i++) {
      const r = await h.replies.reply("agent-a", h.momId, `draft ${i}`);
      if (!r.ok || !("askId" in r)) throw new Error(`draft ${i} refused`);
      ids.push(r.askId);
    }
    const over = await h.replies.reply("agent-a", h.momId, "one more");
    expect(over.ok === false && over.status).toBe(429);
    expect((await h.replies.reply("agent-a", h.dadId, "for dad")).ok).toBe(
      true,
    );
    h.asks.remove(ids[0], { outcome: "dismissed" });
    expect((await h.replies.reply("agent-a", h.momId, "now it fits")).ok).toBe(
      true,
    );
    expect(
      h.asks
        .listForAgent("agent-a")
        .filter((e) => e.messaging?.routeId === h.momId),
    ).toHaveLength(WHATSAPP_DRAFTS_PER_ROUTE_MAX);
  });
});

describe("whatsapp replies: the member's answer", () => {
  it("Send: one bridge send to the row's chat under the ask id, the text as drafted with nothing before it (task a6127f22); the id goes in the sent ring on disk; the agent is told", async () => {
    const h = harness();
    const entry = await drafted(h, "see *you* at 5\nbring the cake");
    const result = await h.replies.answer(
      entry,
      {
        dismissed: false,
        text: "send\nthanks",
      },
      () => {},
    );
    expect(h.sends).toEqual([
      {
        userId: U,
        requestId: entry.id,
        chat: MOM,
        text: "see *you* at 5\nbring the cake",
      },
    ]);
    expect(result).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect(result.kind === "deliver" && result.refusal).toBeUndefined();
    expect(result.kind === "deliver" && result.text.length > 0).toBe(true);
    // Read back from disk: the own-send filter of inbound.ts sees it.
    expect(openIdRing(h.root, U, "sent").has("3EB01")).toBe(true);
  });

  it("Don't send, other words or a dismiss: nothing goes out, and the agent gets the member's words", async () => {
    const h = harness();
    const cases = [
      [{ dismissed: false, text: "Don't send" }, "replied", "Don't send"],
      [
        { dismissed: false, text: "Send it after lunch" },
        "replied",
        "Send it after lunch",
      ],
      [{ dismissed: true, text: "not now" }, "dismissed", "not now"],
      [{ dismissed: true, text: undefined }, "dismissed", null],
    ] as const;
    for (const [input, outcome, words] of cases) {
      const entry = await drafted(h);
      const result = await h.replies.answer(entry, input, () => {});
      expect([input.text, result.kind === "deliver" && result.outcome]).toEqual(
        [input.text, outcome],
      );
      if (words !== null)
        expect(result.kind === "deliver" && result.text).toContain(words);
    }
    expect(h.sends).toEqual([]);
  });

  // Task 0962b9d2: Postpone and Rewrite close the draft with nothing sent.
  it("Postpone: nothing goes out, even when the note's first line is Send; the ask closes as postponed with the member's words and the row's name", async () => {
    const h = harness();
    for (const text of [
      "Circle back at: 6pm",
      "Send\nafter dinner",
      undefined,
    ]) {
      const entry = await drafted(h);
      const result = await h.replies.answer(
        entry,
        {
          dismissed: false,
          text,
          tag: "postpone",
        },
        () => {},
      );
      expect([text, result.kind === "deliver" && result.outcome]).toEqual([
        text,
        "postponed",
      ]);
      if (result.kind !== "deliver") continue;
      expect(result.refusal).toBeUndefined();
      expect(result.text).toContain('"Mom"');
      if (text !== undefined) expect(result.text).toContain(text.trim());
    }
    expect(h.sends).toEqual([]);
  });

  it("Rewrite: nothing goes out, even for the words Send; the agent gets the member's words and the route id to draft again; the ask closes as replied", async () => {
    const h = harness();
    for (const text of ["Shorter, and no emoji", "Send", undefined]) {
      const entry = await drafted(h);
      const result = await h.replies.answer(
        entry,
        {
          dismissed: false,
          text,
          tag: "rewrite",
        },
        () => {},
      );
      expect([text, result.kind === "deliver" && result.outcome]).toEqual([
        text,
        "replied",
      ]);
      if (result.kind !== "deliver") continue;
      expect(result.refusal).toBeUndefined();
      expect(result.text).toContain(h.momId);
      expect(result.text).toContain('"Mom"');
      if (text !== undefined) expect(result.text).toContain(text);
    }
    expect(h.sends).toEqual([]);
    expect(openIdRing(h.root, U, "sent").has("3EB01")).toBe(false);
  });

  it("a send that fails is 502, not linked is 502, an unknown result is 504; Send again tries again", async () => {
    const h = harness();
    const cases = [
      [{ ok: false, reason: "failed" }, 502],
      [{ ok: false, reason: "not_linked" }, 502],
      [{ ok: false, reason: "unknown" }, 504],
    ] as const;
    for (const [answer, status] of cases) {
      const entry = await drafted(h);
      h.answers.push(answer);
      const result = await h.replies.answer(entry, sendAnswer, () => {});
      expect([answer.reason, result.kind === "fail" && result.status]).toEqual([
        answer.reason,
        status,
      ]);
      // A failure is not a send: the next Send goes to the bridge.
      const before = h.sends.length;
      expect(await h.replies.answer(entry, sendAnswer, () => {})).toMatchObject(
        {
          kind: "deliver",
        },
      );
      expect([answer.reason, h.sends.length]).toEqual([
        answer.reason,
        before + 1,
      ]);
    }
  });

  it("after an unknown result, Send again goes under the same request id, so the bridge can send it once", async () => {
    const h = harness();
    const entry = await drafted(h);
    h.answers.push({ ok: false, reason: "unknown" });
    await h.replies.answer(entry, sendAnswer, () => {});
    const again = await h.replies.answer(entry, sendAnswer, () => {});
    expect(again).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect(h.sends.map((s) => s.requestId)).toEqual([entry.id, entry.id]);
  });

  it("a Send after one that went out sends nothing more, after a restart too, and the agent is told again", async () => {
    const h = harness();
    const entry = await drafted(h);
    // The first went out; say the agent's notice was then refused and the
    // ask stayed open.
    await h.replies.answer(entry, sendAnswer, () => {});
    expect(h.sends).toHaveLength(1);
    const again = await h.replies.answer(entry, sendAnswer, () => {});
    const restarted = await h.make().answer(entry, sendAnswer, () => {});
    expect(h.sends).toHaveLength(1);
    for (const r of [again, restarted])
      expect(r).toMatchObject({ kind: "deliver", outcome: "replied" });
  });

  it("the row at Send time decides: gone, dead, another agent's, or its agent passed on or gone: nothing goes out, the agent is told and the member gets 409", async () => {
    const changes: [string, (h: Harness) => void][] = [
      ["row deleted", (h) => void h.routes.remove(U, h.momId)],
      [
        "agent at Chat stop",
        (h) =>
          h.agents.set("agent-a", {
            userId: U,
            access: "chat",
            name: "Helper",
          }),
      ],
      [
        "row re-pointed",
        (h) => void h.routes.update(U, h.momId, { agentId: "agent-std" }),
      ],
      [
        "agent passed on",
        (h) =>
          h.agents.set("agent-a", {
            userId: V,
            access: "office",
            name: "Helper",
          }),
      ],
      ["agent gone", (h) => void h.agents.delete("agent-a")],
      [
        "row Read only",
        (h) => void h.routes.update(U, h.momId, { readOnly: true }),
      ],
    ];
    for (const [label, change] of changes) {
      const h = harness();
      const entry = await drafted(h);
      change(h);
      const result = await h.replies.answer(entry, sendAnswer, () => {});
      expect([label, h.sends.length]).toEqual([label, 0]);
      expect([
        label,
        result.kind === "deliver" && result.refusal?.status,
      ]).toEqual([label, 409]);
      expect(result.kind === "deliver" && result.text.length > 0).toBe(true);
    }
  });

  it("a draft for an app this release does not know never sends on WhatsApp, even with a WhatsApp row's id: Send is 409, Don't send still answers", async () => {
    const h = harness();
    // A later release made it; its route id happens to name the Mom row.
    const made = h.asks.create({
      agentId: "agent-a",
      memberUserId: U,
      prompt: "Send to Mom?",
      options: [WHATSAPP_SEND_OPTION, WHATSAPP_DONT_SEND_OPTION],
      messaging: { app: "telegram", routeId: h.momId, text: "hi" },
    });
    if (!made.ok) throw new Error(made.code);
    const send = await h.replies.answer(made.entry, sendAnswer, () => {});
    expect(send.kind === "fail" && [send.status, send.code]).toEqual([
      409,
      "messaging_app_unknown",
    ]);
    expect(h.sends).toEqual([]);
    const no = await h.replies.answer(
      made.entry,
      {
        dismissed: false,
        text: "Don't send",
      },
      () => {},
    );
    expect(no).toMatchObject({ kind: "deliver", outcome: "replied" });
    // Postpone and Rewrite send nothing, so this release takes them too.
    for (const [tag, outcome] of [
      ["postpone", "postponed"],
      ["rewrite", "replied"],
    ] as const)
      expect(
        await h.replies.answer(
          made.entry,
          {
            dismissed: false,
            text: "Send",
            tag,
          },
          () => {},
        ),
      ).toMatchObject({ kind: "deliver", outcome });
    expect(h.sends).toEqual([]);
    // Its drafts take no place in the WhatsApp row's cap.
    for (let i = 0; i < WHATSAPP_DRAFTS_PER_ROUTE_MAX; i++)
      expect((await h.replies.reply("agent-a", h.momId, `draft ${i}`)).ok).toBe(
        true,
      );
  });

  // MUTANT: a change draft read as a reply (dies on sends).
  it("a draft of an edit or a delete, which this release cannot do on WhatsApp, never goes out as a new message: Send is 409", async () => {
    const h = harness();
    for (const [kind, text] of [
      ["edit", "new words"],
      ["delete", "gone"],
    ] as const) {
      const made = h.asks.create({
        agentId: "agent-a",
        memberUserId: U,
        prompt: "Change the message to Mom?",
        options: [WHATSAPP_SEND_OPTION, WHATSAPP_DONT_SEND_OPTION],
        messaging: {
          app: "whatsapp",
          routeId: h.momId,
          text,
          change: { kind, messageId: "3EB0", oldText: "old" },
        },
      });
      if (!made.ok) throw new Error(made.code);
      const send = await h.replies.answer(made.entry, sendAnswer, () => {});
      expect([kind, send.kind === "fail" && send.status]).toEqual([kind, 409]);
    }
    expect(h.sends).toEqual([]);
  });
});

// The Send step is optional per row (task 70fae82c): on a row with
// sendDirect the reply goes out at once, with no ask.
// Task 6f8bf5b4: a Send that got no answer in time (504
// messaging_send_unknown) may have gone out, and the asks handler marks the
// draft (messaging.mayHaveGoneOut). Every later answer that closes the draft
// without a send must not tell the agent "Not sent", the claim the task
// fixes: the agent could draft the same reply again and the contact get it
// twice. Each case compares the marked draft with the same draft unmarked.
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

describe("whatsapp replies: a draft whose Send may have gone out", () => {
  it("Don't send, other words, a dismiss, Postpone, Rewrite and a refused Send tell the agent it may have gone out, never Not sent; the outcome, the member's words, the route id and the refusal's status and code stay", async () => {
    const cases: [
      string,
      MessagingAnswerInput,
      ((h: Harness) => void) | null,
    ][] = [
      [
        "Don't send",
        { dismissed: false, text: WHATSAPP_DONT_SEND_OPTION },
        null,
      ],
      ["other words", { dismissed: false, text: "Send it after lunch" }, null],
      ["dismiss with a note", { dismissed: true, text: "not now" }, null],
      ["bare dismiss", { dismissed: true, text: undefined }, null],
      [
        "postpone with words",
        { dismissed: false, text: "after dinner", tag: "postpone" },
        null,
      ],
      [
        "bare postpone",
        { dismissed: false, text: undefined, tag: "postpone" },
        null,
      ],
      [
        "rewrite with words",
        { dismissed: false, text: "Shorter", tag: "rewrite" },
        null,
      ],
      [
        "bare rewrite",
        { dismissed: false, text: undefined, tag: "rewrite" },
        null,
      ],
      [
        "Send, row re-pointed",
        sendAnswer,
        (h) => void h.routes.update(U, h.momId, { agentId: "agent-std" }),
      ],
      ["Send, agent gone", sendAnswer, (h) => void h.agents.delete("agent-a")],
      [
        "Send, row deleted",
        sendAnswer,
        (h) => void h.routes.remove(U, h.momId),
      ],
    ];
    // The marked texts to Mom, and every unmarked one.
    const toMom: string[] = [];
    const plainTexts: string[] = [];
    const plainCodes: (string | null)[] = [];
    for (const [label, input, change] of cases) {
      const h = harness();
      const entry = await drafted(h);
      change?.(h);
      const plain = await h.replies.answer(entry, input, () => {});
      const marked = await h.replies.answer(
        markedDraft(entry),
        input,
        () => {},
      );
      expect([label, h.sends.length]).toEqual([label, 0]);
      if (plain.kind !== "deliver" || marked.kind !== "deliver")
        throw new Error(`${label}: not delivered`);
      // Without the mark: today's claim.
      expect([label, plain.text.startsWith("Not sent")]).toEqual([label, true]);
      expect([label, marked.text.includes("Not sent")]).toEqual([label, false]);
      expect([label, marked.text === plain.text]).toEqual([label, false]);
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
      // The member's refusal also stops saying only "Not sent".
      if (plain.refusal)
        expect([label, marked.refusal?.error === plain.refusal.error]).toEqual([
          label,
          false,
        ]);
      const words = input.text?.trim();
      if (words && plain.text.includes(words))
        expect([label, marked.text.includes(words)]).toEqual([label, true]);
      if (plain.text.includes(h.momId))
        expect([label, marked.text.includes(h.momId)]).toEqual([label, true]);
      plainTexts.push(plain.text);
      plainCodes.push(plain.refusal?.code ?? null);
      if (label !== "Send, row deleted") {
        expect([label, marked.text.includes('"Mom"')]).toEqual([label, true]);
        toMom.push(marked.text);
      }
    }
    // Each refused Send hit the refusal it names.
    expect(plainCodes).toEqual([
      ...Array(8).fill(null),
      ...Array(3).fill("messaging_route_gone"),
    ]);
    // One opening says it, the same for every answer, and names the contact;
    // no unmarked text opens that way.
    const opening = commonOpening(toMom);
    expect(opening).toContain('"Mom"');
    expect(plainTexts.filter((t) => t.startsWith(opening))).toEqual([]);
  });

  it("a Send that goes out after the mark tells the agent Sent as an unmarked one does, and so does a Send after it", async () => {
    const h = harness();
    const first = await drafted(h);
    const second = await drafted(h);
    const marked = await h.replies.answer(
      markedDraft(first),
      sendAnswer,
      () => {},
    );
    const plain = await h.replies.answer(second, sendAnswer, () => {});
    const again = await h.replies.answer(
      markedDraft(first),
      sendAnswer,
      () => {},
    );
    expect(h.sends.map((s) => s.requestId)).toEqual([first.id, second.id]);
    for (const r of [marked, plain, again])
      expect(r).toMatchObject({ kind: "deliver", outcome: "replied" });
    const text = (r: typeof plain) => (r.kind === "deliver" ? r.text : null);
    expect(text(marked)).toBe(text(plain));
    expect(text(again)).toBe(text(plain));
  });
});

describe("whatsapp replies: a row that sends at once", () => {
  function direct(h: Harness, routeId = h.momId, prefix?: string) {
    const r = h.routes.update(U, routeId, {
      sendDirect: true,
      ...(prefix !== undefined ? { prefix } : {}),
    });
    if (!r.ok || r.route.sendDirect !== true)
      throw new Error("row not set to send at once");
  }
  const sentOk = { ok: true, sent: true } as const;

  it("one bridge send to the row's chat with the text as drafted and nothing before it (task a6127f22), no ask; the id goes in the sent ring on disk; each call is a new send", async () => {
    const h = harness();
    direct(h);
    expect(await h.replies.reply("agent-a", h.momId, "see *you*")).toEqual(
      sentOk,
    );
    expect(h.sends).toEqual([
      {
        userId: U,
        requestId: h.sends[0]?.requestId,
        chat: MOM,
        text: "see *you*",
      },
    ]);
    expect(typeof h.sends[0].requestId).toBe("string");
    expect(h.sends[0].requestId.length).toBeGreaterThan(0);
    expect(h.asks.listAll()).toEqual([]);
    // Read back from disk: the own-send filter of inbound.ts sees it.
    expect(openIdRing(h.root, U, "sent").has("3EB01")).toBe(true);

    // The same text again is a second message, under its own request id.
    expect(await h.replies.reply("agent-a", h.momId, "see *you*")).toEqual(
      sentOk,
    );
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1].requestId).not.toBe(h.sends[0].requestId);
    expect(openIdRing(h.root, U, "sent").has("3EB02")).toBe(true);
  });

  // An error here makes the agent send the message again.
  // MUTANT: a failed write of the sent ring that fails the reply.
  it("a message that went out is a sent message when its id cannot be saved (task e7402e43)", async () => {
    const h = harness();
    direct(h);
    h.flags.sentThrows = true;
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await h.replies.reply("agent-a", h.momId, "hi")).toEqual(sentOk);
    } finally {
      quiet.mockRestore();
    }
    expect(h.sends).toHaveLength(1);
    expect(openIdRing(h.root, U, "sent").has("3EB01")).toBe(false);
  });

  it("the row's prefix goes before the text, joined by one space, as the row is at send time, on both paths; a cleared prefix sends the text alone", async () => {
    const h = harness();
    // The Send path: a draft made before the prefix goes out with it.
    const entry = await drafted(h, "on my way");
    h.routes.update(U, h.momId, { prefix: "[Agent]:" });
    await h.replies.answer(entry, sendAnswer, () => {});
    expect(h.sends.map((s) => s.text)).toEqual(["[Agent]: on my way"]);

    direct(h, h.dadId, "Bot:");
    await h.replies.reply("agent-a", h.dadId, "hi dad");
    expect(h.sends.map((s) => [s.chat, s.text])).toEqual([
      [MOM, "[Agent]: on my way"],
      [DAD, "Bot: hi dad"],
    ]);

    // A prefix cleared to blank (stored as no prefix) puts nothing before
    // the text, on both paths (task a6127f22).
    const late = await drafted(h, "home at 8");
    h.routes.update(U, h.momId, { prefix: "  " });
    await h.replies.answer(late, sendAnswer, () => {});
    h.routes.update(U, h.dadId, { prefix: "" });
    await h.replies.reply("agent-a", h.dadId, "bye dad");
    expect(h.sends.slice(2).map((s) => [s.chat, s.text])).toEqual([
      [MOM, "home at 8"],
      [DAD, "bye dad"],
    ]);
  });

  it("a send that fails or is not linked is 502, an unknown result is 504; no ask opens and no id is kept", async () => {
    const h = harness();
    direct(h);
    const cases = [
      [{ ok: false, reason: "failed" }, 502, "messaging_send_failed"],
      [{ ok: false, reason: "not_linked" }, 502, "messaging_not_linked"],
      [{ ok: false, reason: "unknown" }, 504, "messaging_send_unknown"],
    ] as const;
    for (const [answer, status, code] of cases) {
      h.answers.push(answer);
      const r = await h.replies.reply("agent-a", h.momId, "hi");
      expect([answer.reason, r.ok === false && [r.status, r.code]]).toEqual([
        answer.reason,
        [status, code],
      ]);
    }
    expect(h.sends).toHaveLength(3);
    expect(h.asks.listAll()).toEqual([]);
  });

  it("the checks before a send are the draft's: another agent 404, a bad text 400, a row that fails its check 409; nothing goes out", async () => {
    const h = harness();
    direct(h);
    const notFound = await h.replies.reply("agent-std", h.momId, "hi");
    expect(notFound.ok === false && notFound.status).toBe(404);
    const blank = await h.replies.reply("agent-a", h.momId, "  ");
    expect(blank.ok === false && blank.status).toBe(400);
    const long = await h.replies.reply(
      "agent-a",
      h.momId,
      "x".repeat(WHATSAPP_REPLY_MAX_CHARS + 1),
    );
    expect(long.ok === false && long.status).toBe(400);
    h.agents.set("agent-a", { userId: U, access: "chat", name: "Helper" });
    const dead = await h.replies.reply("agent-a", h.momId, "hi");
    expect(dead.ok === false && dead.status).toBe(409);
    expect(h.sends).toEqual([]);
  });

  it("the row decides at each call: turned off, the next reply is a draft; turned on, the next goes out", async () => {
    const h = harness();
    direct(h);
    expect(await h.replies.reply("agent-a", h.momId, "one")).toEqual(sentOk);
    h.routes.update(U, h.momId, { sendDirect: false });
    const two = await h.replies.reply("agent-a", h.momId, "two");
    expect(two.ok && "askId" in two).toBe(true);
    expect(h.sends.map((s) => s.text)).toEqual(["one"]);
    direct(h);
    expect(await h.replies.reply("agent-a", h.momId, "three")).toEqual(sentOk);
    expect(h.sends).toHaveLength(2);
  });

  it("the open-draft cap does not stop a send at once", async () => {
    const h = harness();
    for (let i = 0; i < WHATSAPP_DRAFTS_PER_ROUTE_MAX; i++) await drafted(h);
    direct(h);
    expect(await h.replies.reply("agent-a", h.momId, "now")).toEqual(sentOk);
  });

  it("at most the cap of sends at once per row in the window: one more is 429 and does not go out; another row still sends; the oldest leaving the window frees a place", async () => {
    const h = harness();
    direct(h);
    direct(h, h.dadId);
    for (let i = 0; i < WHATSAPP_DIRECT_SENDS_MAX; i++) {
      const r = await h.replies.reply("agent-a", h.momId, `m${i}`);
      expect([i, r]).toEqual([i, sentOk]);
      if (i === 0) h.clock.t += 1_000;
    }
    const over = await h.replies.reply("agent-a", h.momId, "one more");
    expect(over.ok === false && [over.status, over.code]).toEqual([
      429,
      "too_many_sends",
    ]);
    expect(h.sends).toHaveLength(WHATSAPP_DIRECT_SENDS_MAX);
    expect(h.asks.listAll()).toEqual([]);
    expect(await h.replies.reply("agent-a", h.dadId, "for dad")).toEqual(
      sentOk,
    );

    // Just inside the window of the first send, then just past it: one
    // place, not more.
    h.clock.t += WHATSAPP_DIRECT_SENDS_WINDOW_MS - 1_000 - 1;
    const still = await h.replies.reply("agent-a", h.momId, "not yet");
    expect(still.ok === false && still.status).toBe(429);
    h.clock.t += 2;
    expect(await h.replies.reply("agent-a", h.momId, "now")).toEqual(sentOk);
    const again = await h.replies.reply("agent-a", h.momId, "again");
    expect(again.ok === false && again.status).toBe(429);
  });

  it("a send refused as not linked never reached WhatsApp, so it takes no place in the cap; a failed or unknown one does", async () => {
    const h = harness();
    direct(h);
    for (let i = 0; i < WHATSAPP_DIRECT_SENDS_MAX; i++)
      h.answers.push({ ok: false, reason: "not_linked" });
    for (let i = 0; i < WHATSAPP_DIRECT_SENDS_MAX; i++) {
      const r = await h.replies.reply("agent-a", h.momId, `try ${i}`);
      expect([i, r.ok === false && r.code]).toEqual([
        i,
        "messaging_not_linked",
      ]);
    }
    // Linked again: the full cap is there. A failed and an unknown send
    // may have gone out, so they take their places.
    h.answers.push(
      { ok: false, reason: "failed" },
      { ok: false, reason: "unknown" },
    );
    for (let i = 0; i < WHATSAPP_DIRECT_SENDS_MAX; i++) {
      const r = await h.replies.reply("agent-a", h.momId, `m${i}`);
      expect([i, r.ok === false && r.status === 429]).toEqual([i, false]);
    }
    const over = await h.replies.reply("agent-a", h.momId, "one more");
    expect(over.ok === false && over.status).toBe(429);
  });

  it("a row whose stored send-at-once is not exactly true never sends at once", async () => {
    const h = harness();
    const file = readRoutes(h.root, U);
    writeFileSync(
      join(memberDir(h.root, U), "routes.json"),
      JSON.stringify({
        ...file,
        routes: file.routes.map((r) => ({ ...r, sendDirect: "yes" })),
      }),
    );
    await h.replies.reply("agent-a", h.momId, "hi");
    expect(h.sends).toEqual([]);
  });
});

// The agent's own sends go in the chat log (task 682fd65a), so a read shows
// them; the bridge's echo of a send can come before or after the send result.
describe("whatsapp replies: the chat log of a send", () => {
  const logged = (h: Harness, chat = MOM) =>
    openChatLog(h.root, U, chat)
      .lines()
      .map((l) => ({ id: l.id, text: l.text, agent: l.agent === true }));

  it("a send at once is logged as the agent's, with the text that went out; a failed send is not logged", async () => {
    const h = harness();
    h.routes.update(U, h.momId, { sendDirect: true, prefix: "[bot]" });
    h.answers.push({ ok: false, reason: "failed" });
    await h.replies.reply("agent-a", h.momId, "not out");
    expect(logged(h)).toEqual([]);
    await h.replies.reply("agent-a", h.momId, "see *you*");
    expect(logged(h)).toEqual([
      { id: "3EB02", text: h.sends[1].text, agent: true },
    ]);
    // The condition: the logged text is the prefixed one.
    expect(h.sends[1].text).not.toBe("see *you*");
  });

  it("a draft the member sends is logged as the agent's once it went out; Don't send logs nothing", async () => {
    const h = harness();
    const kept = await drafted(h, "not this one");
    await h.replies.answer(
      kept,
      { dismissed: false, text: "Don't send" },
      () => {},
    );
    expect(logged(h)).toEqual([]);
    const entry = await drafted(h, "see you at 5");
    await h.replies.answer(entry, sendAnswer, () => {});
    expect(logged(h)).toEqual([
      { id: "3EB01", text: "see you at 5", agent: true },
    ]);
  });

  // The message went out: an answer that says otherwise makes the agent, or
  // the member, send it twice.
  it("a chat log that cannot be written never fails a send that went out, on either path", async () => {
    const h = harness();
    h.flags.logThrows = true;
    const entry = await drafted(h, "see you at 5");
    expect(await h.replies.answer(entry, sendAnswer, () => {})).toMatchObject({
      kind: "deliver",
      outcome: "replied",
    });
    expect(h.routes.update(U, h.dadId, { sendDirect: true }).ok).toBe(true);
    expect(await h.replies.reply("agent-a", h.dadId, "bye")).toEqual({
      ok: true,
      sent: true,
    });
    expect(h.sends.map((s) => s.text)).toEqual(["see you at 5", "bye"]);
    // The own-send filter still has both ids.
    const sent = openIdRing(h.root, U, "sent");
    expect([sent.has("3EB01"), sent.has("3EB02")]).toEqual([true, true]);
  });

  it("an echo logged before the send result is marked the agent's, not logged twice", async () => {
    const h = harness();
    h.routes.update(U, h.momId, { sendDirect: true });
    openChatLog(h.root, U, MOM).append({
      id: "3EB01",
      ts: 1,
      from: "Morgan",
      fromMe: true,
      text: "see you",
    });
    await h.replies.reply("agent-a", h.momId, "see you");
    expect(logged(h)).toEqual([{ id: "3EB01", text: "see you", agent: true }]);
  });
});

// An agent reads its own row's chat (task 682fd65a): the last lines of the
// chat log, oldest first. What reaches the log is inbound.test.ts.
describe("whatsapp replies: read", () => {
  const T = 1_800_000_000_000;
  // n lines m0..m(n-1); m3 is marked the agent's in the log, m5 is only in
  // the sent ring (its echo came first).
  function seed(h: Harness, n: number) {
    const log = openChatLog(h.root, U, MOM);
    for (let i = 0; i < n; i++)
      log.append({
        id: `m${i}`,
        ts: T + i * 1_000,
        from: i % 2 ? "Morgan" : "Mom",
        fromMe: i % 2 === 1,
        text: `text ${i}`,
      });
    log.mark(["m3"], "agent");
    log.mark(["m0", "m1"], "delivered");
    openIdRing(h.root, U, "sent").add("m5");
  }
  const texts = (r: Awaited<ReturnType<WhatsAppReplies["read"]>>) =>
    r.ok ? r.messages.map((m) => m.text) : r;
  const range = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `text ${from + i}`);

  it("the last lines, oldest first: the default count, a limit, and the whole log; each with its sender, ISO time and the agent's mark", () => {
    const h = harness();
    seed(h, 60);
    expect(texts(h.replies.read("agent-a", h.momId, undefined))).toEqual(
      range(60 - WHATSAPP_READ_DEFAULT, 60),
    );
    expect(texts(h.replies.read("agent-a", h.momId, "3"))).toEqual(
      range(57, 60),
    );
    const all = h.replies.read(
      "agent-a",
      h.momId,
      String(WHATSAPP_CHAT_LOG_MAX),
    );
    if (!all.ok) throw new Error(`read refused: ${all.status}`);
    expect(all.messages.map((m) => m.text)).toEqual(range(0, 60));
    expect(all.messages.slice(0, 6)).toEqual([
      { from: "Mom", text: "text 0", at: new Date(T).toISOString() },
      { from: "Morgan", text: "text 1", at: new Date(T + 1_000).toISOString() },
      { from: "Mom", text: "text 2", at: new Date(T + 2_000).toISOString() },
      {
        from: "Morgan",
        text: "text 3",
        at: new Date(T + 3_000).toISOString(),
        agent: true,
      },
      { from: "Mom", text: "text 4", at: new Date(T + 4_000).toISOString() },
      {
        from: "Morgan",
        text: "text 5",
        at: new Date(T + 5_000).toISOString(),
        agent: true,
      },
    ]);
    expect(all.messages.filter((m) => m.agent).map((m) => m.text)).toEqual([
      "text 3",
      "text 5",
    ]);
  });

  // Task cd526c01: the read shows what a delivery shows.
  it("a line that is not plain text has its kind, and a document its name, the agent's own file too", () => {
    const h = harness();
    const log = openChatLog(h.root, U, MOM);
    const line = { ts: T, from: "Mom", fromMe: false, text: "" };
    log.append({ ...line, id: "p", kind: "photo" });
    log.append({ ...line, id: "t", text: "[photo]" });
    log.append({
      ...line,
      id: "d",
      from: "Morgan",
      fromMe: true,
      kind: "file",
      fileName: "plan.pdf",
      agent: true,
    });
    const at = new Date(T).toISOString();
    const read = h.replies.read("agent-a", h.momId, undefined);
    expect(read).toStrictEqual({
      ok: true,
      messages: [
        { from: "Mom", text: "", at, kind: "photo" },
        { from: "Mom", text: "[photo]", at },
        {
          from: "Morgan",
          text: "",
          at,
          kind: "file",
          attachments: [{ name: "plan.pdf" }],
          agent: true,
        },
      ],
    });
  });

  // Part 2. The row can move to another agent, and its log stays: a name
  // means nothing next to another agent's files.
  it("a saved file has its name there only for the agent that got it; where a file is and its key are never in an answer", () => {
    const h = harness();
    const log = openChatLog(h.root, U, MOM);
    const media = {
      type: "image" as const,
      key: Buffer.alloc(32, 0xfb).toString("base64"),
      path: "/v/secret-path",
      host: null,
      mediaType: "image/jpeg",
      size: null,
    };
    const add = (id: string, over: object) =>
      log.append({
        id,
        ts: T,
        from: "Mom",
        fromMe: false,
        text: id,
        media,
        ...over,
      });
    add("p", { kind: "photo" });
    add("d", { kind: "file", fileName: "my bill?.pdf" });
    add("other-p", { kind: "photo" });
    add("other-d", { kind: "file", fileName: "plan.pdf" });
    add("waits", { kind: "photo" });
    const by = (agentId: string, name: string) => ({ agentId, name });
    log.mark(
      ["p", "d", "other-p", "other-d"],
      "delivered",
      new Map([
        ["p", by("agent-a", "photo_2.jpg")],
        ["d", by("agent-a", "my bill_.pdf")],
        ["other-p", by("agent-b", "photo.jpg")],
        ["other-d", by("agent-b", "plan_3.pdf")],
      ]),
    );
    // The condition: the log does hold the file of the line that waits.
    expect(log.lines().at(-1)?.media).toEqual(media);
    const read = h.replies.read("agent-a", h.momId, undefined);
    if (!read.ok) throw new Error(`read refused: ${read.status}`);
    const at = new Date(T).toISOString();
    expect(read.messages).toStrictEqual([
      {
        from: "Mom",
        text: "p",
        at,
        kind: "photo",
        attachments: [{ name: "photo_2.jpg", savedAs: "photo_2.jpg" }],
      },
      {
        from: "Mom",
        text: "d",
        at,
        kind: "file",
        attachments: [{ name: "my bill?.pdf", savedAs: "my bill_.pdf" }],
      },
      { from: "Mom", text: "other-p", at, kind: "photo" },
      {
        from: "Mom",
        text: "other-d",
        at,
        kind: "file",
        attachments: [{ name: "plan.pdf" }],
      },
      { from: "Mom", text: "waits", at, kind: "photo" },
    ]);
  });

  it("a read marks nothing: the lines are delivered later as before", () => {
    const h = harness();
    seed(h, 4);
    const before = openChatLog(h.root, U, MOM).lines();
    expect(h.replies.read("agent-a", h.momId, "100").ok).toBe(true);
    expect(openChatLog(h.root, U, MOM).lines()).toEqual(before);
  });

  it("an empty chat is an empty list; another row's chat is not read", () => {
    const h = harness();
    seed(h, 2);
    expect(h.replies.read("agent-a", h.dadId, undefined)).toEqual({
      ok: true,
      messages: [],
    });
  });

  it("a limit that is not a whole number from 1 to the log's cap is 400", () => {
    const h = harness();
    seed(h, 2);
    for (const limit of [
      "0",
      "-1",
      String(WHATSAPP_CHAT_LOG_MAX + 1),
      "1.5",
      "abc",
      "",
      "1e2",
      " 5",
    ]) {
      const r = h.replies.read("agent-a", h.momId, limit);
      expect({ limit, status: r.ok === false && r.status }).toEqual({
        limit,
        status: 400,
      });
    }
    expect(texts(h.replies.read("agent-a", h.momId, "1"))).toEqual(["text 1"]);
  });

  it("every agent but the row's gets the reply's 404; a row that fails its check is 409", async () => {
    const h = harness();
    seed(h, 2);
    const reply404 = await h.replies.reply("agent-bob", h.momId, "hi");
    for (const [agentId, routeId] of [
      ["agent-std", h.momId],
      ["agent-bob", h.momId],
      ["agent-free", h.momId],
      ["agent-gone", h.momId],
      ["agent-a", "r-none"],
    ])
      expect({
        agentId,
        routeId,
        r: h.replies.read(agentId, routeId, "5"),
      }).toEqual({ agentId, routeId, r: reply404 as never });
    h.agents.set("agent-a", { userId: U, access: "chat", name: "Helper" });
    const dead = h.replies.read("agent-a", h.momId, "5");
    expect(dead.ok === false && [dead.status, dead.code]).toEqual([
      409,
      "messaging_route_dead",
    ]);
  });
});

// Task eea114cc: the agent reads the chat and cannot answer in it.
describe("whatsapp replies: a Read only row", () => {
  it("a reply is 409 messaging_read_only, with no draft and no send; a read still gives the chat; the member's change takes effect at the next reply", async () => {
    const h = harness();
    const got = async () => {
      const r = await h.replies.reply("agent-a", h.momId, "hi");
      return r.ok ? ("askId" in r ? "draft" : "sent") : `${r.status} ${r.code}`;
    };
    openChatLog(h.root, U, MOM).append({
      id: "A1",
      ts: 1,
      from: "Mom",
      fromMe: false,
      text: "are you there?",
    });
    h.routes.update(U, h.momId, { readOnly: true });
    expect(await got()).toBe("409 messaging_read_only");
    expect([h.asks.listAll(), h.sends]).toEqual([[], []]);
    const read = h.replies.read("agent-a", h.momId, "5");
    expect(read.ok && read.messages.map((m) => m.text)).toEqual([
      "are you there?",
    ]);
    // Another agent still learns nothing of the row.
    const other = await h.replies.reply("agent-std", h.momId, "hi");
    expect(other.ok === false && other.status).toBe(404);
    h.routes.update(U, h.momId, { readOnly: false });
    expect(await got()).toBe("draft");
    h.routes.update(U, h.momId, { sendDirect: true });
    expect(await got()).toBe("sent");
    h.routes.update(U, h.momId, { readOnly: true });
    expect(await got()).toBe("409 messaging_read_only");
    expect(h.sends).toHaveLength(1);
  });
});

// A failure of the policy core on the route check (task 00d83732 slice 16,
// D1): every sender.route decision is policy_facts_invalid until restored.
let senderPlanted = false;
function plantSenderFailure(): void {
  const text = shippedPolicyText();
  const at = text.indexOf('@id("sender-facts-invalid")');
  const unless = text.indexOf("unless {", at);
  const end = text.indexOf("};", unless);
  expect([at > 0, unless > at, end > unless]).toEqual([true, true, true]);
  senderPlanted = true;
  setCedarPoliciesForTest(
    `${text.slice(0, unless)}unless { false && (${text.slice(unless + "unless {".length, end)}) ${text.slice(end)}`,
  );
}
afterEach(() => {
  if (senderPlanted) restoreShippedCedarPolicies();
  senderPlanted = false;
  takePolicyEvents();
});

describe("whatsapp replies: a failure of the policy core on the row's agent", () => {
  // MUTANT: a read, a reply or a draft's Send that reads a failure as a
  // dead row (409, "no longer reaches you") or as a live one (dies here).
  it("the read, the reply and a draft's Send answer 500 with the code; nothing goes out, nothing is marked dead, the draft stays open", async () => {
    const h = harness();
    const entry = await drafted(h);
    // The enabling condition: with the rules, the read passes.
    expect(h.replies.read("agent-a", h.momId, "5").ok).toBe(true);
    plantSenderFailure();
    const read = h.replies.read("agent-a", h.momId, "5");
    expect(read.ok === false && [read.status, read.code]).toEqual([
      500,
      "policy_facts_invalid",
    ]);
    const reply = await h.replies.reply("agent-a", h.momId, "hi");
    expect(reply.ok === false && [reply.status, reply.code]).toEqual([
      500,
      "policy_facts_invalid",
    ]);
    const send = await h.replies.answer(entry, sendAnswer, () => {});
    expect(send.kind === "fail" && [send.status, send.code]).toEqual([
      500,
      "policy_facts_invalid",
    ]);
    expect(h.sends).toEqual([]);
    expect(readRoutes(h.root, U).routes.map((r) => r.dead ?? null)).toEqual(
      readRoutes(h.root, U).routes.map(() => null),
    );
    expect(h.asks.get(entry.id)).toBeDefined();
  });
});

// Task 9bc398c2: the asks handler marks the draft "may have gone out" in
// beforeSend, so a Send the office's restart cuts leaves the mark. The module
// calls it once, right before the bridge send and after every check that can
// refuse; an answer that sends nothing never calls it, and a throw stops the
// send.
describe("whatsapp replies: beforeSend", () => {
  // Each call, with how many sends the bridge had then.
  function counted(h: Harness) {
    const calls: number[] = [];
    return { calls, beforeSend: () => void calls.push(h.sends.length) };
  }

  // MUTANT: beforeSend after the bridge send (dies on [0]), or not called
  // when the bridge answers a failure (dies on the failed and unknown cases).
  it("a Send calls it once, before the bridge send, whatever the bridge answers", async () => {
    for (const answer of [
      null,
      { ok: false, reason: "failed" },
      { ok: false, reason: "unknown" },
      { ok: false, reason: "not_linked" },
    ] as const) {
      const h = harness();
      const entry = await drafted(h);
      if (answer) h.answers.push(answer);
      const c = counted(h);
      await h.replies.answer(entry, sendAnswer, c.beforeSend);
      expect([answer?.reason ?? "sent", c.calls, h.sends.length]).toEqual([
        answer?.reason ?? "sent",
        [0],
        1,
      ]);
    }
  });

  // MUTANT: beforeSend at the top of answer, or before the row check (dies
  // on the case that names it).
  it("an answer that sends nothing never calls it: Don't send, other words, a dismiss, Postpone, Rewrite, a refused Send, an unknown app, a Send after one that went out, a failure of the policy core", async () => {
    const cases: [
      string,
      (h: Harness) => Promise<{ entry: AskEntry; input: MessagingAnswerInput }>,
    ][] = [
      [
        "don't send",
        async (h) => ({
          entry: await drafted(h),
          input: { dismissed: false, text: "Don't send" },
        }),
      ],
      [
        "other words",
        async (h) => ({
          entry: await drafted(h),
          input: { dismissed: false, text: "not yet" },
        }),
      ],
      [
        "dismiss",
        async (h) => ({
          entry: await drafted(h),
          input: { dismissed: true, text: undefined },
        }),
      ],
      [
        "postpone",
        async (h) => ({
          entry: await drafted(h),
          input: { dismissed: false, text: "Send", tag: "postpone" },
        }),
      ],
      [
        "rewrite",
        async (h) => ({
          entry: await drafted(h),
          input: { dismissed: false, text: "Send", tag: "rewrite" },
        }),
      ],
      [
        "row gone",
        async (h) => {
          const entry = await drafted(h);
          h.routes.remove(U, h.momId);
          return { entry, input: sendAnswer };
        },
      ],
      [
        "unknown app",
        async (h) => {
          const made = h.asks.create({
            agentId: "agent-a",
            memberUserId: U,
            prompt: "Send to Mom?",
            options: [WHATSAPP_SEND_OPTION, WHATSAPP_DONT_SEND_OPTION],
            messaging: { app: "telegram", routeId: h.momId, text: "hi" },
          });
          if (!made.ok) throw new Error(made.code);
          return { entry: made.entry, input: sendAnswer };
        },
      ],
      [
        "sent before",
        async (h) => {
          const entry = await drafted(h);
          await h.replies.answer(entry, sendAnswer, () => {});
          expect(h.sends).toHaveLength(1);
          return { entry, input: sendAnswer };
        },
      ],
      [
        "policy failure",
        async (h) => {
          const entry = await drafted(h);
          plantSenderFailure();
          return { entry, input: sendAnswer };
        },
      ],
    ];
    // Each case's own path: the outcome, the refusal or the failure code.
    const paths: Record<string, string> = {
      "don't send": "replied",
      "other words": "replied",
      dismiss: "dismissed",
      postpone: "postponed",
      rewrite: "replied",
      "row gone": "messaging_route_gone",
      "unknown app": "messaging_app_unknown",
      "sent before": "replied",
      "policy failure": "policy_facts_invalid",
    };
    for (const [label, make] of cases) {
      const h = harness();
      const { entry, input } = await make(h);
      const before = h.sends.length;
      const c = counted(h);
      const result = await h.replies.answer(entry, input, c.beforeSend);
      if (senderPlanted) restoreShippedCedarPolicies();
      senderPlanted = false;
      // The enabling condition: each case took its own path.
      const path =
        result.kind === "fail"
          ? result.code
          : (result.refusal?.code ?? result.outcome);
      expect([label, c.calls, h.sends.length - before, path]).toEqual([
        label,
        [],
        0,
        paths[label],
      ]);
    }
  });

  // MUTANT: a try/catch around beforeSend that sends anyway (dies on sends).
  it("a beforeSend that throws stops the send, and the throw reaches the caller", async () => {
    const h = harness();
    const entry = await drafted(h);
    let threw = false;
    try {
      await h.replies.answer(entry, sendAnswer, () => {
        throw new Error("EROFS");
      });
    } catch {
      threw = true;
    }
    expect([threw, h.sends.length]).toEqual([true, 0]);
    // Nothing went out, so the next Send still goes.
    await h.replies.answer(entry, sendAnswer, () => {});
    expect(h.sends).toHaveLength(1);
  });
});

// Task 8f46c893: a Send whose reply is out says so to the asks handler
// (`sent`), so the member hears it went out when the agent cannot be told;
// and with the ask's key in the sent ring, an answer that sends nothing
// tells the agent the reply went out, not that it may have.
describe("whatsapp replies: a draft whose Send went out", () => {
  const noSend: [string, MessagingAnswerInput][] = [
    ["Don't send", { dismissed: false, text: WHATSAPP_DONT_SEND_OPTION }],
    ["other words", { dismissed: false, text: "Send it after lunch" }],
    ["dismiss with a note", { dismissed: true, text: "not now" }],
    ["bare dismiss", { dismissed: true, text: undefined }],
    [
      "postpone with words",
      { dismissed: false, text: "after dinner", tag: "postpone" },
    ],
    ["bare postpone", { dismissed: false, text: undefined, tag: "postpone" }],
    [
      "rewrite with words",
      { dismissed: false, text: "Shorter", tag: "rewrite" },
    ],
    ["bare rewrite", { dismissed: false, text: undefined, tag: "rewrite" }],
  ];
  const sentOf = (r: MessagingAnswerResult) =>
    r.kind === "deliver" ? r.sent : "fail";

  it("a Send that goes out and every Send after it carry sent, after a restart and on a marked draft too; nothing else does", async () => {
    const h = harness();
    const entry = await drafted(h);
    const first = await h.replies.answer(entry, sendAnswer, () => {});
    const again = await h.replies.answer(entry, sendAnswer, () => {});
    const restarted = await h
      .make()
      .answer(markedDraft(entry), sendAnswer, () => {});
    expect(h.sends).toHaveLength(1);
    for (const r of [first, again, restarted])
      expect(r).toMatchObject({ kind: "deliver", outcome: "replied" });
    expect([first, again, restarted].map(sentOf)).toEqual([true, true, true]);

    // A marked draft whose Send goes out now.
    const second = await drafted(h);
    const markedSend = await h.replies.answer(
      markedDraft(second),
      sendAnswer,
      () => {},
    );
    expect(h.sends).toHaveLength(2);
    expect(sentOf(markedSend)).toBe(true);

    // No other answer, marked or not, with nothing in the ring.
    const refused: [string, (h: Harness) => void][] = [
      [
        "Send, row re-pointed",
        (h) => void h.routes.update(U, h.momId, { agentId: "agent-std" }),
      ],
      ["Send, agent gone", (h) => void h.agents.delete("agent-a")],
      ["Send, row deleted", (h) => void h.routes.remove(U, h.momId)],
    ];
    const cases: [string, MessagingAnswerInput, ((h: Harness) => void)?][] = [
      ...noSend,
      ...refused.map(
        ([label, change]) =>
          [label, sendAnswer, change] as [
            string,
            MessagingAnswerInput,
            (h: Harness) => void,
          ],
      ),
    ];
    for (const [label, input, change] of cases) {
      const t = harness();
      const draft = await drafted(t);
      change?.(t);
      const plain = await t.replies.answer(draft, input, () => {});
      const marked = await t.replies.answer(
        markedDraft(draft),
        input,
        () => {},
      );
      expect([label, t.sends.length]).toEqual([label, 0]);
      expect([label, plain.kind, marked.kind]).toEqual([
        label,
        "deliver",
        "deliver",
      ]);
      expect([label, sentOf(plain), sentOf(marked)]).toEqual([
        label,
        undefined,
        undefined,
      ]);
    }
  });

  it("after a Send that went out, Don't send, other words, a dismiss, Postpone and Rewrite tell the agent it went out, mark or not; with only the mark, that it may have", async () => {
    const wentOut = wentOutOpening("WhatsApp", '"Mom"');
    const mayHave = mayHaveGoneOutOpening("WhatsApp", '"Mom"');
    // The two openings tell two things apart: neither starts the other.
    expect(wentOut).toContain('"Mom"');
    expect(wentOut.startsWith(mayHave) || mayHave.startsWith(wentOut)).toBe(
      false,
    );
    for (const [label, input] of noSend) {
      const h = harness();
      const entry = await drafted(h);
      // Before the Send: nothing in the ring.
      const fresh = await h.replies.answer(entry, input, () => {});
      const markOnly = await h.replies.answer(
        markedDraft(entry),
        input,
        () => {},
      );
      // The Send goes out; say the agent was not told and the ask stayed
      // open.
      await h.replies.answer(markedDraft(entry), sendAnswer, () => {});
      expect([label, h.sends.length]).toEqual([label, 1]);
      const ringOnly = await h.replies.answer(entry, input, () => {});
      const both = await h.replies.answer(markedDraft(entry), input, () => {});
      // Restarted: the ring is read from disk.
      const restarted = await h.make().answer(entry, input, () => {});
      expect([label, h.sends.length]).toEqual([label, 1]);
      const text = (r: MessagingAnswerResult) =>
        r.kind === "deliver" ? r.text : `fail ${r.code}`;
      expect([label, text(markOnly).startsWith(mayHave)]).toEqual([
        label,
        true,
      ]);
      expect([label, text(markOnly).startsWith(wentOut)]).toEqual([
        label,
        false,
      ]);
      expect([label, text(fresh).startsWith(wentOut)]).toEqual([label, false]);
      for (const [which, r] of [
        ["ring", ringOnly],
        ["ring and mark", both],
        ["restarted", restarted],
      ] as const) {
        expect([label, which, text(r).startsWith(wentOut)]).toEqual([
          label,
          which,
          true,
        ]);
        // The outcome stays, and nothing went out by this answer.
        expect([
          label,
          which,
          r.kind === "deliver" ? r.outcome : null,
          sentOf(r),
        ]).toEqual([
          label,
          which,
          markOnly.kind === "deliver" ? markOnly.outcome : null,
          undefined,
        ]);
        // The member's words and the route id stay where the mark had them.
        const words = input.text?.trim();
        if (words && text(markOnly).includes(words))
          expect([label, which, text(r).includes(words)]).toEqual([
            label,
            which,
            true,
          ]);
        if (text(markOnly).includes(h.momId))
          expect([label, which, text(r).includes(h.momId)]).toEqual([
            label,
            which,
            true,
          ]);
      }
      // Rewrite asks for a new draft on the route, whatever the opening.
      if (input.tag === "rewrite")
        expect([label, text(ringOnly).includes(h.momId)]).toEqual([
          label,
          true,
        ]);
    }
  });
});
