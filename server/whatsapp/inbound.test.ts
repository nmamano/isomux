// WhatsApp messages from routed chats to agents (task d03a61d8, slice 2):
// what is dropped, what is only context, how a burst makes one delivery, the
// sender names the agent sees, the dead-row check, and that a failing
// delivery never escapes a timer. Fake clock and fake delivery; the block is
// the real one, parsed back. The chat log is the real one on a temp
// STATE_ROOT (task 682fd65a): a second harness over the same root is a
// restart.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  WHATSAPP_BURST_MAX_MS,
  WHATSAPP_BURST_QUIET_MS,
  WHATSAPP_DOWNLOADS_MAX,
  WHATSAPP_FILES_WAIT_MS,
  WHATSAPP_MAX_AGE_MS,
  createWhatsAppInbound,
} from "./inbound.ts";
import { openChatLog } from "./chat-log.ts";
import { POLICY_ENGINE_ERROR } from "../policy/core.ts";
import * as senders from "../policy/senders.ts";
import { ensureMemberDir, removeMemberDir } from "./store.ts";
import { WHATSAPP_UNKNOWN_SENDER, buildWhatsAppBlock } from "./block.ts";
import type { BridgeMessage, WhatsAppMediaRef } from "./protocol.ts";
import type { IdRing } from "./routes-store.ts";
import type { Attachment } from "../../shared/types.ts";
import type {
  WhatsAppRoute,
  WhatsAppRouteDead,
} from "../../shared/whatsapp.ts";

const U = "u-alice";
const MOM = "447700900123@s.whatsapp.net";
const FAMILY = "120363000000000001@g.us";
const T0 = 1_800_000_000_000;
const LINKED_AT = T0 - 60 * 60_000;

// Synchronous timers: only a wait for a file has promises (settle below).
class Clock {
  t = T0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers.delete(h as number);
  };
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.timers)
        if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function ring(): IdRing & { ids: Set<string> } {
  const ids = new Set<string>();
  return { ids, has: (id) => ids.has(id), add: (id) => void ids.add(id) };
}

const ROUTES: Record<string, WhatsAppRoute> = {
  [MOM]: {
    id: "r-mom",
    chat: MOM,
    group: false,
    name: "Mom",
    agentId: "agent-a",
    createdAt: 1,
  },
  [FAMILY]: {
    id: "r-fam",
    chat: FAMILY,
    group: true,
    name: "Family",
    agentId: "agent-a",
    trigger: "mention",
    createdAt: 1,
  },
};

interface Line {
  from: string;
  text: string;
  kind?: string;
  attachments?: { name: string; savedAs?: string }[];
  context?: true;
}

// A download that was asked for; the test answers it.
interface Download {
  path: string;
  // The file's text; null as when it could not be fetched.
  answer(text: string | null): Promise<void>;
  fail(): Promise<void>;
}
// Every promise that can go on has gone on.
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

type Ring = ReturnType<typeof ring>;

// `from` is an earlier harness: the same state root and id rings, a new
// inbound and clock at its time (the office restarted).
function harness(from?: { root: string; seen: Ring; sent: Ring; t: number }) {
  const clock = new Clock();
  if (from) clock.t = from.t;
  const seen = from?.seen ?? ring();
  const sent = from?.sent ?? ring();
  let root = from?.root;
  if (!root) {
    root = mkdtempSync(join(tmpdir(), "t-682fd65a-inbound-"));
    roots.push(root);
    ensureMemberDir(root, U);
  }
  const stateRoot = root;
  const h = {
    clock,
    seen,
    sent,
    root: stateRoot,
    routes: { ...ROUTES } as Record<string, WhatsAppRoute>,
    dead: null as WhatsAppRouteDead | null | { failure: string },
    linkedAt: LINKED_AT as number | null,
    deliverThrows: false,
    // The agent refuses the delivery.
    refuses: false,
    // In the order they were asked for.
    downloads: [] as Download[],
    // The agent's files, as the office keeps them.
    saves: [] as { agentId: string; filename: string; text: string }[],
    saveFails: false,
    // Per delivery: its agent and the files with it, by name.
    files: [] as { agentId: string; names: string[] }[],
    // Company sign-in paused the member, now.
    paused: false,
    deliveries: [] as {
      userId: string;
      routeId: string;
      lines: Line[];
    }[],
    // Every delivery's text before the data block, in order.
    heads: [] as string[],
    checks: 0,
  };
  const inbound = createWhatsAppInbound({
    clock,
    route: (userId, chat) => (userId === U ? (h.routes[chat] ?? null) : null),
    linkedAt: () => h.linkedAt,
    seen: () => seen,
    sent: () => sent,
    chatLog: (userId, chat) => openChatLog(stateRoot, userId, chat),
    check: () => {
      h.checks++;
      return h.dead as WhatsAppRouteDead | null;
    },
    memberName: () => "Morgan",
    paused: () => h.paused,
    download: (ref) =>
      new Promise((resolve, reject) => {
        h.downloads.push({
          path: ref.path,
          answer: (text) => {
            resolve(text === null ? null : new TextEncoder().encode(text));
            return settle();
          },
          fail: () => {
            reject(new Error("the download failed"));
            return settle();
          },
        });
      }),
    // As saveFile (server/persistence/uploads.ts): a name that is taken gets
    // a number.
    saveFile: (agentId, name, bytes): Attachment | null => {
      if (h.saveFails) return null;
      const taken = (f: string) =>
        h.saves.some((s) => s.agentId === agentId && s.filename === f);
      let filename = name;
      for (let i = 2; taken(filename); i++)
        filename = name.replace(/(\.[^.]*)?$/, (ext) => `_${i}${ext}`);
      h.saves.push({
        agentId,
        filename,
        text: new TextDecoder().decode(bytes),
      });
      return {
        filename,
        originalName: name,
        mediaType: "x/y",
        size: bytes.length,
      };
    },
    deliver: (userId, route, text, attachments) => {
      if (h.deliverThrows) throw new Error("queue full");
      if (h.refuses) return false;
      h.files.push({
        agentId: route.agentId,
        names: attachments.map((a) => a.filename).sort(),
      });
      h.heads.push(text.split("<messaging-data>")[0]);
      const json = text
        .split("<messaging-data>\n")[1]
        .split("\n</messaging-data>")[0];
      h.deliveries.push({
        userId,
        routeId: route.id,
        lines: (JSON.parse(json) as { messages: Line[] }).messages,
      });
      return true;
    },
  });
  let n = 0;
  const msg = (over: Partial<BridgeMessage> = {}): BridgeMessage => ({
    ev: "message",
    id: `m${++n}`,
    chat: MOM,
    group: false,
    ts: clock.now(),
    fromMe: false,
    sender: MOM,
    senderName: "Mom (saved)",
    senderPhone: "447700900123",
    text: `text ${n}`,
    mentionsMe: false,
    quotedId: null,
    ...over,
  });
  const groupMsg = (over: Partial<BridgeMessage> = {}) =>
    msg({
      chat: FAMILY,
      group: true,
      sender: "447700900456@s.whatsapp.net",
      senderName: "Aunt Jo",
      senderPhone: "447700900456",
      ...over,
    });
  // A photo whose file is at /<id>.
  const media = (id: string): WhatsAppMediaRef => ({
    type: "image",
    key: Buffer.alloc(32, 0xfb).toString("base64"),
    path: `/${id}`,
    host: null,
    mediaType: "image/jpeg",
    size: 5,
  });
  const photo = (id: string, over: Partial<BridgeMessage> = {}) =>
    msg({ id, text: "", kind: "photo", media: media(id), ...over });
  const groupPhoto = (id: string, over: Partial<BridgeMessage> = {}) =>
    groupMsg({ id, text: "", kind: "photo", media: media(id), ...over });
  const asked = () => h.downloads.map((d) => d.path);
  const texts = () => h.deliveries.map((d) => d.lines.map((l) => l.text));
  // The chat's log as on disk.
  const logged = (chat = MOM) => openChatLog(stateRoot, U, chat).lines();
  // The same office after a restart.
  const restart = () => harness({ root: stateRoot, seen, sent, t: clock.t });
  return {
    h,
    inbound,
    msg,
    groupMsg,
    photo,
    groupPhoto,
    media,
    asked,
    texts,
    logged,
    restart,
  };
}

describe("whatsapp inbound: a contact", () => {
  it("one message is delivered once the chat is quiet, from the row's name, and marked seen then", () => {
    const { h, inbound, msg } = harness();
    inbound.onMessage(U, msg({ id: "m-a", text: "lunch on Sunday?" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS - 1);
    expect(h.deliveries).toEqual([]);
    expect(h.seen.has("m-a")).toBe(false);
    h.clock.advance(1);
    expect(h.deliveries).toEqual([
      {
        userId: U,
        routeId: "r-mom",
        // The row's name, not the contact's saved or WhatsApp name.
        lines: [{ from: "Mom", text: "lunch on Sunday?" }],
      },
    ]);
    expect(h.seen.has("m-a")).toBe(true);
  });

  it("a burst within the quiet time is one delivery; a longer gap makes two", () => {
    const { h, inbound, msg, texts } = harness();
    for (let i = 0; i < 3; i++) {
      inbound.onMessage(U, msg({ text: `a${i}` }));
      h.clock.advance(2_000);
    }
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    inbound.onMessage(U, msg({ text: "b0" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS + 1_000);
    inbound.onMessage(U, msg({ text: "c0" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(texts()).toEqual([["a0", "a1", "a2"], ["b0"], ["c0"]]);
  });

  it("a chat that never goes quiet is delivered at the longest wait after its first message", () => {
    const { h, inbound, msg } = harness();
    const step = WHATSAPP_BURST_QUIET_MS - 1_000;
    const start = h.clock.now();
    while (
      h.deliveries.length === 0 &&
      h.clock.now() - start < 2 * WHATSAPP_BURST_MAX_MS
    ) {
      inbound.onMessage(U, msg());
      h.clock.advance(step);
    }
    expect(h.deliveries).toHaveLength(1);
    const delivered = h.deliveries[0].lines.length;
    expect(delivered).toBe(Math.ceil(WHATSAPP_BURST_MAX_MS / step));
    expect(h.clock.now() - start).toBeLessThanOrEqual(
      WHATSAPP_BURST_MAX_MS + step,
    );
  });

  it("drops an unrouted chat, a seen id, a message from before the link, and everything when not linked", () => {
    const { h, inbound, msg, logged } = harness();
    h.seen.add("m-old");
    const dropped = (linkedAt: number | null, m: BridgeMessage, userId = U) => {
      h.linkedAt = linkedAt;
      inbound.onMessage(userId, m);
      h.clock.advance(WHATSAPP_BURST_MAX_MS);
      expect({ text: m.text, delivered: h.deliveries.length }).toEqual({
        text: m.text,
        delivered: 0,
      });
    };
    dropped(
      LINKED_AT,
      msg({ chat: "447700900999@s.whatsapp.net", text: "stranger" }),
    );
    dropped(LINKED_AT, msg({ text: "another member's chat" }), "u-bob");
    dropped(LINKED_AT, msg({ id: "m-old", text: "again" }));
    dropped(LINKED_AT, msg({ ts: LINKED_AT - 1, text: "before the link" }));
    dropped(null, msg({ text: "not linked" }));
    expect([...h.seen.ids]).toEqual(["m-old"]);
    // Nothing dropped is logged either.
    expect(logged()).toEqual([]);

    // The condition: the same harness does deliver a fresh routed message.
    h.linkedAt = LINKED_AT;
    inbound.onMessage(U, msg({ text: "fresh" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines.map((l) => l.text))).toEqual([
      ["fresh"],
    ]);
  });

  it("the member's own phone text is context for the next delivery, never one of its own; an agent's own send is logged as the agent's and never delivered", () => {
    const { h, inbound, msg, logged } = harness();
    h.sent.add("m-agent");
    inbound.onMessage(
      U,
      msg({ id: "m-agent", fromMe: true, text: "agent reply" }),
    );
    inbound.onMessage(
      U,
      msg({ id: "m-own", fromMe: true, text: "I'll ask my agent" }),
    );
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);
    expect(logged().map((l) => [l.id, l.agent === true])).toEqual([
      ["m-agent", true],
      ["m-own", false],
    ]);

    inbound.onMessage(U, msg({ text: "ok, ask it" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Morgan", text: "I'll ask my agent", context: true },
        { from: "Mom", text: "ok, ask it" },
      ],
    ]);

    // Context goes once: the next delivery does not repeat it.
    inbound.onMessage(U, msg({ text: "thanks" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries[1].lines).toEqual([{ from: "Mom", text: "thanks" }]);
  });

  it("context has no line cap below the log's and no age limit: every line since the last delivery goes", () => {
    const { h, inbound, msg } = harness();
    for (let i = 0; i < 30; i++)
      inbound.onMessage(U, msg({ fromMe: true, text: `own ${i}` }));
    // Two days pass before the contact writes.
    h.clock.advance(2 * WHATSAPP_MAX_AGE_MS);
    inbound.onMessage(U, msg({ text: "go" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries).toHaveLength(1);
    const lines = h.deliveries[0].lines;
    expect(lines.filter((l) => l.context).map((l) => l.text)).toEqual(
      Array.from({ length: 30 }, (_, i) => `own ${i}`),
    );
    expect(lines.at(-1)).toEqual({ from: "Mom", text: "go" });
  });

  it("a message over a day old when it arrives is logged but never counts: it goes as context with the next line that does", () => {
    const { h, inbound, msg, logged } = harness();
    // Linked before it was sent: only its age keeps it from counting.
    h.linkedAt = h.clock.now() - 2 * WHATSAPP_MAX_AGE_MS;
    const old = msg({
      id: "m-late",
      ts: h.clock.now() - WHATSAPP_MAX_AGE_MS - 1,
      text: "sent yesterday",
    });
    inbound.onMessage(U, old);
    h.clock.advance(10 * WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);
    expect(logged().map((l) => l.id)).toEqual(["m-late"]);

    // The condition: a fresh message from the same contact counts.
    inbound.onMessage(U, msg({ text: "today" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Mom", text: "sent yesterday", context: true },
        { from: "Mom", text: "today" },
      ],
    ]);
  });
});

// The chat log keeps what the office's memory loses at a restart (task
// 682fd65a): the next delivery carries every line since the last one.
describe("whatsapp inbound: a restart", () => {
  it("context logged before a restart goes with the first delivery after it", () => {
    const { inbound, msg, restart } = harness();
    inbound.onMessage(U, msg({ fromMe: true, text: "I told Mom yes" }));
    inbound.onMessage(U, msg({ fromMe: true, text: "and Sunday" }));
    // The office stops: context alone delivers nothing.
    inbound.flushAll();

    const after = restart();
    after.inbound.onMessage(U, after.msg({ id: "m-new", text: "great" }));
    after.h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(after.h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Morgan", text: "I told Mom yes", context: true },
        { from: "Morgan", text: "and Sunday", context: true },
        { from: "Mom", text: "great" },
      ],
    ]);
  });

  it("a delivered line is not delivered again after a restart", () => {
    const { h, inbound, msg, restart } = harness();
    inbound.onMessage(U, msg({ id: "m-a", text: "first" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries).toHaveLength(1);

    const after = restart();
    after.inbound.onMessage(U, after.msg({ id: "m-b", text: "second" }));
    after.h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(after.h.deliveries.map((d) => d.lines)).toEqual([
      [{ from: "Mom", text: "second" }],
    ]);
  });

  it("a line that counted in a burst cut by a crash goes as context with the next delivery", () => {
    const { inbound, msg, restart } = harness();
    inbound.onMessage(U, msg({ id: "m-a", text: "are you there?" }));
    // A crash: no flushAll, the timers die with the process.

    const after = restart();
    after.h.clock.advance(10 * WHATSAPP_BURST_MAX_MS);
    expect(after.h.deliveries).toEqual([]);
    after.inbound.onMessage(U, after.msg({ id: "m-b", text: "hello?" }));
    after.h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(after.h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Mom", text: "are you there?", context: true },
        { from: "Mom", text: "hello?" },
      ],
    ]);
  });

  it("a redelivery of a logged id after a restart is not logged or delivered twice", () => {
    const { inbound, msg, logged, restart } = harness();
    const m = msg({ id: "m-a", fromMe: true, text: "context once" });
    inbound.onMessage(U, m);
    const after = restart();
    after.inbound.onMessage(U, m);
    expect(logged().map((l) => l.id)).toEqual(["m-a"]);
    after.inbound.onMessage(U, after.msg({ id: "m-b", text: "go" }));
    after.h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(after.texts()).toEqual([["context once", "go"]]);
  });
});

describe("whatsapp inbound: a group", () => {
  it("with trigger mention: only a mention or a reply to an agent's message wakes the agent; the rest is context", () => {
    const { h, inbound, groupMsg } = harness();
    h.sent.add("m-agent-said");
    inbound.onMessage(U, groupMsg({ text: "who is cooking?" }));
    inbound.onMessage(
      U,
      groupMsg({ text: "a reply to someone else", quotedId: "m-other" }),
    );
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);

    inbound.onMessage(
      U,
      groupMsg({ text: "@agent what do we need?", mentionsMe: true }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Aunt Jo", text: "who is cooking?", context: true },
        { from: "Aunt Jo", text: "a reply to someone else", context: true },
        { from: "Aunt Jo", text: "@agent what do we need?" },
      ],
    ]);

    inbound.onMessage(
      U,
      groupMsg({ text: "and wine", quotedId: "m-agent-said" }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries[1].lines).toEqual([
      { from: "Aunt Jo", text: "and wine" },
    ]);
  });

  it("with trigger all: every message counts", () => {
    const { h, inbound, groupMsg } = harness();
    h.routes[FAMILY] = { ...ROUTES[FAMILY], trigger: "all" };
    inbound.onMessage(U, groupMsg({ text: "hello all" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [{ from: "Aunt Jo", text: "hello all" }],
    ]);
  });

  it("names a participant by the member's saved name, else the number, else a neutral name: never a LID as a number", () => {
    const { h, inbound, groupMsg } = harness();
    h.routes[FAMILY] = { ...ROUTES[FAMILY], trigger: "all" };
    inbound.onMessage(U, groupMsg({ text: "saved" }));
    inbound.onMessage(U, groupMsg({ senderName: null, text: "number" }));
    inbound.onMessage(
      U,
      groupMsg({
        sender: "98765432109876@lid",
        senderName: null,
        senderPhone: null,
        text: "lid only",
      }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries[0].lines.map((l) => l.from)).toEqual([
      "Aunt Jo",
      "+447700900456",
      WHATSAPP_UNKNOWN_SENDER,
    ]);
    expect(JSON.stringify(h.deliveries)).not.toContain("98765432109876");
  });
});

describe("whatsapp inbound: the row and the office", () => {
  it("a row whose agent fails the check delivers nothing", () => {
    const { h, inbound, msg } = harness();
    h.dead = "agent_not_yours";
    inbound.onMessage(U, msg({ text: "hi" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.checks).toBeGreaterThan(0);
    expect(h.deliveries).toEqual([]);
  });

  // A failure of the policy core on the check (task 00d83732 slice 16):
  // nothing is delivered, and the lines stay undelivered in the chat log, so
  // they go with the next delivery. MUTANT: a flush that reads a failure as
  // live (dies on the first list), or marks the lines delivered (dies on the
  // second).
  it("a failure of the check delivers nothing, and its lines go with the next delivery", () => {
    const { h, inbound, msg } = harness();
    h.dead = { failure: "policy_facts_invalid" };
    inbound.onMessage(U, msg({ text: "held" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.checks).toBeGreaterThan(0);
    expect(h.deliveries).toEqual([]);
    h.dead = null;
    inbound.onMessage(U, msg({ text: "next" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries.map((d) => d.lines.map((l) => l.text))).toEqual([
      ["held", "next"],
    ]);
  });

  it("the office stopping delivers every pending burst at once; a gone link drops them", () => {
    const { h, inbound, msg, groupMsg } = harness();
    inbound.onMessage(U, msg({ text: "pending" }));
    inbound.onMessage(U, groupMsg({ text: "@agent too", mentionsMe: true }));
    inbound.flushAll();
    expect(h.deliveries.map((d) => d.routeId).sort()).toEqual([
      "r-fam",
      "r-mom",
    ]);
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toHaveLength(2);

    inbound.onMessage(U, msg({ text: "after unlink" }));
    inbound.dropMember(U);
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toHaveLength(2);
  });

  it("a delivery that throws never escapes the timer, and the next one works and carries the undelivered line as context", () => {
    const { h, inbound, msg } = harness();
    h.deliverThrows = true;
    inbound.onMessage(U, msg({ text: "not taken" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    h.deliverThrows = false;
    inbound.onMessage(U, msg({ text: "next" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Mom", text: "not taken", context: true },
        { from: "Mom", text: "next" },
      ],
    ]);
  });
});

// The head of a delivery follows the row's Send step (task 70fae82c).
describe("whatsapp inbound: the reply mode", () => {
  it("a row that sends at once is delivered with the send-at-once head, as the row is at delivery", () => {
    const { h, inbound, msg } = harness();
    const headOf = (direct: boolean) =>
      buildWhatsAppBlock({
        routeId: "r-mom",
        memberName: "Morgan",
        direct,
        lines: [],
        reservedChars: 0,
      }).split("<messaging-data>")[0];
    // The condition: the two heads differ.
    expect(headOf(true)).not.toBe(headOf(false));

    inbound.onMessage(U, msg());
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    h.routes[MOM] = { ...ROUTES[MOM], sendDirect: true };
    inbound.onMessage(U, msg());
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.heads).toEqual([headOf(false), headOf(true)]);
  });

  it("the head names the row's prefix, as the row is at delivery", () => {
    const { h, inbound, msg } = harness();
    inbound.onMessage(U, msg());
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    inbound.onMessage(U, msg());
    h.routes[MOM] = { ...ROUTES[MOM], prefix: "Zed:" };
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.heads.map((head) => head.includes('"Zed:"'))).toEqual([
      false,
      true,
    ]);
  });

  // Task eea114cc: as on a Read only Discord route, the one way out is the
  // step that asks the member (the kind and the route's id are what the agent
  // sends back).
  it("a Read only row is delivered, and its head points at the messaging-route step in place of a reply", () => {
    const { h, inbound, msg } = harness();
    const linesWith = (words: string) =>
      (h.heads.at(-1) ?? "").split("\n").filter((l) => l.includes(words));
    inbound.onMessage(U, msg());
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect([
      linesWith("messaging_reply").length,
      linesWith("messaging-route").length,
    ]).toEqual([1, 0]);
    h.routes[MOM] = { ...ROUTES[MOM], readOnly: true };
    inbound.onMessage(U, msg({ text: "again" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines.map((l) => l.text))[1]).toEqual([
      "again",
    ]);
    expect(linesWith("messaging_reply")).toEqual([]);
    const pointers = linesWith("messaging-route");
    expect(pointers).toHaveLength(1);
    expect(pointers[0]).toContain("r-mom");
  });
});

// A row can let the member's own messages reach the agent (task 610f7756).
// The agent's own sends come back as the member's messages too, and the
// bridge can report one before its id reaches the sent ring.
describe("whatsapp inbound: own messages", () => {
  it("on a row with own messages, the member's text counts, from the member's name; without, the same text stays context", () => {
    const { h, inbound, msg } = harness();
    h.routes[MOM] = { ...ROUTES[MOM], ownMessages: true };
    inbound.onMessage(U, msg({ fromMe: true, text: "note to my agent" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [{ from: "Morgan", text: "note to my agent" }],
    ]);

    // The condition: the same text on the default row delivers nothing.
    h.routes[MOM] = { ...ROUTES[MOM] };
    inbound.onMessage(U, msg({ fromMe: true, text: "only context" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toHaveLength(1);
  });

  it("in a group with the mention trigger, the member's own text counts without a mention; other members still need one", () => {
    const { h, inbound, groupMsg } = harness();
    h.routes[FAMILY] = { ...ROUTES[FAMILY], ownMessages: true };
    inbound.onMessage(U, groupMsg({ text: "who is cooking?" }));
    inbound.onMessage(U, groupMsg({ fromMe: true, text: "agent, plan it" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(
      h.deliveries.map((d) => d.lines.map((l) => [l.text, !!l.context])),
    ).toEqual([
      [
        ["who is cooking?", true],
        ["agent, plan it", false],
      ],
    ]);
  });

  it("an agent's send whose id reaches the sent ring after it arrived is not delivered; alone, it delivers nothing and the context waits for the next line that counts", () => {
    const { h, inbound, groupMsg, logged } = harness();
    h.routes[FAMILY] = { ...ROUTES[FAMILY], ownMessages: true };
    inbound.onMessage(U, groupMsg({ id: "m-ctx", text: "who is cooking?" }));
    // The echo of the agent's own send, before the bridge's "sent" event.
    inbound.onMessage(
      U,
      groupMsg({ id: "m-echo", fromMe: true, text: "I will plan it" }),
    );
    h.sent.add("m-echo");
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);
    // The flush found it in the sent ring: the log says it is the agent's.
    expect(
      logged(FAMILY).map((l) => [l.id, l.agent === true, l.delivered === true]),
    ).toEqual([
      ["m-ctx", false, false],
      ["m-echo", true, false],
    ]);
    // No timer runs for it any more: much later, still nothing.
    h.clock.advance(10 * WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);

    inbound.onMessage(
      U,
      groupMsg({ id: "m-go", text: "@me thanks", mentionsMe: true }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(
      h.deliveries.map((d) => d.lines.map((l) => [l.text, !!l.context])),
    ).toEqual([
      [
        ["who is cooking?", true],
        ["@me thanks", false],
      ],
    ]);
  });

  it("after a burst of context and an echo, a chat that never goes quiet is still delivered at the longest wait", () => {
    const { h, inbound, groupMsg } = harness();
    h.routes[FAMILY] = { ...ROUTES[FAMILY], ownMessages: true };
    inbound.onMessage(U, groupMsg({ text: "who is cooking?" }));
    inbound.onMessage(
      U,
      groupMsg({ id: "m-echo", fromMe: true, text: "I will plan it" }),
    );
    h.sent.add("m-echo");
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries).toEqual([]);

    const step = WHATSAPP_BURST_QUIET_MS - 1_000;
    const start = h.clock.now();
    while (
      h.deliveries.length === 0 &&
      h.clock.now() - start < 2 * WHATSAPP_BURST_MAX_MS
    ) {
      inbound.onMessage(U, groupMsg({ mentionsMe: true }));
      h.clock.advance(step);
    }
    expect(h.deliveries).toHaveLength(1);
    expect(h.clock.now() - start).toBeLessThanOrEqual(
      WHATSAPP_BURST_MAX_MS + step,
    );
  });

  it("an echo in a burst with the member's own text: the member's text goes, the echo does not", () => {
    const { h, inbound, msg } = harness();
    h.routes[MOM] = { ...ROUTES[MOM], ownMessages: true };
    inbound.onMessage(U, msg({ id: "m-own", fromMe: true, text: "remind me" }));
    inbound.onMessage(
      U,
      msg({ id: "m-echo", fromMe: true, text: "Reminder set" }),
    );
    h.sent.add("m-echo");
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [{ from: "Morgan", text: "remind me" }],
    ]);
  });
});

// sender.echo (task 00d83732 slice 24): a failure of the policy core at the
// agent's-own-send check. onMessage keeps the line as a plain line that
// does not count (nothing wakes, nothing is lost); the flush delivers
// nothing and marks nothing, so its lines wait for the next delivery.
// Grids: server/policy/senders-match.test.ts.
describe("whatsapp inbound: a failure at the agent's-own-send check", () => {
  const real = senders.echoAllowed;
  // Fails while state.failing, or only on an own message while
  // state.failingOwn.
  const failingEcho = () => {
    const state = { failing: true, failingOwn: false };
    const spy = spyOn(senders, "echoAllowed").mockImplementation((own) =>
      state.failing || (state.failingOwn && own)
        ? POLICY_ENGINE_ERROR
        : real(own),
    );
    return { state, spy };
  };
  const flags = (lines: { id: string; delivered?: true; agent?: true }[]) =>
    lines.map((l) => [l.id, l.delivered === true, l.agent === true]);

  it("onMessage logs the line as a plain one that does not count; the next delivery carries it as context", () => {
    const { h, inbound, msg, logged } = harness();
    const { state, spy } = failingEcho();
    try {
      inbound.onMessage(U, msg({ id: "m-fail", text: "while it fails" }));
      expect(spy).toHaveBeenCalled();
      // The check answers again before any flush: a counted line would be
      // delivered now. It does not count, so nothing wakes.
      state.failing = false;
      h.clock.advance(WHATSAPP_BURST_MAX_MS);
      expect(h.deliveries).toEqual([]);
      expect(flags(logged())).toEqual([["m-fail", false, false]]);
      inbound.onMessage(U, msg({ id: "m-next", text: "after" }));
      h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    } finally {
      spy.mockRestore();
    }
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Mom", text: "while it fails", context: true },
        { from: "Mom", text: "after" },
      ],
    ]);
  });

  it("a failure on one line: the flush delivers and marks nothing; the next flush delivers the lines and marks the late echo", () => {
    const { h, inbound, msg, logged } = harness();
    const { state, spy } = failingEcho();
    state.failing = false;
    try {
      // The member's own phone text whose id the bridge reports later as
      // the agent's send: a late echo.
      inbound.onMessage(U, msg({ id: "m-late", fromMe: true, text: "late" }));
      h.sent.add("m-late");
      inbound.onMessage(U, msg({ id: "m-b", text: "b" }));
      // Only the late echo's check fails: "b" would go without the rule.
      state.failingOwn = true;
      h.clock.advance(WHATSAPP_BURST_MAX_MS);
      expect(spy).toHaveBeenCalledWith(true);
      expect(h.deliveries).toEqual([]);
      expect(flags(logged())).toEqual([
        ["m-late", false, false],
        ["m-b", false, false],
      ]);
      state.failingOwn = false;
      inbound.onMessage(U, msg({ id: "m-c", text: "c" }));
      h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    } finally {
      spy.mockRestore();
    }
    expect(h.deliveries.map((d) => d.lines.map((l) => l.text))).toEqual([
      ["b", "c"],
    ]);
    expect(flags(logged())).toEqual([
      ["m-late", false, true],
      ["m-b", true, false],
      ["m-c", true, false],
    ]);
  });
});

describe("whatsapp inbound: a pause of company sign-in", () => {
  it("a burst that waits when the pause begins is not delivered, and goes as context with the next message after it", () => {
    const { h, inbound, msg, logged } = harness();
    inbound.onMessage(U, msg({ text: "waits" }));
    h.paused = true;
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    // The bridge had it before it ended.
    inbound.onMessage(U, msg({ text: "in the pause" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);
    expect(logged().map((l) => [l.text, !!l.delivered])).toEqual([
      ["waits", false],
      ["in the pause", false],
    ]);
    h.paused = false;
    inbound.onMessage(U, msg({ text: "after" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries.map((d) => d.lines)).toEqual([
      [
        { from: "Mom", text: "waits", context: true },
        { from: "Mom", text: "in the pause", context: true },
        { from: "Mom", text: "after" },
      ],
    ]);
  });
});

// Task cd526c01.
describe("whatsapp inbound: messages that are not plain text", () => {
  it("a photo alone wakes the agent, a document brings its name, and the log keeps both", () => {
    const { h, inbound, msg, logged } = harness();
    inbound.onMessage(U, msg({ id: "m-p", text: "", kind: "photo" }));
    inbound.onMessage(
      U,
      msg({ id: "m-d", text: "to pay", kind: "file", fileName: "bill.pdf" }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toStrictEqual([
      [
        { from: "Mom", text: "", kind: "photo" },
        {
          from: "Mom",
          text: "to pay",
          kind: "file",
          attachments: [{ name: "bill.pdf" }],
        },
      ],
    ]);
    expect(
      logged().map((l) => [l.id, l.text, l.kind, l.fileName, l.delivered]),
    ).toEqual([
      ["m-p", "", "photo", undefined, true],
      ["m-d", "to pay", "file", "bill.pdf", true],
    ]);
  });

  it("in a group that waits for a mention, a photo without one is context for a captioned photo with one", () => {
    const { h, inbound, groupMsg } = harness();
    inbound.onMessage(U, groupMsg({ text: "", kind: "photo" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);
    inbound.onMessage(
      U,
      groupMsg({ text: "@me see", kind: "photo", mentionsMe: true }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toStrictEqual([
      [
        { from: "Aunt Jo", text: "", kind: "photo", context: true },
        { from: "Aunt Jo", text: "@me see", kind: "photo" },
      ],
    ]);
  });

  it("a file the bridge sent for an agent is the agent's before its id is in the sent ring, also past the longest wait; the member's own photo is delivered", () => {
    const { h, inbound, msg, logged } = harness();
    h.routes[MOM] = { ...ROUTES[MOM], ownMessages: true };
    inbound.onMessage(
      U,
      msg({
        id: "m-echo",
        fromMe: true,
        text: "",
        kind: "file",
        fileName: "plan.pdf",
        ownSend: true,
      }),
    );
    h.clock.advance(2 * WHATSAPP_BURST_MAX_MS);
    expect(h.deliveries).toEqual([]);
    expect(h.sent.has("m-echo")).toBe(false);
    inbound.onMessage(
      U,
      msg({ id: "m-own", fromMe: true, text: "", kind: "photo" }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    expect(h.deliveries.map((d) => d.lines)).toStrictEqual([
      [{ from: "Morgan", text: "", kind: "photo" }],
    ]);
    expect(
      logged().map((l) => [l.id, l.fileName, l.agent, l.delivered]),
    ).toEqual([
      ["m-echo", "plan.pdf", true, undefined],
      ["m-own", undefined, undefined, true],
    ]);
  });
});

// Part 2: a delivery waits for its files. The office fetches them when a
// message is about to reach the agent, and never for one that is not.
describe("whatsapp inbound: the files of messages", () => {
  // What the log says of each line's file.
  const fileOf = (
    l: ReturnType<ReturnType<typeof openChatLog>["lines"]>[0],
  ) => [l.id, l.delivered === true, l.media?.path ?? null, l.saved ?? null];

  it("the files of the lines that count and of the context are fetched after the burst and go with one delivery, each with its saved name; then the log holds no key", async () => {
    const { h, inbound, msg, photo, media, asked, logged } = harness();
    inbound.onMessage(U, photo("m-ctx", { fromMe: true }));
    inbound.onMessage(U, photo("m-p", { text: "the menu" }));
    inbound.onMessage(
      U,
      msg({
        id: "m-d",
        text: "to pay",
        kind: "file",
        fileName: "bill.pdf",
        media: { ...media("m-d"), type: "document" },
      }),
    );
    h.clock.advance(WHATSAPP_BURST_QUIET_MS - 1);
    await settle();
    expect(h.downloads).toEqual([]);
    h.clock.advance(1);
    await settle();
    expect(asked().sort()).toEqual(["/m-ctx", "/m-d", "/m-p"]);
    // Answered in another order than the messages.
    const by = (path: string) => h.downloads.find((d) => d.path === path)!;
    await by("/m-d").answer("the bill");
    await by("/m-p").answer("the menu");
    expect(h.deliveries).toEqual([]);
    await by("/m-ctx").answer("the context");
    expect(h.deliveries.map((d) => d.lines)).toStrictEqual([
      [
        {
          from: "Morgan",
          text: "",
          kind: "photo",
          attachments: [{ name: "photo_2.jpg", savedAs: "photo_2.jpg" }],
          context: true,
        },
        {
          from: "Mom",
          text: "the menu",
          kind: "photo",
          attachments: [{ name: "photo.jpg", savedAs: "photo.jpg" }],
        },
        {
          from: "Mom",
          text: "to pay",
          kind: "file",
          attachments: [{ name: "bill.pdf", savedAs: "bill.pdf" }],
        },
      ],
    ]);
    expect(h.files).toEqual([
      { agentId: "agent-a", names: ["bill.pdf", "photo.jpg", "photo_2.jpg"] },
    ]);
    expect(h.saves).toEqual([
      { agentId: "agent-a", filename: "bill.pdf", text: "the bill" },
      { agentId: "agent-a", filename: "photo.jpg", text: "the menu" },
      { agentId: "agent-a", filename: "photo_2.jpg", text: "the context" },
    ]);
    const saved = (name: string) => ({ agentId: "agent-a", name });
    expect(logged().map(fileOf)).toEqual([
      ["m-ctx", true, null, saved("photo_2.jpg")],
      ["m-p", true, null, saved("photo.jpg")],
      ["m-d", true, null, saved("bill.pdf")],
    ]);
    expect([...h.seen.ids].sort()).toEqual(["m-ctx", "m-d", "m-p"]);
    // The wait's own timer does nothing any more.
    h.clock.advance(2 * WHATSAPP_FILES_WAIT_MS);
    await settle();
    expect(h.deliveries).toHaveLength(1);
  });

  it("a file that cannot be fetched or saved: its line goes without a saved name, the others with theirs, and it is not tried again", async () => {
    const { h, inbound, msg, photo, logged } = harness();
    for (const id of ["m-gone", "m-fails", "m-ok"])
      inbound.onMessage(U, photo(id));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    await h.downloads[0].answer(null);
    await h.downloads[1].fail();
    await h.downloads[2].answer("ok");
    expect(h.deliveries.map((d) => d.lines.map((l) => l.attachments))).toEqual([
      [undefined, undefined, [{ name: "photo.jpg", savedAs: "photo.jpg" }]],
    ]);
    expect(h.files).toEqual([{ agentId: "agent-a", names: ["photo.jpg"] }]);

    h.saveFails = true;
    inbound.onMessage(U, photo("m-disk"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    await h.downloads[3].answer("no space");
    h.saveFails = false;
    expect(h.deliveries[1].lines).toEqual([
      { from: "Mom", text: "", kind: "photo" },
    ]);
    expect(h.files[1].names).toEqual([]);
    expect(logged().map((l) => [l.id, l.media, l.saved?.name])).toEqual([
      ["m-gone", undefined, undefined],
      ["m-fails", undefined, undefined],
      ["m-ok", undefined, "photo.jpg"],
      ["m-disk", undefined, undefined],
    ]);
    inbound.onMessage(U, msg({ text: "next" }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(h.downloads).toHaveLength(4);
    expect(h.deliveries[2].lines).toEqual([{ from: "Mom", text: "next" }]);
  });

  it("a delivery waits for a slow file up to the limit and goes with what is there; the file saves nothing when it comes after", async () => {
    const { h, inbound, photo, logged } = harness();
    inbound.onMessage(U, photo("m-fast"));
    inbound.onMessage(U, photo("m-slow"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    await h.downloads[0].answer("fast");
    h.clock.advance(WHATSAPP_FILES_WAIT_MS - 1);
    await settle();
    expect(h.deliveries).toEqual([]);
    h.clock.advance(1);
    await settle();
    const saved = [{ agentId: "agent-a", filename: "photo.jpg", text: "fast" }];
    expect(h.deliveries.map((d) => d.lines.map((l) => l.attachments))).toEqual([
      [[{ name: "photo.jpg", savedAs: "photo.jpg" }], undefined],
    ]);
    await h.downloads[1].answer("slow");
    expect(h.saves).toEqual(saved);
    expect(h.deliveries).toHaveLength(1);
    expect(logged().map(fileOf)).toEqual([
      ["m-fast", true, null, { agentId: "agent-a", name: "photo.jpg" }],
      ["m-slow", true, null, null],
    ]);
  });

  it("what comes while a delivery waits joins it, in order, its file too, and the wait gets no longer; after it, a message starts a new burst", async () => {
    const { h, inbound, groupMsg, groupPhoto, asked, texts } = harness();
    inbound.onMessage(U, groupPhoto("m-1", { text: "one", mentionsMe: true }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    h.clock.advance(WHATSAPP_FILES_WAIT_MS - 10_000);
    // One that counts and one that is context.
    inbound.onMessage(U, groupMsg({ text: "two", mentionsMe: true }));
    inbound.onMessage(U, groupPhoto("m-3", { text: "three" }));
    await settle();
    expect(asked()).toEqual(["/m-1", "/m-3"]);
    await h.downloads[0].answer("1");
    // A burst of its own would end here, and ask for the files again.
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(h.deliveries).toEqual([]);
    expect(asked()).toEqual(["/m-1", "/m-3"]);
    h.clock.advance(5_000);
    await settle();
    expect(texts()).toEqual([["one", "two", "three"]]);
    expect(
      h.deliveries[0].lines.map((l) => [l.context, !!l.attachments]),
    ).toEqual([
      [undefined, true],
      [undefined, false],
      [true, false],
    ]);
    // Nothing of the old burst is left over.
    h.clock.advance(2 * WHATSAPP_BURST_MAX_MS);
    await settle();
    expect(h.deliveries).toHaveLength(1);

    inbound.onMessage(U, groupMsg({ text: "four", mentionsMe: true }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(texts()[1]).toEqual(["four"]);
  });

  it("a joined photo is waited for: the delivery does not go out when only the first files are there", async () => {
    const { h, inbound, photo } = harness();
    inbound.onMessage(U, photo("m-1"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    inbound.onMessage(U, photo("m-2"));
    await settle();
    await h.downloads[0].answer("1");
    expect(h.deliveries).toEqual([]);
    await h.downloads[1].answer("2");
    expect(h.files).toEqual([
      { agentId: "agent-a", names: ["photo.jpg", "photo_2.jpg"] },
    ]);
  });

  it("nothing is fetched for a delivery that will not go: context alone, a pause, a dead row, a failed check, a row that is gone, an agent's own send, a failure of the policy core", async () => {
    type H = ReturnType<typeof harness>;
    const cases: Record<string, (t: H) => (() => void) | void> = {
      paused: ({ h }) => void (h.paused = true),
      "dead row": ({ h }) => void (h.dead = "agent_not_yours"),
      "failed check": ({ h }) =>
        void (h.dead = { failure: "policy_facts_invalid" }),
      "gone row": ({ h }) => void delete h.routes[MOM],
      "policy failure on the echo": () => {
        const spy = spyOn(senders, "echoAllowed").mockImplementation(
          () => POLICY_ENGINE_ERROR,
        );
        return () => spy.mockRestore();
      },
    };
    for (const [name, change] of Object.entries(cases)) {
      const t = harness();
      t.inbound.onMessage(U, t.photo("m-1"));
      const undo = change(t);
      try {
        t.h.clock.advance(WHATSAPP_BURST_MAX_MS + WHATSAPP_FILES_WAIT_MS);
        await settle();
      } finally {
        undo?.();
      }
      expect({
        name,
        asked: t.asked(),
        delivered: t.h.deliveries.length,
        log: t.logged().map(fileOf),
      }).toEqual({
        name,
        asked: [],
        delivered: 0,
        // The line waits, with its file.
        log: [["m-1", false, "/m-1", null]],
      });
      // The condition, and that it waits: it goes with the next message.
      t.h.paused = false;
      t.h.dead = null;
      t.h.routes = { ...ROUTES };
      t.inbound.onMessage(U, t.msg({ text: "next" }));
      t.h.clock.advance(WHATSAPP_BURST_QUIET_MS);
      await settle();
      expect({ name, asked: t.asked() }).toEqual({ name, asked: ["/m-1"] });
      await t.h.downloads[0].answer("x");
      expect(t.h.files).toEqual([{ agentId: "agent-a", names: ["photo.jpg"] }]);
    }

    const { h, inbound, groupPhoto, photo, msg, asked, logged } = harness();
    h.routes[MOM] = { ...ROUTES[MOM], ownMessages: true };
    inbound.onMessage(U, groupPhoto("m-ctx"));
    // The agent's own: one known at once, one whose id comes later.
    h.sent.add("m-own");
    inbound.onMessage(U, photo("m-own", { fromMe: true }));
    inbound.onMessage(U, photo("m-late", { fromMe: true }));
    h.sent.add("m-late");
    inbound.onMessage(U, msg({ text: "hi" }));
    h.clock.advance(WHATSAPP_BURST_MAX_MS);
    await settle();
    expect(asked()).toEqual([]);
    expect(h.deliveries.map((d) => d.lines.map((l) => l.text))).toEqual([
      ["hi"],
    ]);
    expect(logged(FAMILY).map(fileOf)).toEqual([
      ["m-ctx", false, "/m-ctx", null],
    ]);
    expect(logged().map((l) => [l.id, l.agent, l.media])).toEqual([
      ["m-own", true, undefined],
      ["m-late", true, undefined],
      [expect.any(String), undefined, undefined],
    ]);
  });

  it("the row moves to another agent during the wait: each agent gets only the files that came while it had the row, and only the delivery's agent has names", async () => {
    const { h, inbound, photo, logged } = harness();
    inbound.onMessage(U, photo("m-1"));
    inbound.onMessage(U, photo("m-2"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    await h.downloads[0].answer("before");
    h.routes[MOM] = { ...ROUTES[MOM], agentId: "agent-b" };
    await h.downloads[1].answer("after");
    expect(h.saves).toEqual([
      { agentId: "agent-a", filename: "photo.jpg", text: "before" },
      { agentId: "agent-b", filename: "photo.jpg", text: "after" },
    ]);
    expect(h.files).toEqual([{ agentId: "agent-b", names: ["photo.jpg"] }]);
    expect(h.deliveries.map((d) => d.lines.map((l) => l.attachments))).toEqual([
      [undefined, [{ name: "photo.jpg", savedAs: "photo.jpg" }]],
    ]);
    expect(logged().map(fileOf)).toEqual([
      ["m-1", true, null, null],
      ["m-2", true, null, { agentId: "agent-b", name: "photo.jpg" }],
    ]);
  });

  it("a file that comes after a pause, a dead or a gone row is not saved; nothing goes, and the line keeps its file for later", async () => {
    type H = ReturnType<typeof harness>["h"];
    const cases: Record<string, (h: H) => void> = {
      paused: (h) => void (h.paused = true),
      "dead row": (h) => void (h.dead = "agent_not_yours"),
      "gone row": (h) => void delete h.routes[MOM],
    };
    for (const [name, change] of Object.entries(cases)) {
      const { h, inbound, photo, asked, logged } = harness();
      inbound.onMessage(U, photo("m-1"));
      h.clock.advance(WHATSAPP_BURST_QUIET_MS);
      await settle();
      expect({ name, asked: asked() }).toEqual({ name, asked: ["/m-1"] });
      change(h);
      await h.downloads[0].answer("x");
      h.clock.advance(2 * WHATSAPP_FILES_WAIT_MS);
      await settle();
      expect({
        name,
        saves: h.saves,
        delivered: h.deliveries.length,
        log: logged().map(fileOf),
      }).toEqual({
        name,
        saves: [],
        delivered: 0,
        log: [["m-1", false, "/m-1", null]],
      });
    }
  });

  it("the office stops during the wait: it delivers at once with the files that are there, and once", async () => {
    const { h, inbound, photo } = harness();
    inbound.onMessage(U, photo("m-1"));
    inbound.onMessage(U, photo("m-2"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    await h.downloads[0].answer("there");
    inbound.flushAll();
    // Synchronous: the process ends after it.
    expect(
      h.deliveries.map((d) => d.lines.map((l) => !!l.attachments)),
    ).toEqual([[true, false]]);
    await h.downloads[1].answer("late");
    h.clock.advance(2 * WHATSAPP_FILES_WAIT_MS);
    await settle();
    expect(h.deliveries).toHaveLength(1);
    expect(h.saves.map((s) => s.text)).toEqual(["there"]);
  });

  it("an unlink during the wait ends it; after a new link, its file and its time do not touch the new wait of the same chat", async () => {
    const { h, inbound, photo } = harness();
    inbound.onMessage(U, photo("m-old"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    h.clock.advance(30_000);
    inbound.dropMember(U);
    removeMemberDir(h.root, U);
    ensureMemberDir(h.root, U);
    h.linkedAt = h.clock.now();

    inbound.onMessage(U, photo("m-new"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(h.downloads.map((d) => d.path)).toEqual(["/m-old", "/m-new"]);
    await h.downloads[0].answer("old");
    // The old wait's limit passes, the new one's does not.
    h.clock.advance(WHATSAPP_FILES_WAIT_MS - 30_000);
    await settle();
    expect(h.saves).toEqual([]);
    expect(h.deliveries).toEqual([]);
    await h.downloads[1].answer("new");
    expect(h.saves.map((s) => s.text)).toEqual(["new"]);
    expect(h.deliveries.map((d) => d.lines.length)).toEqual([1]);
  });

  it("the whole office fetches at most a few files at once; a wait that ended keeps its running ones in the count and never starts the others", async () => {
    const { h, inbound, photo, groupPhoto, asked } = harness();
    const max = WHATSAPP_DOWNLOADS_MAX;
    for (let i = 0; i < max + 2; i++) inbound.onMessage(U, photo(`m-${i}`));
    inbound.onMessage(U, groupPhoto("f-0", { mentionsMe: true }));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    const first = Array.from({ length: max }, (_, i) => `/m-${i}`);
    expect(asked()).toHaveLength(max);
    // Mom's wait ends; the group's goes on.
    h.clock.advance(1_000);
    inbound.onMessage(U, groupPhoto("f-1"));
    h.clock.advance(WHATSAPP_FILES_WAIT_MS - 1_000);
    await settle();
    // Both waits had the same end: a new one for the group.
    expect(h.deliveries).toHaveLength(2);
    inbound.onMessage(U, groupPhoto("f-2", { mentionsMe: true }));
    inbound.onMessage(U, groupPhoto("f-3"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(asked()).toEqual(first);
    // Each one that ends, a failure too, lets one start: never the files of
    // the deliveries that went.
    await h.downloads[0].answer("late");
    expect(asked()).toEqual([...first, "/f-2"]);
    await h.downloads[1].fail();
    expect(asked()).toEqual([...first, "/f-2", "/f-3"]);
    await h.downloads[max].answer("2");
    await h.downloads[max + 1].answer("3");
    expect(h.deliveries).toHaveLength(3);
    expect(h.files[2].names).toEqual(["photo.jpg", "photo_2.jpg"]);
    expect(h.saves.map((s) => s.text)).toEqual(["2", "3"]);
  });

  it("a delivery that the agent refuses, or that throws, marks nothing: the next one fetches the file again and brings it", async () => {
    for (const how of ["refuses", "deliverThrows"] as const) {
      const { h, inbound, msg, photo, logged, asked } = harness();
      inbound.onMessage(U, photo("m-1"));
      h.clock.advance(WHATSAPP_BURST_QUIET_MS);
      await settle();
      h[how] = true;
      await h.downloads[0].answer("x");
      expect(h.deliveries).toEqual([]);
      expect({ how, log: logged().map(fileOf) }).toEqual({
        how,
        log: [["m-1", false, "/m-1", null]],
      });
      h[how] = false;
      inbound.onMessage(U, msg({ text: "next" }));
      h.clock.advance(WHATSAPP_BURST_QUIET_MS);
      await settle();
      expect(asked()).toEqual(["/m-1", "/m-1"]);
      await h.downloads[1].answer("x");
      expect(h.deliveries.map((d) => d.lines.length)).toEqual([2]);
      expect(h.files[0].names).toHaveLength(1);
      expect(logged().map((l) => [l.delivered, l.media])).toEqual([
        [true, undefined],
        [true, undefined],
      ]);
    }
  });

  it("a file that waits in line is not asked for once the row is paused", async () => {
    const { h, inbound, photo, asked } = harness();
    const max = WHATSAPP_DOWNLOADS_MAX;
    for (let i = 0; i <= max; i++) inbound.onMessage(U, photo(`m-${i}`));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(asked()).toHaveLength(max);
    h.paused = true;
    await h.downloads[0].answer("x");
    expect(asked()).toHaveLength(max);
    // The condition: in the same state but for the pause, the next one starts.
    h.paused = false;
    inbound.onMessage(U, photo("m-more"));
    await h.downloads[1].answer("x");
    expect(asked()).toHaveLength(max + 1);
  });

  it("a file that comes after its delivery was refused does not start that delivery again", async () => {
    const { h, inbound, photo, logged } = harness();
    inbound.onMessage(U, photo("m-1"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    h.refuses = true;
    h.clock.advance(WHATSAPP_FILES_WAIT_MS);
    h.refuses = false;
    await h.downloads[0].answer("late");
    expect(h.deliveries).toEqual([]);
    expect(h.saves).toEqual([]);
    // The condition: the line is still there for a delivery to take.
    expect(logged().map(fileOf)).toEqual([["m-1", false, "/m-1", null]]);
  });

  it("a restart during the wait loses no file: it goes with the first delivery after it", async () => {
    const { h, inbound, photo, restart } = harness();
    inbound.onMessage(U, photo("m-1"));
    h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(h.downloads).toHaveLength(1);

    const after = restart();
    after.inbound.onMessage(U, after.msg({ id: "m-2", text: "hello?" }));
    after.h.clock.advance(WHATSAPP_BURST_QUIET_MS);
    await settle();
    expect(after.asked()).toEqual(["/m-1"]);
    await after.h.downloads[0].answer("x");
    expect(after.h.deliveries.map((d) => d.lines)).toEqual([
      [
        {
          from: "Mom",
          text: "",
          kind: "photo",
          attachments: [{ name: "photo.jpg", savedAs: "photo.jpg" }],
          context: true,
        },
        { from: "Mom", text: "hello?" },
      ],
    ]);
  });
});
