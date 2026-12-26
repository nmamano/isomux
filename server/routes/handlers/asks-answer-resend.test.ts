// The same try of an answer, sent twice (task c7fadbcf). A page that got no
// answer from the office posts the same body again with the same
// clientMessageId: the agent gets the answer once, and the member hears that
// it was sent, not that the ask is closed, busy or changed. The store writes a
// real asks.json and a real history, so a restart is a second store on the
// same files.

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { askHandlers, type AsksDeps } from "./asks.ts";
import type { RouteHandler } from "../executor.ts";
import type { Identity } from "../../identity/index.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import type {
  MessagingAnswerInput,
  MessagingAnswerResult,
} from "../../messaging/replies.ts";
import type { AskRef } from "../../../shared/types.ts";
import { createAskHistory } from "../../ask-history.ts";
import {
  createAskFilePersistence,
  type AskPersistence,
} from "../../ask-persistence.ts";
import { openOfficeDatabase } from "../../audit-store.ts";
import { createAskStore } from "../../asks.ts";
import { member, rig } from "../../test-support/ask-routes-fixture.ts";
import {
  agentCapabilities,
  userCapabilities,
} from "../../policy/capabilities.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanups.splice(0).reverse()) undo();
});

// One history for the file, opened once: an ask's id is never used twice.
const shelf = mkdtempSync(join(tmpdir(), "isomux-asks-resend-"));
const db = openOfficeDatabase(join(shelf, "office.sqlite"));
const history = createAskHistory(db);
let offices = 0;
afterAll(() => {
  db.close();
  rmSync(shelf, { recursive: true, force: true });
});

// The other member of a shared ask.
const KIM: Identity = { ...member, userId: "u2" };
const agentIdentity: Identity = {
  scope: "agent",
  userId: "u1",
  agentId: "a1",
  role: "member",
  capabilities: agentCapabilities(false),
};
const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };
const REFUSED: UserSendAcceptance = {
  ok: false,
  status: 429,
  code: "usage_cap",
  message: "REASON-capped",
};
const TRY = "try-one";
const OTHER = "try-two";

type Handlers = Record<string, RouteHandler>;

function office(over: Partial<AsksDeps> = {}) {
  // Each write gets its own clock tick, so a version never repeats by chance.
  let clock = 1_000_000;
  const file = createAskFilePersistence(join(shelf, `asks-${++offices}.json`));
  const io = { failing: false };
  const persistence: AskPersistence = {
    ...file,
    save: (entries) => {
      if (io.failing) throw new Error("disk full");
      file.save(entries);
    },
  };
  const storeDeps = {
    persistence,
    history,
    now: () => ++clock,
    audienceIds: () => ["u1", "u2"],
  };
  // What the agent got. A test holds the deliveries open, or has them answer
  // at once.
  const got: string[] = [];
  const agent = {
    answers: [] as UserSendAcceptance[],
    held: null as ((r: UserSendAcceptance) => void)[] | null,
  };
  // The contact's side of a draft: `sends` counts the messages that left.
  const contact = {
    sends: 0,
    inRing: false,
    after: (): MessagingAnswerResult | Promise<MessagingAnswerResult> => ({
      kind: "deliver",
      text: "SENT NOTICE",
      outcome: "replied",
      sent: true,
    }),
  };
  const t = rig(
    {
      history,
      canReadAgentLogs: () => true,
      memberName: (userId) => (userId === "u2" ? "kim" : "pat"),
      deliver: (_identity, _entry, text) => {
        got.push(text);
        if (agent.held)
          return new Promise((resolve) => agent.held!.push(resolve));
        return Promise.resolve(agent.answers.shift() ?? { ok: true });
      },
      messaging: {
        // As the replies modules do: a draft in the sent ring goes out no
        // more, beforeSend runs right before the message leaves, and a throw
        // from it stops the send.
        answer: async (
          _entry: unknown,
          _input: MessagingAnswerInput,
          beforeSend: () => void,
        ) => {
          if (!contact.inRing) {
            beforeSend();
            contact.sends++;
          }
          return contact.after();
        },
      },
      ...over,
    },
    storeDeps,
  );
  const call = async (
    op: string,
    body: Record<string, unknown>,
    opts: { id?: string; as?: Identity; handlers?: Handlers } = {},
  ) =>
    t.outcome(
      (opts.handlers ?? t.handlers)[op]({
        identity: opts.as ?? member,
        params: { askId: opts.id ?? t.entry.id, id: "a1" },
        body,
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      }),
    );
  // The office after a restart: a new store and new handlers on the files as
  // they are now. `reached`: the boot's look at the agent's chat and queue.
  const restart = (reached?: () => boolean) => {
    const store = createAskStore(storeDeps);
    if (reached) store.settleAtBoot(reached);
    return { store, handlers: askHandlers({ ...t.deps, store }) };
  };
  const make = (input: Record<string, unknown>) => {
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send to Mom?",
      ...input,
    });
    if (!made.ok) throw new Error(made.code);
    return made.entry;
  };
  return { ...t, io, got, agent, contact, call, restart, make };
}
type Office = ReturnType<typeof office>;

async function until(done: () => boolean, label: string) {
  const deadline = Date.now() + 2_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(1);
  }
}

// Every answer that takes a try, with the ask it answers and what it leaves:
// a closed ask, or an open one at its rule stage or waiting for a rewrite.
type Row = {
  label: string;
  op: string;
  body: Record<string, unknown>;
  prep?: (o: Office) => string;
  leaves: "closed" | "open";
  // The messages to the agent; a dismiss with no agent sends none.
  told?: number;
};
const draft = (o: Office) => o.make({ messaging: DRAFT }).id;
const ROWS: Row[] = [
  { label: "reply", op: "asks.reply", body: { text: "Jim" }, leaves: "closed" },
  { label: "dismiss", op: "asks.dismiss", body: {}, leaves: "closed" },
  {
    label: "postpone",
    op: "asks.postpone",
    body: { text: "Monday" },
    leaves: "closed",
  },
  {
    label: "reply with automate",
    op: "asks.reply",
    body: { text: "Jim", automate: "Pick yourself" },
    leaves: "open",
  },
  {
    label: "rewrite",
    op: "asks.rewrite",
    body: { text: "Say who" },
    leaves: "open",
  },
  {
    label: "dismiss of an ask with no agent",
    op: "asks.dismiss",
    body: {},
    prep: (o) =>
      o.make({
        agentId: "",
        office: { feature: "backups", name: "Backups" },
        page: { recipients: ["u1"] },
      }).id,
    leaves: "closed",
    told: 0,
  },
  {
    label: "messaging draft",
    op: "asks.reply",
    body: { text: "Send" },
    prep: draft,
    leaves: "closed",
  },
  {
    label: "postpone of a messaging draft",
    op: "asks.postpone",
    body: {},
    prep: draft,
    leaves: "closed",
  },
  {
    label: "rewrite of a messaging draft",
    op: "asks.rewrite",
    body: { text: "Say who" },
    prep: draft,
    leaves: "closed",
  },
];

describe("the same try of an answer again", () => {
  // MUTANTS: no look at lastAnswer before the closed check (the closed rows:
  // 404) or before the version check (the open rows: ask_changed); a
  // lastAnswer kept in memory only, or left out of the history row (after the
  // restart); a dismiss with no agent that keeps no try.
  it("is sent once and answers as the first did, on every answer route, also after a restart", async () => {
    for (const row of ROWS) {
      const o = office();
      const id = row.prep ? row.prep(o) : o.entry.id;
      const body = {
        ...row.body,
        updatedAt: o.store.get(id)!.updatedAt,
        clientMessageId: TRY,
      };
      const first = await o.call(row.op, body, { id });
      const after = o.store.get(id);
      const again = await o.call(row.op, body, { id });
      const { handlers } = o.restart();
      const later = await o.call(row.op, body, { id, handlers });
      expect({
        label: row.label,
        first,
        left: after ? "open" : "closed",
        again,
        later,
        told: o.got.length,
        sameAsk: Bun.deepEquals(o.store.get(id), after),
      }).toEqual({
        label: row.label,
        first: "noContent",
        left: row.leaves,
        again: "noContent",
        later: "noContent",
        told: row.told ?? 1,
        sameAsk: true,
      });
    }
  });

  // MUTANTS: a match on the id alone (the other member), or on the member
  // alone (the other try).
  it("is that try only: another id, or the same id from another member, gets today's refusal", async () => {
    const closed = office();
    const shared = closed.make({ otherMemberUserIds: ["u2"], prompt: "Who?" });
    const reply = {
      text: "Jim",
      updatedAt: shared.updatedAt,
      clientMessageId: TRY,
    };
    expect(await closed.call("asks.reply", reply, { id: shared.id })).toBe(
      "noContent",
    );
    expect({
      otherTry: await closed.call(
        "asks.reply",
        { ...reply, clientMessageId: OTHER },
        { id: shared.id },
      ),
      noId: await closed.call(
        "asks.reply",
        { text: "Jim", updatedAt: shared.updatedAt },
        { id: shared.id },
      ),
      otherMember: await closed.call("asks.reply", reply, {
        id: shared.id,
        as: KIM,
      }),
    }).toEqual({
      otherTry: "404 not_found",
      noId: "404 not_found",
      otherMember: "409 ask_closed",
    });

    const open = office();
    const both = open.make({ otherMemberUserIds: ["u2"], prompt: "Who?" });
    const rewrite = {
      text: "Say who",
      updatedAt: both.updatedAt,
      clientMessageId: TRY,
    };
    expect(await open.call("asks.rewrite", rewrite, { id: both.id })).toBe(
      "noContent",
    );
    expect({
      otherTry: await open.call(
        "asks.rewrite",
        { ...rewrite, clientMessageId: OTHER },
        { id: both.id },
      ),
      otherMember: await open.call("asks.rewrite", rewrite, {
        id: both.id,
        as: KIM,
      }),
    }).toEqual({
      otherTry: "409 ask_changed",
      otherMember: "409 ask_changed",
    });
    expect([closed.got.length, open.got.length]).toEqual([1, 1]);
  });

  // The page that lost the reply may have slept while the agent went on.
  // MUTANT: an agent's edit that drops lastAnswer (ask_changed).
  it("still answers as sent after the agent changed or withdrew the ask", async () => {
    const o = office();
    const body = {
      text: "Say who",
      updatedAt: o.entry.updatedAt,
      clientMessageId: TRY,
    };
    expect(await o.call("asks.rewrite", body)).toBe("noContent");
    expect(
      await o.call(
        "agents.editAsk",
        { text: "Does Jim give the toast?" },
        { as: agentIdentity },
      ),
    ).toBe("json 200");
    expect(o.store.get(o.entry.id)?.prompt).toBe("Does Jim give the toast?");
    expect(await o.call("asks.rewrite", body)).toBe("noContent");
    expect(await o.call("agents.deleteAsk", {}, { as: agentIdentity })).toBe(
      "noContent",
    );
    expect(o.store.get(o.entry.id)).toBeNull();
    expect(await o.call("asks.rewrite", body)).toBe("noContent");
    expect(o.got.length).toBe(1);
  });
});

describe("the same try while the first one still runs", () => {
  // MUTANTS: ask_busy for the copy; a copy that answers 204 at once, before
  // the agent has the answer (dies on `early`); one that answers 204 whatever
  // the first got (the refused rows); a refusal kept as the try's outcome
  // (dies on `next`).
  it("waits for the first one's outcome and gets the same; a refused try is not kept", async () => {
    for (const refused of [false, true])
      for (const [op, body, prep] of [
        ["asks.reply", { text: "Jim" }, undefined],
        ["asks.rewrite", { text: "Say who" }, undefined],
        ["asks.reply", { text: "Don't send" }, draft],
      ] as const) {
        const o = office();
        o.contact.inRing = true;
        o.contact.after = () => ({
          kind: "deliver",
          text: "NOT SENT",
          outcome: "dismissed",
        });
        const id = prep ? prep(o) : o.entry.id;
        const sent = {
          ...body,
          updatedAt: o.store.get(id)!.updatedAt,
          clientMessageId: TRY,
        };
        o.agent.held = [];
        const first = o.call(op, sent, { id });
        await until(() => o.got.length === 1, "the first try went");
        let early = true;
        const copy = o.call(op, sent, { id }).finally(() => (early = false));
        const others = {
          otherTry: await o.call(
            op,
            { ...sent, clientMessageId: OTHER },
            { id },
          ),
          noId: await o.call(
            op,
            { ...body, updatedAt: sent.updatedAt },
            { id },
          ),
        };
        await Bun.sleep(5);
        const waited = early;
        const [release] = o.agent.held;
        o.agent.held = null;
        release(refused ? REFUSED : { ok: true });
        const outcomes = [await first, await copy];
        expect({ op, refused, others, waited, outcomes }).toEqual({
          op,
          refused,
          others: { otherTry: "409 ask_busy", noId: "409 ask_busy" },
          waited: true,
          outcomes: refused
            ? ["429 usage_cap", "429 usage_cap"]
            : ["noContent", "noContent"],
        });
        expect(o.got.length).toBe(1);
        // A refused answer goes when the member sends the same try again.
        const next = await o.call(op, sent, { id });
        expect({ op, refused, next, told: o.got.length }).toEqual({
          op,
          refused,
          next: "noContent",
          told: refused ? 2 : 1,
        });
      }
  });

  // MUTANT: a running try found by its id alone, so that another member waits
  // for its outcome.
  it("is not the same try from another member: ask_busy at once", async () => {
    const o = office();
    const { id } = o.make({ otherMemberUserIds: ["u2"], prompt: "Who?" });
    const body = { text: "Jim", clientMessageId: TRY };
    o.agent.held = [];
    const first = o.call("asks.reply", body, { id });
    await until(() => o.got.length === 1, "the first try went");
    const shared = await Promise.race([
      o.call("asks.reply", body, { id, as: KIM }),
      Bun.sleep(200).then(() => "waits"),
    ]);
    o.agent.held[0]({ ok: true });
    expect([shared, await first]).toEqual(["409 ask_busy", "noContent"]);
  });

  // MUTANT: a waiting copy that hangs, or answers 204, after a throw.
  it("gets no 'sent' when the first one failed inside the office, and the next copy goes", async () => {
    let fail: (() => void) | null = null;
    const told: string[] = [];
    const o = office({
      deliver: (_identity, _entry, text) => {
        told.push(text);
        return told.length === 1
          ? new Promise((_, reject) => {
              fail = () => reject(new Error("agent killed in flight"));
            })
          : Promise.resolve({ ok: true });
      },
      askAnswerReached: () => false,
    });
    const body = { text: "Jim", clientMessageId: TRY };
    const settled = (p: Promise<string>) => p.catch(() => "threw");
    const first = settled(o.call("asks.reply", body));
    await until(() => fail !== null, "the first try went");
    const copy = settled(o.call("asks.reply", body));
    fail!();
    // A throw is the executor's 500.
    for (const outcome of [await first, await copy])
      expect(outcome).toMatch(/^(threw|500 )/);
    expect(await o.call("asks.reply", body)).toBe("noContent");
    expect(told.length).toBe(2);
  });
});

describe("the same try after its first one was cut", () => {
  // The agent has the answer and the close could not be written: the first
  // try answered 204, and its mark waits for the boot. MUTANTS: the copy
  // refused ask_busy although the agent has the answer; 204 for one the agent
  // does not have, or that nobody can look up.
  it("a mark left behind: sent when the agent has the answer, else ask_busy, and nothing goes twice", async () => {
    for (const [reached, want] of [
      [true, "noContent"],
      [false, "409 ask_busy"],
      [undefined, "409 ask_busy"],
    ] as const) {
      const asked: string[] = [];
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      cleanups.push(() => quiet.mockRestore());
      const o = office(
        reached === undefined
          ? {}
          : {
              askAnswerReached: (agentId, askId, answerId) => {
                asked.push(`${agentId} ${askId} ${typeof answerId}`);
                return reached;
              },
            },
      );
      const body = {
        text: "Jim",
        updatedAt: o.entry.updatedAt,
        clientMessageId: TRY,
      };
      o.agent.held = [];
      const first = o.call("asks.reply", body);
      await until(() => o.got.length === 1, "the first try went");
      o.io.failing = true;
      const [release] = o.agent.held;
      o.agent.held = null;
      release({ ok: true });
      expect(await first).toBe("noContent");
      o.io.failing = false;
      // The enabling state: the mark stayed.
      expect(o.store.answering(o.entry.id)).toBe(true);
      const copy = await o.call("asks.reply", body);
      expect({
        reached,
        copy,
        asked,
        otherTry: await o.call("asks.reply", {
          ...body,
          clientMessageId: OTHER,
        }),
        told: o.got.length,
      }).toEqual({
        reached,
        copy: want,
        asked: reached === undefined ? [] : [`a1 ${o.entry.id} string`],
        otherTry: "409 ask_busy",
        told: 1,
      });
    }
  });

  // MUTANT: settleAtBoot that settles the step but keeps no lastAnswer (404
  // and ask_changed).
  it("a restart between the agent's acceptance and the close: the boot keeps the try, or drops an answer the agent does not have", async () => {
    for (const [op, body] of [
      ["asks.reply", { text: "Jim" }],
      ["asks.rewrite", { text: "Say who" }],
    ] as const)
      for (const reached of [true, false]) {
        const o = office();
        const sent = {
          ...body,
          updatedAt: o.entry.updatedAt,
          clientMessageId: TRY,
        };
        o.agent.held = [];
        const cut = o.call(op, sent);
        await until(() => o.got.length === 1, "the first try went");
        const booted = o.restart(() => reached);
        const [release] = o.agent.held;
        o.agent.held = null;
        expect({
          op,
          reached,
          copy: await o.call(op, sent, { handlers: booted.handlers }),
          told: o.got.length,
        }).toEqual({
          op,
          reached,
          copy: "noContent",
          told: reached ? 1 : 2,
        });
        release({ ok: true });
        await cut;
      }
  });
});

// The member took the answer back, so the ask is open again: a late copy must
// not close it, and must not read as sent. MUTANT: each take-back that keeps
// lastAnswer (its row: noContent).
it("a try whose answer was taken back is refused as ask_changed, is not sent, and leaves the ask open", async () => {
  const ref = (extra: Partial<AskRef>): AskRef => ({
    id: "",
    prompt: "",
    ...extra,
  });
  const rows: [
    string,
    string,
    Record<string, unknown>,
    (o: Office) => Promise<unknown> | unknown,
  ][] = [
    [
      "reply",
      "asks.reply",
      { text: "Jim" },
      (o) => o.store.takeBackAnswer(o.entry.id, ref({}), "u1"),
    ],
    [
      "reply with automate",
      "asks.reply",
      { text: "Jim", automate: "Pick yourself" },
      (o) =>
        o.store.takeBackAnswer(
          o.entry.id,
          ref({ automate: "Pick yourself" }),
          "u1",
        ),
    ],
    [
      "rewrite, its queued message removed",
      "asks.rewrite",
      { text: "Say who" },
      (o) => o.store.takeBackAnswer(o.entry.id, ref({ simplify: true }), "u1"),
    ],
    [
      "rewrite, withdrawn on the card",
      "asks.rewrite",
      { text: "Say who" },
      (o) => o.call("asks.simplifyUndo", {}),
    ],
  ];
  for (const [label, op, body, undo] of rows) {
    const o = office();
    const sent = {
      ...body,
      updatedAt: o.entry.updatedAt,
      clientMessageId: TRY,
    };
    expect(await o.call(op, sent)).toBe("noContent");
    await undo(o);
    const open = o.store.get(o.entry.id);
    const told = o.got.length;
    expect({
      label,
      // The enabling state: the undo reopened or freed the ask.
      open: [open?.id, open?.automateRequest, open?.simplifyRequestedAt],
      copy: await o.call(op, sent),
      told: o.got.length,
      after: Bun.deepEquals(o.store.get(o.entry.id), open),
    }).toEqual({
      label,
      open: [o.entry.id, undefined, undefined],
      copy: "409 ask_changed",
      told,
      after: true,
    });
  }
});

// The agent has the answer in its queue, but the write that settles it failed,
// so the ask still has the answer's mark; then the member takes the queued
// answer back. MUTANTS: a take-back that leaves the mark (`free`, and after the
// boot the copy goes: told 2); one that keeps the version (the copy goes); one
// that takes any answer's mark (`other`); one that is not on disk (`later`).
it("an answer whose close could not be written and that was taken back: the ask is free at once, and a copy is refused, also after a restart", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => quiet.mockRestore());
  for (const [label, op, body, extra, prep] of [
    ["reply", "asks.reply", { text: "Jim" }, {}, undefined],
    [
      "reply with automate",
      "asks.reply",
      { text: "Jim", automate: "Pick yourself" },
      { automate: "Pick yourself" },
      undefined,
    ],
    [
      "rewrite",
      "asks.rewrite",
      { text: "Say who" },
      { simplify: true },
      undefined,
    ],
    ["messaging draft", "asks.reply", { text: "Send" }, {}, draft],
  ] as const) {
    const o = office();
    const id = prep ? prep(o) : o.entry.id;
    const shown = o.store.get(id)!;
    const sent = { ...body, updatedAt: shown.updatedAt, clientMessageId: TRY };
    o.agent.held = [];
    const first = o.call(op, sent, { id });
    await until(() => o.got.length === 1, "the first try went");
    o.io.failing = true;
    const [release] = o.agent.held;
    o.agent.held = null;
    release({ ok: true });
    expect([label, await first]).toEqual([label, "noContent"]);
    o.io.failing = false;
    // The enabling state: the mark stayed.
    const answerId = o.store.get(id)?.answering?.id;
    expect([label, typeof answerId]).toEqual([label, "string"]);
    const ref = (of: string | undefined): AskRef => ({
      id,
      prompt: shown.prompt,
      answerId: of,
      ...extra,
    });
    const other = o.store.takeBackAnswer(id, ref("another-answer"), "u1");
    const stillMarked = o.store.get(id)?.answering?.id === answerId;
    const back = o.store.takeBackAnswer(id, ref(answerId), "u1");
    const { store, handlers } = o.restart(() => false);
    expect({
      label,
      other,
      stillMarked,
      back: back?.id,
      free: !o.store.answering(id),
      copy: await o.call(op, sent, { id }),
      later: await o.call(op, sent, { id, handlers }),
      open: [o.store.get(id)?.prompt, store.get(id)?.prompt],
      told: o.got.length,
    }).toEqual({
      label,
      other: null,
      stillMarked: true,
      back: id,
      free: true,
      copy: "409 ask_changed",
      later: "409 ask_changed",
      open: [shown.prompt, shown.prompt],
      told: 1,
    });
    // The member can answer it again.
    const now = o.store.get(id)!.updatedAt;
    expect([
      label,
      await o.call(
        op,
        { ...sent, updatedAt: now, clientMessageId: OTHER },
        { id },
      ),
      o.got.length,
    ]).toEqual([label, "noContent", 2]);
  }
});

// A Send to a contact cannot be taken back, and nobody knows whether one with
// no answer went out: the page must not send it again by itself.
describe("the same Send of a messaging draft again", () => {
  const unknown = (): MessagingAnswerResult => ({
    kind: "fail",
    status: 504,
    code: "messaging_send_unknown",
    error: "no answer in time",
  });
  const send = (clientMessageId?: string) => ({
    text: "Send",
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
  });

  // MUTANTS: a copy that runs as a first try (sends 2); the id kept in memory
  // only (after the restart); the id written by the first Send only, as
  // `markedBefore` returned early (the second try's copy sends).
  it("after a Send that may have gone out, the copy sends nothing and hears the same, also after a restart; a new tap sends, and then its own copy does not", async () => {
    const o = office();
    o.contact.after = unknown;
    const { id } = o.make({ messaging: DRAFT });
    const steps: [string, string, number][] = [];
    const step = async (label: string, tryId: string, handlers?: Handlers) =>
      steps.push([
        label,
        await o.call("asks.reply", send(tryId), {
          id,
          ...(handlers ? { handlers } : {}),
        }),
        o.contact.sends,
      ]);
    await step("first", TRY);
    await step("copy", TRY);
    await step("copy after a restart", TRY, o.restart(() => false).handlers);
    await step("new tap", OTHER);
    await step("its copy", OTHER);
    await step("its copy after a restart", OTHER, o.restart().handlers);
    const lost = "504 messaging_send_unknown";
    expect(steps).toEqual([
      ["first", lost, 1],
      ["copy", lost, 1],
      ["copy after a restart", lost, 1],
      ["new tap", lost, 2],
      ["its copy", lost, 2],
      ["its copy after a restart", lost, 2],
    ]);
    expect([o.got.length, o.store.get(id)?.id]).toEqual([0, id]);
    // With no id, each Send goes, as before.
    await o.call("asks.reply", send(), { id });
    await o.call("asks.reply", send(), { id });
    expect(o.contact.sends).toBe(4);
  });

  // MUTANTS: the id written after the message left (one more send), on a
  // fresh draft or on one that an earlier Send left marked.
  it("after a restart cut the Send, the copy sends nothing", async () => {
    for (const sentBefore of [false, true]) {
      const o = office();
      const { id } = o.make({ messaging: DRAFT });
      o.contact.after = unknown;
      if (sentBefore) await o.call("asks.reply", send(OTHER), { id });
      let release!: (r: MessagingAnswerResult) => void;
      o.contact.after = () => new Promise((resolve) => (release = resolve));
      const sends = sentBefore ? 2 : 1;
      const cut = o.call("asks.reply", send(TRY), { id });
      await until(() => o.contact.sends === sends, "the message left");
      o.contact.after = unknown;
      const { handlers } = o.restart(() => false);
      expect([
        sentBefore,
        await o.call("asks.reply", send(TRY), { id, handlers }),
        o.contact.sends,
      ]).toEqual([sentBefore, "504 messaging_send_unknown", sends]);
      release(unknown());
      await cut;
    }
  });

  // An edit or a delete of a message can be repeated with no harm, and the
  // copy may be the one that gets it through. MUTANT: the stop of a reply's
  // copy for a change too (sends 1).
  it("of a change to a message goes again", async () => {
    const o = office();
    o.contact.after = unknown;
    const { id } = o.make({
      messaging: {
        ...DRAFT,
        change: { kind: "edit", messageId: "m1", oldText: "see you at 4" },
      },
    });
    await o.call("asks.reply", send(TRY), { id });
    await o.call("asks.reply", send(TRY), { id });
    expect(o.contact.sends).toBe(2);
  });

  // MUTANT: a known failure that leaves the id on the draft (504 for a
  // message that never went).
  it("after a Send that is known to have failed, the copy sends", async () => {
    const o = office();
    o.contact.after = () => ({
      kind: "fail",
      status: 409,
      code: "not_linked",
      error: "not linked",
    });
    const { id } = o.make({ messaging: DRAFT });
    expect(await o.call("asks.reply", send(TRY), { id })).toBe(
      "409 not_linked",
    );
    o.contact.after = () => ({
      kind: "deliver",
      text: "SENT NOTICE",
      outcome: "replied",
      sent: true,
    });
    expect(await o.call("asks.reply", send(TRY), { id })).toBe("noContent");
    expect([o.contact.sends, o.got.length]).toEqual([2, 1]);
  });

  // MUTANT: a known failure that clears the mark of an earlier Send, which
  // may have gone out.
  it("a new tap that is known to have failed leaves the draft marked as maybe out", async () => {
    const o = office();
    o.contact.after = unknown;
    const { id } = o.make({ messaging: DRAFT });
    await o.call("asks.reply", send(TRY), { id });
    o.contact.after = () => ({
      kind: "fail",
      status: 409,
      code: "not_linked",
      error: "not linked",
    });
    expect(await o.call("asks.reply", send(OTHER), { id })).toBe(
      "409 not_linked",
    );
    expect(o.store.get(id)?.messaging?.mayHaveGoneOut).toBe(true);
  });

  // The message is out and only the agent was not told: the copy tells the
  // agent. MUTANT: a marked draft refused before the module sees it (504, the
  // agent never told).
  it("after a Send that went out while the agent was not told, the copy tells the agent and sends nothing", async () => {
    const o = office();
    const { id } = o.make({ messaging: DRAFT });
    o.agent.answers = [REFUSED];
    expect(await o.call("asks.reply", send(TRY), { id })).toBe(
      "429 messaging_sent_not_told",
    );
    o.contact.inRing = true;
    expect(await o.call("asks.reply", send(TRY), { id })).toBe("noContent");
    expect({
      sends: o.contact.sends,
      told: o.got.length,
      open: o.store.get(id),
    }).toEqual({ sends: 1, told: 2, open: null });
  });
});

describe("the try's id on the wire", () => {
  // MUTANTS: a length check with <, or none; a check on one route only.
  it("is a string of 1 to 128 characters on each answer route, and a browser's only", async () => {
    const api: Identity = {
      scope: "api",
      userId: "u1",
      role: "member",
      capabilities: userCapabilities(),
    } as Identity;
    for (const op of [
      "asks.reply",
      "asks.dismiss",
      "asks.postpone",
      "asks.rewrite",
    ]) {
      const o = office();
      const body = { text: "Jim" };
      for (const clientMessageId of ["", "x".repeat(129), 7, null])
        expect([
          op,
          clientMessageId,
          await o.call(op, { ...body, clientMessageId }),
        ]).toEqual([op, clientMessageId, "400 invalid_client_message_id"]);
      expect([
        op,
        await o.call(op, { ...body, clientMessageId: TRY }, { as: api }),
      ]).toEqual([op, "400 client_message_id_not_supported"]);
      expect(o.got.length).toBe(0);
      expect([
        op,
        await o.call(op, { ...body, clientMessageId: "x".repeat(128) }),
      ]).toEqual([op, "noContent"]);
    }
  });

  // MUTANTS: askMemberWire that spreads lastAnswer, or the draft's sendTryId.
  it("reaches no client and no agent: not on an open ask, a closed one or a list", async () => {
    const o = office();
    const SECRET_TRY = "try-kept-inside";
    const rewritten = o.entry.id;
    const closed = o.make({ prompt: "Closed?" }).id;
    const marked = o.make({ messaging: DRAFT }).id;
    await o.call("asks.rewrite", { clientMessageId: SECRET_TRY });
    await o.call(
      "asks.reply",
      { text: "Yes", clientMessageId: SECRET_TRY },
      { id: closed },
    );
    o.contact.after = () => ({
      kind: "fail",
      status: 504,
      code: "messaging_send_unknown",
      error: "no answer",
    });
    await o.call(
      "asks.reply",
      { text: "Send", clientMessageId: SECRET_TRY },
      { id: marked },
    );
    // The enabling state: the office keeps each of the three.
    expect([
      o.store.get(rewritten)?.lastAnswer?.clientMessageId,
      history.getById(closed)?.entry.lastAnswer?.clientMessageId,
      o.store.get(marked)?.messaging?.sendTryId,
    ]).toEqual([SECRET_TRY, SECRET_TRY, SECRET_TRY]);
    const read = async (op: string, id: string, as: Identity) => {
      const r = await o.handlers[op]({
        identity: as,
        params: { askId: id, id: "a1" },
        body: {},
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      });
      if (r.kind !== "json") throw new Error(`${op} ${id}: ${r.kind}`);
      return JSON.stringify(r.body);
    };
    for (const [op, as] of [
      ["asks.get", member],
      ["agents.getAsk", agentIdentity],
    ] as const)
      for (const id of [rewritten, closed, marked]) {
        const body = await read(op, id, as);
        expect([op, id, body.includes(id)]).toEqual([op, id, true]);
        expect([op, id, body.includes(SECRET_TRY)]).toEqual([op, id, false]);
      }
    const list = await read("asks.list", rewritten, member);
    expect(list).toContain(rewritten);
    expect(list).toContain(marked);
    expect(list).not.toContain(SECRET_TRY);
  });
});
