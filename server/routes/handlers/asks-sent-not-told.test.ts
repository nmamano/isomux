// A messaging draft's Send that went out while its agent could not be told
// (task 8f46c893): the member hears the reply went out, never only that the
// answer failed. The three triggers: the delivery is refused (a usage cap, a
// full queue), the answering mark cannot be written (500 asks_unavailable
// before), and the delivery throws (the agent killed in flight). The replies
// module is a fake whose result the test picks; `sent: true` is what the
// real WhatsApp and Discord modules put on a Send whose reply is out
// (server/whatsapp/replies.test.ts, server/discord/replies.test.ts).

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { askHandlers, type AsksDeps } from "./asks.ts";
import { createAskStore } from "../../asks.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type { MessagingAnswerResult } from "../../messaging/replies.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import { userCapabilities } from "../../policy/capabilities.ts";

const member: Identity = {
  scope: "user",
  userId: "u1",
  role: "member",
  capabilities: userCapabilities(),
};

const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };
const SENT: MessagingAnswerResult = {
  kind: "deliver",
  text: "SENT NOTICE",
  outcome: "replied",
  sent: true,
};
const NOT_SENT: MessagingAnswerResult = {
  kind: "deliver",
  text: "NOT SENT NOTICE",
  outcome: "dismissed",
};
const REFUSED: UserSendAcceptance = {
  ok: false,
  status: 429,
  code: "usage_cap",
  message: "REASON-capped",
};

// console.error lines the handler writes, kept out of the test output.
let logged: unknown[][] = [];
let quiet: ReturnType<typeof spyOn> | null = null;
beforeEach(() => {
  logged = [];
  quiet = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args);
  });
});
afterEach(() => {
  quiet?.mockRestore();
  quiet = null;
});

type Deliver = AsksDeps["deliver"];

function rig(opts: {
  results: MessagingAnswerResult[];
  deliver: Deliver[];
  reached?: boolean;
}) {
  const store = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  const delivered: string[] = [];
  const answered: string[] = [];
  const deps: AsksDeps = {
    store,
    history: {
      record: () => {},
      recordEvent: () => {},
      members: () => [],
      has: () => false,
      get: () => null,
      getById: () => null,
      list: () => ({ items: [], nextBefore: null }),
      listEvents: () => ({ items: [], nextBefore: null }),
      recordPage: () => {},
      pageAskId: () => null,
      getByPageId: () => null,
      listPaged: () => ({ ok: true, items: [] }),
      reopen: () => {},
    },
    agent: () => ({ roomId: "r1", managerUserId: "u1" }),
    app: () => null,
    memberByName: () => null,
    memberName: () => "pat",
    memberCanSeeRoom: () => true,
    memberRoomHidden: () => false,
    roomMemberIds: () => [],
    isOfficeOwner: () => false,
    canReadAgentLogs: () => false,
    steps: {
      check: () => {
        throw new Error("unused");
      },
      isStepDone: () => {
        throw new Error("unused");
      },
    },
    affordances: {
      checkCommand: () => ({ ok: true }) as never,
      probeEditFile: async () => null,
      probeReadFile: async () => null,
      copyReadFile: async () => null,
      serveInPlace: async () => null,
    },
    filePath: () => null,
    contentTypeFor: () => "application/octet-stream",
    untrustedFileHeaders: () => ({}),
    messaging: {
      answer: async (_entry, input) => {
        answered.push(input.text ?? "");
        const next = opts.results.shift();
        if (!next) throw new Error("no messaging result left");
        return next;
      },
    },
    deliver: (identity, entry, text, o) => {
      delivered.push(text);
      const next = opts.deliver.shift();
      if (!next) throw new Error("no delivery left");
      return next(identity, entry, text, o);
    },
    ...(opts.reached === undefined
      ? {}
      : { askAnswerReached: () => opts.reached! }),
  };
  const handlers = askHandlers(deps);
  const made = store.create({
    agentId: "a1",
    memberUserId: "u1",
    prompt: "Send to Mom?",
    options: ["Send", "Don't send"],
    messaging: DRAFT,
  });
  if (!made.ok) throw new Error(made.code);
  const id = made.entry.id;
  const ctx = (text: string): RouteHandlerContext => ({
    identity: member,
    params: { askId: id },
    body: { text },
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  });
  const reply = async (text = "Send") => {
    const r = await handlers["asks.reply"](ctx(text));
    return r.kind === "error"
      ? { status: r.status, code: r.code, message: r.message }
      : { status: r.kind === "noContent" ? 204 : -1, code: r.kind };
  };
  // The ask as the store keeps it: gone, busy (its answering mark stays) or
  // open for another answer.
  const state = () =>
    store.get(id) === null ? "gone" : store.answering(id) ? "busy" : "open";
  return { store, id, reply, state, delivered, answered };
}

const accepted: Deliver = async () => ({ ok: true });
const refused: Deliver = async () => REFUSED;
const throws: Deliver = async () => {
  throw new Error("agent killed in flight");
};

describe("a draft's Send that went out, its agent not told", () => {
  it("a refused delivery: the member gets the refusal's status with messaging_sent_not_told and the reason; the ask stays open, and a second Send tells the agent and closes it", async () => {
    const t = rig({ results: [SENT, SENT], deliver: [refused, accepted] });
    const first = await t.reply();
    expect([first.status, first.code]).toEqual([
      429,
      "messaging_sent_not_told",
    ]);
    expect(first.message).toContain(REFUSED.message);
    expect(t.state()).toBe("open");
    const second = await t.reply();
    expect(second.status).toBe(204);
    expect(t.state()).toBe("gone");
    // Both Sends asked the module (it sends once: the ring); the agent got
    // the notice twice, the first one refused.
    expect([t.answered, t.delivered]).toEqual([
      ["Send", "Send"],
      ["SENT NOTICE", "SENT NOTICE"],
    ]);
  });

  it("the answering mark cannot be written: 500 messaging_sent_not_told, nothing delivered, the ask open for a second Send", async () => {
    const t = rig({ results: [SENT, SENT], deliver: [accepted] });
    const real = t.store.sendingAnswer.bind(t.store);
    let fails = 1;
    const spy = spyOn(t.store, "sendingAnswer").mockImplementation(
      (id, then) => {
        if (fails-- > 0) throw new Error("EIO");
        return real(id, then);
      },
    );
    try {
      const first = await t.reply();
      expect([first.status, first.code]).toEqual([
        500,
        "messaging_sent_not_told",
      ]);
      expect(t.delivered).toEqual([]);
      expect(t.state()).toBe("open");
      expect((await t.reply()).status).toBe(204);
      expect(t.state()).toBe("gone");
    } finally {
      spy.mockRestore();
    }
  });

  it("a delivery that throws and did not reach the agent: 500 messaging_sent_not_told, logged, the ask open for a second Send", async () => {
    const t = rig({
      results: [SENT, SENT],
      deliver: [throws, accepted],
      reached: false,
    });
    const first = await t.reply();
    expect([first.status, first.code]).toEqual([
      500,
      "messaging_sent_not_told",
    ]);
    expect(logged.length).toBeGreaterThan(0);
    expect(t.state()).toBe("open");
    expect((await t.reply()).status).toBe(204);
    expect(t.state()).toBe("gone");
  });

  it("a delivery that throws but reached the agent: 204, the ask closed", async () => {
    const t = rig({ results: [SENT], deliver: [throws], reached: true });
    expect(await t.reply()).toEqual({ status: 204, code: "noContent" });
    expect(t.state()).toBe("gone");
  });

  it("the ask gone by the time the answer goes (no open entry for the mark): 204", async () => {
    const t = rig({ results: [SENT], deliver: [accepted] });
    const spy = spyOn(t.store, "sendingAnswer").mockImplementation((id) => {
      t.store.remove(id, { outcome: "dismissed" });
      return null;
    });
    try {
      // The fixture's condition: the entry is gone after the answer.
      expect(await t.reply()).toEqual({ status: 204, code: "noContent" });
      expect(t.state()).toBe("gone");
      expect(t.delivered).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  // "Send again" is true only for an open ask with no answering mark. A mark
  // that stays (its clear could not be written, or no way to look after a
  // throw) holds the ask busy until the boot: the member is told it went
  // out, with other words than the open case.
  it("the mark stays after the failure: still messaging_sent_not_told, worded apart from the open case, and a second Send is 409 ask_busy", async () => {
    // Open, no mark: the words to compare with.
    const open = rig({ results: [SENT], deliver: [refused] });
    const openFirst = await open.reply();
    expect(open.state()).toBe("open");

    // A refused delivery whose mark cannot be cleared.
    const stuck = rig({ results: [SENT, SENT], deliver: [refused] });
    const drop = spyOn(stuck.store, "dropAnswer").mockImplementation(() => {
      throw new Error("EIO");
    });
    let stuckFirst: Awaited<ReturnType<typeof stuck.reply>>;
    try {
      stuckFirst = await stuck.reply();
    } finally {
      drop.mockRestore();
    }
    expect(stuck.state()).toBe("busy");
    expect([stuckFirst.status, stuckFirst.code]).toEqual([
      429,
      "messaging_sent_not_told",
    ]);
    expect(stuckFirst.message).toContain(REFUSED.message);
    expect(stuckFirst.message).not.toBe(openFirst.message);
    expect(await stuck.reply()).toMatchObject({
      status: 409,
      code: "ask_busy",
    });

    // A throw with no way to look: the mark waits for the boot.
    const unknown = rig({ results: [SENT, SENT], deliver: [throws] });
    const thrown = await unknown.reply();
    expect(unknown.state()).toBe("busy");
    expect([thrown.status, thrown.code]).toEqual([
      500,
      "messaging_sent_not_told",
    ]);
    expect(await unknown.reply()).toMatchObject({
      status: 409,
      code: "ask_busy",
    });
    // Against a throw that left the ask open.
    const openThrow = rig({
      results: [SENT],
      deliver: [throws],
      reached: false,
    });
    const openThrown = await openThrow.reply();
    expect(openThrow.state()).toBe("open");
    expect(thrown.message).not.toBe(openThrown.message);
  });

  it("a store that cannot be read after the failure: still messaging_sent_not_told, worded as the busy case, never 500 internal", async () => {
    // The busy case's words for this refusal: a mark that cannot be cleared.
    const stuck = rig({ results: [SENT], deliver: [refused] });
    const drop = spyOn(stuck.store, "dropAnswer").mockImplementation(() => {
      throw new Error("EIO");
    });
    let stuckWords: string | undefined;
    try {
      stuckWords = (await stuck.reply()).message;
    } finally {
      drop.mockRestore();
    }
    expect(stuck.state()).toBe("busy");
    // The open case's words for the same refusal.
    const open = rig({ results: [SENT], deliver: [refused] });
    const openWords = (await open.reply()).message;
    expect(open.state()).toBe("open");

    let broken = false;
    const t = rig({
      results: [SENT],
      deliver: [
        async (...args) => {
          const r = await refused(...args);
          broken = true;
          return r;
        },
      ],
    });
    const real = t.store.get.bind(t.store);
    const spy = spyOn(t.store, "get").mockImplementation((id) => {
      if (broken) throw new Error("store unavailable");
      return real(id);
    });
    let r: Awaited<ReturnType<typeof t.reply>>;
    try {
      r = await t.reply();
    } finally {
      spy.mockRestore();
    }
    // The fixture's condition: the read after the delivery threw.
    expect(broken).toBe(true);
    expect([r.status, r.code]).toEqual([429, "messaging_sent_not_told"]);
    expect(r.message).toBe(stuckWords);
    expect(r.message).not.toBe(openWords);
  });
});

// The flip side: without `sent`, nothing changes.
describe("an answer to a draft that sent nothing", () => {
  it("a refused delivery keeps the refusal's own status and code", async () => {
    const t = rig({ results: [NOT_SENT], deliver: [refused] });
    const r = await t.reply("Don't send");
    expect([r.status, r.code]).toEqual([429, "usage_cap"]);
    expect(t.state()).toBe("open");
  });

  it("a mark that cannot be written stays 500 asks_unavailable", async () => {
    const t = rig({ results: [NOT_SENT], deliver: [accepted] });
    const spy = spyOn(t.store, "sendingAnswer").mockImplementation(() => {
      throw new Error("EIO");
    });
    try {
      const r = await t.reply("Don't send");
      expect([r.status, r.code]).toEqual([500, "asks_unavailable"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("a delivery that throws still reaches the caller", async () => {
    const t = rig({
      results: [NOT_SENT],
      deliver: [throws],
      reached: false,
    });
    await expect(t.reply("Don't send")).rejects.toThrow(
      "agent killed in flight",
    );
  });

  it("a Send that went out and was told: 204, the ask closed", async () => {
    const t = rig({ results: [SENT], deliver: [accepted] });
    expect(await t.reply()).toEqual({ status: 204, code: "noContent" });
    expect(t.state()).toBe("gone");
  });
});
