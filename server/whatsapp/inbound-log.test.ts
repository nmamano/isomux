// What the message log says of WhatsApp's incoming messages (task eea114cc):
// which ones have a row, and what each row says from its burst to its
// delivery. The real inbound path, chat log and message log; the clock, the
// downloads and the agent's queue are fakes. What the agent reads is in
// inbound.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  boundLog,
  removeMessageLogs,
  rowsOf,
  said,
  storedText,
  testMessageLog,
} from "../test-support/message-log-fixture.ts";
import type {
  WhatsAppRoute,
  WhatsAppRouteDead,
} from "../../shared/whatsapp.ts";
import { openChatLog } from "./chat-log.ts";
import {
  WHATSAPP_BURST_QUIET_MS,
  WHATSAPP_MAX_AGE_MS,
  createWhatsAppInbound,
} from "./inbound.ts";
import type { BridgeMessage } from "./protocol.ts";
import { ensureMemberDir } from "./store.ts";

const U = "u-alice";
const MOM = "447700900123@s.whatsapp.net";
const FAMILY = "120363000000000001@g.us";
const T0 = 1_800_000_000_000;

const roots: string[] = [];
const quiet: { mockRestore(): void }[] = [];
afterEach(() => {
  removeMessageLogs();
  for (const s of quiet.splice(0)) s.mockRestore();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

function harness() {
  // An agent that does not take a delivery is logged.
  quiet.push(spyOn(console, "warn").mockImplementation(() => {}));
  const root = mkdtempSync(join(tmpdir(), "whatsapp-inbound-log-"));
  roots.push(root);
  ensureMemberDir(root, U);
  let now = T0;
  let timers: { at: number; fn: () => void }[] = [];
  const clock = {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimeout: (t: unknown) => {
      timers = timers.filter((x) => x !== t);
    },
  };
  const ids = () => {
    const set = new Set<string>();
    return {
      has: (id: string) => set.has(id),
      add: (id: string) => void set.add(id),
    };
  };
  const seen = ids();
  const sent = ids();
  const family: WhatsAppRoute = {
    id: "r-fam",
    chat: FAMILY,
    group: true,
    name: "Family",
    agentId: "agent-a",
    trigger: "mention",
    createdAt: 1,
  };
  const mom: WhatsAppRoute = {
    id: "r-mom",
    chat: MOM,
    group: false,
    name: "Mom",
    agentId: "agent-a",
    createdAt: 1,
  };
  const h = {
    routes: { [MOM]: mom, [FAMILY]: family } as Record<string, WhatsAppRoute>,
    answer: "delivered" as "delivered" | "refused",
    dead: null as WhatsAppRouteDead | null,
    paused: false,
    downloads: [] as ((
      answer: Uint8Array | "too_large" | null,
    ) => Promise<void>)[],
  };
  const { db, log } = testMessageLog();
  const bound = boundLog<WhatsAppRoute>(log, U, "whatsapp");
  const inbound = createWhatsAppInbound({
    clock,
    route: (userId, chat) => (userId === U ? (h.routes[chat] ?? null) : null),
    linkedAt: () => T0 - 2 * WHATSAPP_MAX_AGE_MS,
    seen: () => seen,
    sent: () => sent,
    chatLog: (userId, chat) => openChatLog(root, userId, chat),
    check: () => h.dead,
    paused: () => h.paused,
    memberName: () => "Morgan",
    download: () =>
      new Promise((resolve) => {
        h.downloads.push((answer) => {
          resolve(answer);
          return settle();
        });
      }),
    saveFile: (_agentId, name, bytes) => ({
      filename: name,
      originalName: name,
      mediaType: "x/y",
      size: bytes.length,
    }),
    log: () => bound.inbound,
    deliver: (_userId, route, _text, _files, notes) => {
      bound.deliver(route, notes, h.answer);
      return h.answer === "delivered";
    },
  });
  let n = 0;
  const say = (id: string, over: Partial<BridgeMessage> = {}) => {
    n += 1;
    inbound.onMessage(U, {
      ev: "message",
      id,
      chat: MOM,
      group: false,
      ts: now + n,
      fromMe: false,
      sender: MOM,
      senderName: "Mom (saved)",
      senderPhone: "447700900123",
      text: `text of ${id}`,
      mentionsMe: false,
      quotedId: null,
      ...over,
    });
  };
  const group = (id: string, over: Partial<BridgeMessage> = {}) =>
    say(id, { chat: FAMILY, group: true, ...over });
  const photo = {
    text: "",
    kind: "photo",
    media: {
      type: "image",
      key: Buffer.alloc(32, 0xfb).toString("base64"),
      path: "/photo",
      host: null,
      mediaType: "image/jpeg",
      size: 5,
    },
  } as const;
  // The burst ends.
  const quietTime = () => {
    now += WHATSAPP_BURST_QUIET_MS;
    for (const t of timers.filter((x) => x.at <= now)) {
      clock.clearTimeout(t);
      t.fn();
    }
  };
  return {
    h,
    inbound,
    sent,
    say,
    group,
    photo,
    quietTime,
    db,
    log,
    rows: () => said(log, U),
  };
}

describe("message log: WhatsApp", () => {
  it("a message waits in its burst, and then has what its delivery got; its row holds no text, no sender and no number", () => {
    const { h, say, quietTime, rows, db, log } = harness();
    say("m1", { ts: T0 - 5_000 });
    expect(rows()).toEqual(["m1: waiting gathering"]);
    quietTime();
    h.answer = "refused";
    say("m2");
    quietTime();
    expect(rows()).toEqual(["m1: delivered", "m2: refused queue_full"]);
    expect(rowsOf(log, U)[1]).toMatchObject({
      source: "whatsapp",
      routeId: "r-mom",
      chat: "Mom",
      at: T0 - 5_000,
    });
    // The whole store, not only what a read gives.
    const stored = storedText(db);
    expect(stored.includes('"m1"')).toBe(true);
    for (const secret of ["text of", "(saved)", "447700900123"])
      expect([secret, stored.includes(secret)]).toEqual([secret, false]);
  });

  it("a refused message goes along with the next delivery, as context", () => {
    const { h, say, quietTime, rows } = harness();
    h.answer = "refused";
    say("m1");
    quietTime();
    h.answer = "delivered";
    say("m2");
    quietTime();
    expect(rows()).toEqual(["m1: context", "m2: delivered"]);
  });

  it("group chatter with no mention is skipped until a delivery carries it; the member's own line that rides along has no row", () => {
    const { group, quietTime, rows } = harness();
    group("chatter");
    group("mine", { fromMe: true });
    quietTime();
    expect(rows()).toEqual(["chatter: skipped no_mention"]);
    group("asked", { mentionsMe: true });
    quietTime();
    expect(rows()).toEqual(["chatter: context no_mention", "asked: delivered"]);
  });

  it("a member's own message has a row where their messages go to the agent, and none when it turns out to be an agent's send", () => {
    const { h, say, sent, quietTime, rows } = harness();
    h.routes[MOM] = { ...h.routes[MOM], ownMessages: true };
    say("mine", { fromMe: true });
    say("agents", { fromMe: true });
    expect(rows()).toEqual([
      "mine: waiting gathering",
      "agents: waiting gathering",
    ]);
    // The bridge gives the id of the agent's send after the message.
    sent.add("agents");
    quietTime();
    expect(rows()).toEqual(["mine: delivered"]);
  });

  it("a message over the age limit is skipped as too old, and context once a delivery carries it", () => {
    const { say, quietTime, rows } = harness();
    say("old", { ts: T0 - WHATSAPP_MAX_AGE_MS - 1 });
    expect(rows()).toEqual(["old: skipped too_old"]);
    say("new");
    quietTime();
    expect(rows()).toEqual(["old: context too_old", "new: delivered"]);
  });

  it("a chat with no agent, and a message from before the link, have no row", () => {
    const { say, quietTime, rows } = harness();
    say("elsewhere", { chat: "447700900999@s.whatsapp.net" });
    say("early", { ts: T0 - 3 * WHATSAPP_MAX_AGE_MS });
    say("routed");
    quietTime();
    expect(rows()).toEqual(["routed: delivered"]);
  });

  it("a photo waits for its file; one that does not come, or is too large, is unreadable, and one that comes is delivered", async () => {
    const { h, say, photo, quietTime, rows } = harness();
    for (const id of ["came", "failed", "large"]) say(id, photo);
    quietTime();
    expect(rows()).toEqual([
      "came: waiting gathering",
      "failed: waiting gathering",
      "large: waiting gathering",
    ]);
    expect(h.downloads.length).toBe(3);
    await h.downloads[0](new Uint8Array([1]));
    await h.downloads[1](null);
    await h.downloads[2]("too_large");
    expect(rows()).toEqual([
      "came: delivered",
      "failed: unreadable download_failed",
      "large: unreadable too_large",
    ]);
  });

  it("chatter whose file did not come is context, not a problem", async () => {
    const { h, group, photo, quietTime, rows } = harness();
    group("chatter", photo);
    group("asked", { mentionsMe: true });
    quietTime();
    await h.downloads[0](null);
    expect(rows()).toEqual(["chatter: context no_mention", "asked: delivered"]);
  });

  it("what WhatsApp or the office cannot open is unreadable; a sticker, and a kind that says something in text, are delivered", () => {
    for (const [kind, text, result] of [
      ["view-once photo", "", "unreadable view_once"],
      ["view-once voice note", "a caption", "unreadable view_once"],
      ["view-once message", "", "unreadable view_once"],
      ["contact", "", "unreadable unsupported"],
      ["location", "", "unreadable unsupported"],
      ["poll", "", "unreadable unsupported"],
      ["event", "", "unreadable unsupported"],
      ["other", "", "unreadable unsupported"],
      ["poll", "Where do we eat?", "delivered"],
      ["sticker", "", "delivered"],
    ] as const) {
      const { say, quietTime, rows } = harness();
      say("m1", { kind, text });
      quietTime();
      expect([kind, text, rows()]).toEqual([kind, text, [`m1: ${result}`]]);
    }
  });

  it("a burst that meets no live route, a pause or an unlink is refused with that reason", () => {
    for (const [name, change, reason] of [
      ["dead", (o) => (o.h.dead = "agent_gone"), "route_gone"],
      ["removed", (o) => delete o.h.routes[MOM], "route_gone"],
      ["paused", (o) => (o.h.paused = true), "paused"],
      ["unlinked", (o) => o.inbound.dropMember(U), "route_gone"],
    ] as [string, (o: ReturnType<typeof harness>) => unknown, string][]) {
      const o = harness();
      o.say("m1");
      change(o);
      o.quietTime();
      expect([name, o.rows()]).toEqual([name, [`m1: refused ${reason}`]]);
    }
  });

  it("a chat that moves to another agent in its burst has one row, of the agent that got it", () => {
    for (const id of ["r-mom", "r-new"]) {
      const { h, say, quietTime, rows, log } = harness();
      say("m1");
      h.routes[MOM] = { ...h.routes[MOM], id, agentId: "agent-b" };
      quietTime();
      expect([id, rows()]).toEqual([id, ["m1: delivered"]]);
      expect(rowsOf(log, U)[0]).toMatchObject({
        routeId: id,
        agentId: "agent-b",
      });
    }
  });

  it("the office's stop delivers what waits, and its rows say so", () => {
    const { inbound, say, rows } = harness();
    say("m1");
    inbound.flushAll();
    expect(rows()).toEqual(["m1: delivered"]);
  });
});
