// Task 3d7c839e (gap 5 of formal/asks): the store's side of an answer on
// its way to the agent.

import { describe, it, expect, afterEach } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { AskAnswerStep, AskEntry } from "../shared/types.ts";
import { createAskHistory } from "./ask-history.ts";
import { openOfficeDatabase } from "./audit-store.ts";
import { createAskStore } from "./asks.ts";
import {
  createAskFilePersistence,
  type AskPersistence,
} from "./ask-persistence.ts";
import { type AskAudienceDeps } from "./ask-audience.ts";
import { askAgentWire, askMemberWire } from "./ask-wire.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function fileIn(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "isomux-asks-answering-"));
  dirs.push(dir);
  return { dir, path: join(dir, "asks.json") };
}

// Task 3d7c839e (gap 5 of formal/asks): the answer's mark is written before
// the answer goes to the agent, so a server stop between the agent's
// acceptance and the ask's close leaves a mark, not an open ask. The mark
// keeps the ask busy; the agent's acceptance settles it (the step it names
// runs), a refusal drops it, and a boot settles or drops each mark from the
// agent's chat and queue (`reached`). The handler side is in
// server/routes/handlers/asks-answer-versions.test.ts; the office's boot wiring in
// server/test-support/asks.test.ts.
describe("an answer on its way to the agent (task 3d7c839e)", () => {
  const databases: { close(): void }[] = [];
  afterEach(() => {
    for (const db of databases.splice(0)) db.close();
  });

  // One asks.json and one history database; open() is a store as a boot
  // makes it from them. `failing` makes every write throw.
  function marks() {
    const { dir, path } = fileIn();
    const db = openOfficeDatabase(join(dir, "office.sqlite"));
    databases.push(db);
    const history = createAskHistory(db);
    const file = createAskFilePersistence(path);
    const io = { saves: 0, failing: false };
    const persistence: AskPersistence = {
      ...file,
      save: (entries) => {
        if (io.failing) throw new Error("disk full");
        io.saves++;
        file.save(entries);
      },
    };
    const open = () =>
      createAskStore({ persistence, history, now: () => 1_000 });
    const store = open();
    const make = (prompt: string) => {
      const made = store.create({ agentId: "a1", memberUserId: "u1", prompt });
      if (!made.ok) throw new Error(made.code);
      return made.entry;
    };
    return { store, open, make, history, io };
  }
  const REPLY = {
    kind: "close" as const,
    how: { outcome: "replied" as const, byUserId: "u1", answer: "Dwight" },
  };

  // MUTANTS: sendingAnswer that keeps the mark in memory only (dies on the
  // loaded store's mark); answering() that reads the in-flight set only
  // (dies on the loaded store's answering).
  it("writes the mark before the answer goes: a store loaded from the file sees it, and the ask is busy there", () => {
    const m = marks();
    const ask = m.make("Who gives the toast?");
    const before = m.io.saves;
    const answerId = m.store.sendingAnswer(ask.id, REPLY);
    expect(typeof answerId).toBe("string");
    expect(answerId).not.toBe("");
    expect(m.io.saves).toBe(before + 1);
    const loaded = m.open();
    expect({
      mark: loaded.get(ask.id)?.answering,
      busy: loaded.answering(ask.id),
      busyHere: m.store.answering(ask.id),
    }).toEqual({
      mark: { id: answerId!, at: 1_000, then: REPLY },
      busy: true,
      busyHere: true,
    });
    // A mark is not a change of the ask: the version the member's card
    // shows stays, so an answer that is refused can be sent again as it was.
    expect(loaded.get(ask.id)?.updatedAt).toBe(ask.updatedAt);
  });

  it("writes nothing for an ask that is gone", () => {
    const m = marks();
    const before = m.io.saves;
    expect(m.store.sendingAnswer("nope", REPLY)).toBeNull();
    expect(m.io.saves).toBe(before);
  });

  // MUTANTS: settleAnswer that ignores the answer id (dies on the other
  // answer's settle); one that closes without the mark's close input (dies
  // on the history row); remove() that records the entry with its mark
  // (dies on the recorded entry).
  it("settles the answer the agent has: the ask closes in one write, with the mark's outcome, and no mark in its history row", () => {
    const m = marks();
    const ask = m.make("Who gives the toast?");
    const answerId = m.store.sendingAnswer(ask.id, REPLY)!;
    // Another answer's id settles nothing.
    expect(m.store.settleAnswer(ask.id, `${answerId}x`)).toBeNull();
    expect(m.store.get(ask.id)?.answering?.id).toBe(answerId);
    const before = m.io.saves;
    expect(m.store.settleAnswer(ask.id, answerId)?.id).toBe(ask.id);
    expect(m.io.saves).toBe(before + 1);
    const row = m.history.getById(ask.id);
    expect({
      open: m.store.get(ask.id),
      busy: m.store.answering(ask.id),
      loaded: m.open().get(ask.id),
      closure: {
        outcome: row?.closure.outcome,
        byUserId: row?.closure.byUserId,
        answer: row?.closure.answer,
      },
      recordedMark: row?.entry.answering,
    }).toEqual({
      open: null,
      busy: false,
      loaded: null,
      closure: { outcome: "replied", byUserId: "u1", answer: "Dwight" },
      recordedMark: undefined,
    });
  });

  // MUTANT: dropAnswer that clears the mark in memory only (dies on the
  // loaded store).
  it("drops the mark of a refused answer: the ask is as it was, also in the file", () => {
    const m = marks();
    const ask = m.make("Who gives the toast?");
    const answerId = m.store.sendingAnswer(ask.id, REPLY)!;
    m.store.dropAnswer(ask.id, `${answerId}x`);
    expect(m.store.get(ask.id)?.answering?.id).toBe(answerId);
    m.store.dropAnswer(ask.id, answerId);
    expect({
      here: m.store.get(ask.id),
      loaded: m.open().get(ask.id),
      busy: m.store.answering(ask.id),
    }).toEqual({ here: ask, loaded: ask, busy: false });
  });

  // The writeFail limit of the model: the agent has the answer, the close
  // cannot be written. The ask stays busy, never answered twice; the next
  // boot settles it.
  it("keeps the mark and the ask busy when the settle or the drop cannot be written", () => {
    const m = marks();
    const ask = m.make("Who gives the toast?");
    const answerId = m.store.sendingAnswer(ask.id, REPLY)!;
    m.io.failing = true;
    expect(() => m.store.settleAnswer(ask.id, answerId)).toThrow();
    expect(() => m.store.dropAnswer(ask.id, answerId)).toThrow();
    expect({
      mark: m.store.get(ask.id)?.answering?.id,
      busy: m.store.answering(ask.id),
    }).toEqual({ mark: answerId, busy: true });
    m.io.failing = false;
    const booted = m.open();
    booted.settleAtBoot(() => true);
    expect(booted.get(ask.id)).toBeNull();
    expect(m.history.getById(ask.id)?.closure.outcome).toBe("replied");
  });

  it("writes no mark when the write fails, and the ask is not busy", () => {
    const m = marks();
    const ask = m.make("Who gives the toast?");
    m.io.failing = true;
    expect(() => m.store.sendingAnswer(ask.id, REPLY)).toThrow();
    expect({
      here: m.store.get(ask.id),
      busy: m.store.answering(ask.id),
    }).toEqual({ here: ask, busy: false });
  });

  // MUTANTS: settleAtBoot that settles every mark (dies on the unreached
  // ask); one that drops every mark (dies on each reached one); a `then`
  // step mapped to the wrong store change (dies on that row); one write
  // per mark (dies on the write count).
  it("at boot, runs each reached answer's step and drops each other mark, in one write", () => {
    const m = marks();
    const closed = m.make("Ship it?");
    const automate = m.make("Merge the queue?");
    const simplify = m.make("Rotate the keys?");
    const undo = m.make("Bump the version?");
    expect(m.store.requestSimplify(undo.id, "u1")).not.toBeNull();
    const unreached = m.make("Who locks up?");
    const unreachedBefore = m.store.get(unreached.id)!;
    const ids = new Map<string, string>();
    const send = (id: string, then: AskAnswerStep) =>
      ids.set(id, m.store.sendingAnswer(id, then)!);
    send(closed.id, {
      kind: "close",
      how: { outcome: "postponed", byUserId: "u1", answer: "Monday" },
    });
    send(automate.id, {
      kind: "automate",
      byUserId: "u1",
      words: "Merge when green",
      answer: { outcome: "replied", text: "Yes" },
    });
    send(simplify.id, {
      kind: "simplify",
      byUserId: "u1",
      words: "Say which keys",
      automate: "Rotate monthly",
    });
    send(undo.id, { kind: "simplifyUndo", byUserId: "u1" });
    send(unreached.id, REPLY);

    const booted = m.open();
    const seen: string[] = [];
    const before = m.io.saves;
    const settled = booted.settleAtBoot((entry) => {
      // `reached` is asked with the entry and its mark.
      seen.push(`${entry.id}:${entry.answering?.id === ids.get(entry.id)}`);
      return entry.id !== unreached.id;
    });
    expect(m.io.saves).toBe(before + 1);
    expect(seen.sort()).toEqual(
      [closed, automate, simplify, undo, unreached]
        .map((e) => `${e.id}:true`)
        .sort(),
    );
    expect(settled.map((e) => e.id).sort()).toEqual(
      [closed, automate, simplify, undo, unreached].map((e) => e.id).sort(),
    );
    const row = m.history.getById(closed.id);
    const after = (id: string) => booted.get(id);
    expect({
      closed: after(closed.id),
      closure: [
        row?.closure.outcome,
        row?.closure.byUserId,
        row?.closure.answer,
      ],
      automate: after(automate.id)?.automateRequest,
      simplify: [
        typeof after(simplify.id)?.simplifyRequestedAt,
        after(simplify.id)?.automateRequest?.words,
        after(simplify.id)?.automateRequest?.answer,
      ],
      undo: after(undo.id)?.simplifyRequestedAt,
      unreached: after(unreached.id),
      marks: [automate, simplify, undo].map((e) => after(e.id)?.answering),
      busy: [closed, automate, simplify, undo, unreached].map((e) =>
        booted.answering(e.id),
      ),
    }).toEqual({
      closed: null,
      closure: ["postponed", "u1", "Monday"],
      automate: {
        at: 1_000,
        byUserId: "u1",
        words: "Merge when green",
        answer: { outcome: "replied", text: "Yes", at: 1_000 },
      },
      simplify: ["number", "Rotate monthly", undefined],
      undo: undefined,
      unreached: unreachedBefore,
      marks: [undefined, undefined, undefined],
      busy: [false, false, false, false, false],
    });
    // What the boot wrote is what the next boot reads.
    const next = m.open();
    expect(
      [automate, simplify, undo, unreached].map((e) => next.get(e.id)),
    ).toEqual(
      [automate, simplify, undo, unreached].map((e) => booted.get(e.id)),
    );
  });

  it("at boot with no mark, writes nothing", () => {
    const m = marks();
    m.make("Ship it?");
    const before = m.io.saves;
    expect(m.open().settleAtBoot(() => true)).toEqual([]);
    expect(m.io.saves).toBe(before);
  });

  // A3: an ask closed some other way while its mark waits (an office close,
  // a step done at boot), then reopened by a take-back of its answer, is
  // not busy. MUTANT: remove() that records the entry with its mark (dies
  // on busy).
  it("an ask closed with its mark and reopened by a take-back carries no mark and is not busy", () => {
    const m = marks();
    const ask = m.make("Ship it?");
    m.store.sendingAnswer(ask.id, REPLY);
    m.store.remove(ask.id, {
      outcome: "replied",
      byUserId: "u1",
      answer: "Yes",
    });
    const reopened = m.store.takeBackAnswer(
      ask.id,
      { id: ask.id, prompt: "Ship it?" },
      "u1",
    );
    // The enabling state: the take-back reopened it.
    expect(reopened?.id).toBe(ask.id);
    expect({
      mark: m.store.get(ask.id)?.answering,
      busy: m.store.answering(ask.id),
      loaded: m.open().answering(ask.id),
    }).toEqual({ mark: undefined, busy: false, loaded: false });
  });

  // An older release reads the mark as a key it does not know; a later
  // release's step this one does not know is dropped at boot, not run.
  // A malformed mark of a known kind makes the file corrupt.
  it("loads a mark of a step it does not know and drops it at boot; quarantines a malformed one", () => {
    for (const [label, mark, loads] of [
      ["no id", { at: 5, then: REPLY }, false],
      [
        "close with no how",
        { id: "n1", at: 5, then: { kind: "close" } },
        false,
      ],
      [
        "automate with no words",
        { id: "n1", at: 5, then: { kind: "automate" } },
        false,
      ],
      ["unknown step", { id: "n1", at: 5, then: { kind: "later" } }, true],
    ] as const) {
      const { dir, path } = fileIn();
      const first = createAskStore({
        persistence: createAskFilePersistence(path),
      });
      const made = first.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Go?",
      });
      if (!made.ok) throw new Error(made.code);
      writeFileSync(path, JSON.stringify([{ ...made.entry, answering: mark }]));
      const store = createAskStore({
        persistence: createAskFilePersistence(path),
      });
      const corrupt = readdirSync(dir).some((f) =>
        f.startsWith("asks.json.corrupt-"),
      );
      if (!loads) {
        expect({ label, corrupt }).toEqual({ label, corrupt: true });
        continue;
      }
      expect({ label, corrupt, busy: store.answering(made.entry.id) }).toEqual({
        label,
        corrupt: false,
        busy: true,
      });
      store.settleAtBoot(() => true);
      expect({
        label,
        open: store.get(made.entry.id)?.id,
        mark: store.get(made.entry.id)?.answering,
        busy: store.answering(made.entry.id),
      }).toEqual({ label, open: made.entry.id, mark: undefined, busy: false });
    }
  });

  // The mark holds the member's words before the agent has them: it is
  // the server's, never on a wire. MUTANT: askMemberWire spreading the
  // entry with its mark (dies on both).
  it("never puts the mark on the member's or the agent's wire", () => {
    const m = marks();
    const ask = m.make("Ship it?");
    // Built here, not through sendingAnswer: the wire is the subject.
    const marked: AskEntry = {
      ...ask,
      answering: { id: "n1", at: 1_000, then: REPLY },
    };
    const audience: AskAudienceDeps = {
      isOfficeOwner: () => false,
      agentRoomId: () => "r1",
      canSeeRoom: () => true,
      roomHidden: () => false,
      roomMemberIds: () => [],
    };
    expect([
      "answering" in askMemberWire(marked, () => "pat", audience),
      "answering" in askAgentWire(marked, () => "pat", audience),
    ]).toEqual([false, false]);
  });
});
