// What changes an open ask in the store: its options, the send mark of a reply
// draft, the runs of its commands, the automate request, a new step, and the
// version each change gives it.

import { describe, it, expect, afterEach } from "bun:test";
import { join } from "path";
import type { AskClosure, AskCommandRun, AskEntry } from "../shared/types.ts";
import { createAskHistory } from "./ask-history.ts";
import { openOfficeDatabase } from "./audit-store.ts";
import { checkOptions, type AskChange, createAskStore } from "./asks.ts";
import { createAskFilePersistence } from "./ask-persistence.ts";
import {
  fileIn,
  DRAFT,
  recordingHistory,
  removeAskDirs,
} from "./test-support/ask-store-fixture.ts";

afterEach(removeAskDirs);

describe("an ask's options", () => {
  it("checks the count, emptiness, length and repeats, after a trim", () => {
    expect(checkOptions([" Jim ", "Dwight"])).toEqual({
      ok: true,
      options: ["Jim", "Dwight"],
    });
    // One option is the "do this, then tell me" ask: its button sends it.
    expect(checkOptions([" Done "])).toEqual({ ok: true, options: ["Done"] });
    const atBounds = "abcdefghij".split("").map((c) => c.repeat(80));
    expect(checkOptions(atBounds)).toEqual({ ok: true, options: atBounds });
    // An 80-character option with spaces around it is in bounds.
    expect(checkOptions([` ${"a".repeat(80)} `, "b"]).ok).toBe(true);
    for (const bad of [
      [],
      "abcdefghijk".split(""),
      ["a", "   "],
      ["a", "b".repeat(81)],
      ["a", " a"],
      ["a", 1],
      "a",
      undefined,
    ])
      expect(`${JSON.stringify(bad)} ${checkOptions(bad).ok}`).toBe(
        `${JSON.stringify(bad)} false`,
      );
  });
});

describe("the send mark of a reply draft", () => {
  // Task 6f8bf5b4: a Send of the draft got no answer in time, so the reply
  // may have gone out. The mark lives on the draft, as long as it is open.
  it("marks an open draft whose Send had no answer, keeps the draft as it was, and the next store reads the mark; a second mark changes nothing", () => {
    const { path } = fileIn();
    const first = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    const draft = { ...DRAFT, channelId: "c1", replyTo: "m1" };
    const made = first.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send this?",
      options: ["Send", "Don't send"],
      messaging: draft,
    });
    if (!made.ok) throw new Error("create failed");
    const marked = { ...draft, mayHaveGoneOut: true as const };
    expect(first.markSendUnknown(made.entry.id)?.messaging).toEqual(marked);
    expect(first.get(made.entry.id)).toEqual({
      ...made.entry,
      messaging: marked,
    });
    expect(first.markSendUnknown(made.entry.id)?.messaging).toEqual(marked);
    const second = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    expect(second.get(made.entry.id)).toEqual({
      ...made.entry,
      messaging: marked,
    });
  });

  // Task 9bc398c2: the asks handler marks a draft before its Send leaves and
  // clears the mark when the Send failed for a known reason. The clear keeps
  // the version (updatedAt) and the draft as it was, and the next store reads
  // the draft unmarked.
  // MUTANT: unmark that bumps updatedAt (dies on the version), drops
  // channelId/replyTo (dies on the draft), or only clears memory (dies on the
  // second store).
  it("unmarks a marked draft, keeps its version and draft, and the next store reads it unmarked; an unmarked draft is returned as it is", () => {
    const { path } = fileIn();
    const first = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    const draft = { ...DRAFT, channelId: "c1", replyTo: "m1" };
    const made = first.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send this?",
      options: ["Send", "Don't send"],
      messaging: draft,
    });
    if (!made.ok) throw new Error("create failed");
    expect(first.markSendUnknown(made.entry.id)?.messaging).toEqual({
      ...draft,
      mayHaveGoneOut: true,
    });
    const version = first.get(made.entry.id)?.updatedAt;
    expect(first.unmarkSendUnknown(made.entry.id)).toEqual(made.entry);
    expect(first.get(made.entry.id)).toEqual(made.entry);
    expect(first.get(made.entry.id)?.updatedAt).toBe(version);
    // A second unmark: the draft as it is.
    expect(first.unmarkSendUnknown(made.entry.id)).toEqual(made.entry);
    const second = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    expect(second.get(made.entry.id)).toEqual(made.entry);
  });

  it("marks and unmarks nothing, and writes nothing, for an ask that is gone, closed, or not a draft; the unmark of a draft with no mark writes nothing", () => {
    const saves: AskEntry[][] = [];
    const store = createAskStore({
      persistence: {
        load: () => ({ kind: "missing" }),
        save: (entries) => void saves.push(structuredClone(entries)),
        quarantine: () => true,
      },
    });
    const draft = {
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Send this?",
      options: ["Send", "Don't send"],
      messaging: DRAFT,
    };
    const plain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Go?",
    });
    const closed = store.create(draft);
    const open = store.create(draft);
    if (!plain.ok || !closed.ok || !open.ok) throw new Error("create failed");
    store.markSendUnknown(closed.entry.id);
    store.remove(closed.entry.id, { outcome: "dismissed" });
    const before = saves.length;
    for (const write of ["markSendUnknown", "unmarkSendUnknown"] as const)
      for (const [label, id] of [
        ["plain", plain.entry.id],
        ["closed draft", closed.entry.id],
        ["no such ask", "nope"],
      ] as const)
        expect([write, label, store[write](id)]).toEqual([write, label, null]);
    expect(store.unmarkSendUnknown(open.entry.id)).toEqual(open.entry);
    expect(saves.length).toBe(before);
    expect(store.get(plain.entry.id)).toEqual(plain.entry);
  });
});

describe("the member's runs of an ask's commands (task c3b91695)", () => {
  const run = (
    command: string,
    over: Partial<AskCommandRun> = {},
  ): AskCommandRun => ({
    command,
    by: "u1",
    startedAt: 1,
    state: "running",
    ...over,
  });
  function storeWith(commands: string[]) {
    const { path } = fileIn();
    const changes: AskChange[] = [];
    const store = createAskStore({
      persistence: createAskFilePersistence(path),
      onChange: (c) => changes.push(c),
    });
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Run the checks?",
      affordances: { commands },
    });
    if (!made.ok) throw new Error("create failed");
    const reopen = () =>
      createAskStore({ persistence: createAskFilePersistence(path) });
    return { store, id: made.entry.id, changes, reopen };
  }

  it("keeps one run per command, persists it and pushes the entry", () => {
    const { store, id, changes, reopen } = storeWith(["bun test", "bun lint"]);
    changes.length = 0;
    expect(store.setRun(id, "bun test", run("bun test"))).not.toBeNull();
    store.setRun(id, "bun lint", run("bun lint"));
    const done = run("bun test", {
      state: "done",
      exitCode: 0,
      output: "ok\n",
    });
    store.setRun(id, "bun test", done);
    const runs = store.get(id)!.runs ?? [];
    expect(runs.filter((r) => r.command === "bun test")).toEqual([done]);
    expect(runs.map((r) => r.command).sort()).toEqual(["bun lint", "bun test"]);
    expect(changes.map((c) => c.kind)).toEqual([
      "upserted",
      "upserted",
      "upserted",
    ]);
    expect(changes.at(-1)!.entry.runs).toEqual(runs);
    expect(reopen().get(id)!.runs).toEqual(runs);

    // Null takes the command's run back; the other stays.
    store.setRun(id, "bun test", null);
    expect(store.get(id)!.runs?.map((r) => r.command)).toEqual(["bun lint"]);
  });

  it("writes nothing for a command the ask does not list, or an ask that is gone", () => {
    const { store, id, changes } = storeWith(["bun test"]);
    changes.length = 0;
    expect(store.setRun(id, "rm -rf ~", run("rm -rf ~"))).toBeNull();
    expect(store.setRun("nosuchid", "bun test", run("bun test"))).toBeNull();
    expect(store.get(id)!.runs ?? []).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("an agent edit that drops a command drops its run, and keeps the others", () => {
    const { store, id } = storeWith(["bun test", "bun lint"]);
    store.setRun(
      id,
      "bun test",
      run("bun test", { state: "done", exitCode: 1 }),
    );
    store.setRun(id, "bun lint", run("bun lint"));
    store.edit(id, "Run the lint?", undefined, undefined, {
      commands: ["bun lint", "bun typecheck"],
    });
    expect(store.get(id)!.runs?.map((r) => r.command)).toEqual(["bun lint"]);
    // A prompt-only edit keeps every run.
    store.edit(id, "Run it now?");
    expect(store.get(id)!.runs?.map((r) => r.command)).toEqual(["bun lint"]);
  });

  it("at boot, marks each running run lost, leaves a finished one, and persists it", () => {
    const { store, id, reopen } = storeWith(["bun test", "bun lint"]);
    const finished = run("bun lint", { state: "done", exitCode: 0 });
    store.setRun(id, "bun test", run("bun test"));
    store.setRun(id, "bun lint", finished);
    const booted = reopen();
    const marked = booted.markLostRuns();
    expect(marked.map((m) => [m.entry.id, m.run.command, m.run.state])).toEqual(
      [[id, "bun test", "lost"]],
    );
    const runs = booted.get(id)!.runs ?? [];
    expect(runs.find((r) => r.command === "bun test")?.state).toBe("lost");
    expect(runs.find((r) => r.command === "bun lint")).toEqual(finished);
    expect(reopen().markLostRuns()).toEqual([]);
  });
});

// The rule stage of "... and automate" in the store (task 1b4dfa91):
// markAutomate keeps the answer on the open entry (an answered event, and
// the stop of a ringing page's alarm), every close of an entry at its rule
// stage records the member's answer (plus the rule only on a done step).
// Seam: the store on a temp file, with the history as a recording fake.
describe("an ask's automate request (task 1b4dfa91)", () => {
  const LINE = "Tab order: go with your pick.";
  const STEP = {
    kind: "instructions-line" as const,
    scope: "agent" as const,
    line: LINE,
    targetId: "a1",
  };
  function ruleStore() {
    const { path } = fileIn();
    const pages: string[] = [];
    const { history, events, closures } = recordingHistory();
    const open = () =>
      createAskStore({
        persistence: createAskFilePersistence(path),
        now: () => 5_000,
        history,
        onPage: (entry, event) => pages.push(`${event} ${entry.id}`),
      });
    const store = open();
    const made = (over: Partial<Parameters<typeof store.create>[0]> = {}) => {
      const r = store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Ship it?",
        ...over,
      });
      if (!r.ok) throw new Error(`create failed: ${r.code}`);
      return r.entry;
    };
    // An entry at its rule stage, optionally with its rule.
    const answered = (withRule: boolean) => {
      const entry = made();
      store.markAutomate(entry.id, "u1", "Pick yourself.", {
        outcome: "replied",
        text: "Ship now",
      });
      if (withRule)
        store.edit(
          entry.id,
          entry.prompt,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { step: STEP },
        );
      return store.get(entry.id)!;
    };
    return { store, made, answered, closures, events, pages, open };
  }
  const ANSWER: Omit<AskClosure, "at"> = {
    outcome: "replied",
    byUserId: "u1",
    answer: "Ship now",
    automate: "Pick yourself.",
  };

  it("markAutomate with an answer keeps the entry open with the request, records one answered event, and acks a ringing page as the answerer", () => {
    const s = ruleStore();
    const paged = s.made({ page: { recipients: ["u1"] } });
    s.pages.length = 0;
    const after = s.store.markAutomate(paged.id, "u1", "Pick yourself.", {
      outcome: "replied",
      text: "Ship now",
    });
    expect(after?.automateRequest).toEqual({
      at: 5_000,
      byUserId: "u1",
      words: "Pick yourself.",
      answer: { outcome: "replied", text: "Ship now", at: 5_000 },
    });
    expect(s.store.get(paged.id)?.automateRequest?.answer?.outcome).toBe(
      "replied",
    );
    expect([
      s.store.get(paged.id)?.page?.state,
      s.store.get(paged.id)?.page?.ackedByUserId,
    ]).toEqual(["acked", "u1"]);
    expect(s.pages).toEqual([`acked ${paged.id}`]);
    expect(
      s.events.map((e) => e.event).filter((e) => e.kind === "answered"),
    ).toEqual([
      {
        kind: "answered",
        at: 5_000,
        byUserId: "u1",
        outcome: "replied",
        answer: "Ship now",
        automate: "Pick yourself.",
      },
    ]);
    expect(s.closures).toEqual([]);
    expect(s.open().get(paged.id)).toEqual(after);
  });

  it("markAutomate without an answer (Rewrite and automate) keeps the words only, with no answered event; a gone entry gives null", () => {
    const s = ruleStore();
    const entry = s.made();
    const after = s.store.markAutomate(entry.id, "u1", "Pick yourself.");
    expect(after?.automateRequest).toEqual({
      at: 5_000,
      byUserId: "u1",
      words: "Pick yourself.",
    });
    expect(s.events.filter((e) => e.event.kind === "answered")).toEqual([]);
    expect(s.store.markAutomate("nope0000", "u1", "x")).toBe(null);
  });

  it("every close at the rule stage records the answer the member gave, if any; only a done step adds the rule", () => {
    const s = ruleStore();
    const cases: [string, AskEntry, Parameters<typeof s.store.remove>[1]][] =
      [];
    const done = s.answered(true);
    cases.push(["done", done, { outcome: "done" }]);
    const declined = s.answered(true);
    cases.push([
      "declined",
      declined,
      { outcome: "dismissed", byUserId: "u1", answer: "Not worth it" },
    ]);
    const withdrawn = s.answered(true);
    cases.push(["withdrawn", withdrawn, { outcome: "withdrawn" }]);
    const noRule = s.answered(false);
    cases.push(["withdrawn, no rule", noRule, { outcome: "withdrawn" }]);
    // Words only: a "Rewrite and automate" the member never answered.
    const waiting = s.made();
    s.store.markAutomate(waiting.id, "u1", "Pick yourself.");
    cases.push(["withdrawn, no answer", waiting, { outcome: "withdrawn" }]);
    for (const [, entry, close] of cases) s.store.remove(entry.id, close);
    const removedAgent = s.store.create({
      agentId: "a9",
      memberUserId: "u1",
      prompt: "Gone?",
    });
    if (!removedAgent.ok) throw new Error("create failed");
    s.store.markAutomate(removedAgent.entry.id, "u1", "Pick yourself.", {
      outcome: "replied",
      text: "Ship now",
    });
    s.store.removeAgent("a9");
    const got = (id: string) => {
      const closure = s.closures.find((x) => x.askId === id)?.closure;
      if (!closure) return null;
      const { at: _at, ...rest } = closure;
      return rest;
    };
    expect({
      done: got(done.id),
      declined: got(declined.id),
      withdrawn: got(withdrawn.id),
      noRule: got(noRule.id),
      waiting: got(waiting.id),
      removedAgent: got(removedAgent.entry.id),
    }).toEqual({
      done: { ...ANSWER, rule: LINE },
      declined: ANSWER,
      withdrawn: ANSWER,
      noRule: ANSWER,
      waiting: { outcome: "withdrawn" },
      removedAgent: ANSWER,
    });
  });
});

// Task 9e392b0a: the agent replaces the step of a step ask in place. The
// store stamps when the step last changed (stepAt), so a step that counts
// what was made since the ask opened counts from the edit.
describe("an edit of a step ask's step", () => {
  const STEP = {
    kind: "whatsapp-route" as const,
    chatName: "Laura",
    agentId: "a2",
  };
  const WITH_PHONE = { ...STEP, phone: "447700900456" };

  it("stamps the edit's time only when the step changes, records the old step once, and keeps the stamp across a reload", () => {
    const { path } = fileIn();
    let clock = 1_000;
    const { history, events } = recordingHistory();
    const open = () =>
      createAskStore({
        persistence: createAskFilePersistence(path),
        now: () => clock,
        history,
      });
    const store = open();
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Route Laura?",
      step: STEP,
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    const editStep = (step?: AskEntry["step"], prompt = "Route Laura?") =>
      store.edit(
        id,
        prompt,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        step ? { step } : {},
      );
    const edits = () =>
      events.map((e) => e.event).filter((e) => e.kind === "edited");

    // The same step again: nothing changed.
    clock = 2_000;
    editStep({ ...STEP });
    expect([store.get(id)?.stepAt, edits()]).toEqual([undefined, []]);

    clock = 3_000;
    editStep(WITH_PHONE);
    expect([store.get(id)?.step, store.get(id)?.stepAt]).toEqual([
      WITH_PHONE,
      3_000,
    ]);
    expect(edits().map((e) => e.before)).toEqual([{ step: STEP }]);

    // An edit of the prompt alone keeps the stamp.
    clock = 4_000;
    editStep(undefined, "Route Laura now?");
    expect(store.get(id)?.stepAt).toBe(3_000);

    const reloaded = open().get(id);
    expect([reloaded?.step, reloaded?.stepAt]).toEqual([WITH_PHONE, 3_000]);
  });
});

// An answer names the version of the ask its card showed, the entry's
// updatedAt (task 41d23a98), and the answer routes refuse it when the ask
// changed since. So every write that changes the ask gives it a new version,
// also two writes in one millisecond and a write after the clock stepped back
// (the CI desktop's clock can step back by up to ~3 s).
describe("an ask's version (task 41d23a98)", () => {
  const databases: { close(): void }[] = [];
  afterEach(() => {
    for (const db of databases.splice(0)) db.close();
  });

  it("every change of the ask gives a larger updatedAt, with the clock stuck or stepped back", () => {
    const { dir } = fileIn();
    const db = openOfficeDatabase(join(dir, "office.sqlite"));
    databases.push(db);
    let clock = 1_000;
    const store = createAskStore({
      persistence: {
        load: () => ({ kind: "missing" }),
        save: () => {},
        quarantine: () => true,
      },
      history: createAskHistory(db),
      now: () => clock,
    });
    const make = (input: Parameters<typeof store.create>[0]) => {
      const made = store.create(input);
      if (!made.ok) throw new Error(made.code);
      return made.entry;
    };
    const a = make({ agentId: "a1", memberUserId: "u1", prompt: "Ship it?" });
    const paged = make({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Disk full",
      page: { recipients: ["u1"] },
    });
    const closed = make({ agentId: "a1", memberUserId: "u1", prompt: "Go?" });
    // The enabling state: every ask starts at the stuck clock.
    expect([a, paged, closed].map((e) => e.updatedAt)).toEqual([
      1_000, 1_000, 1_000,
    ]);
    const versions: Array<[string, number | undefined]> = [];
    const step = (label: string, id: string, write: () => unknown) => {
      const before = store.get(id)?.updatedAt;
      write();
      const after = store.get(id)?.updatedAt;
      versions.push([
        label,
        before !== undefined && after !== undefined && after > before
          ? 1
          : undefined,
      ]);
    };
    // The clock does not move: every write is in the same millisecond.
    step("edit", a.id, () => store.edit(a.id, "Ship it today?"));
    step("rewrite request", a.id, () => store.requestSimplify(a.id, "u1"));
    step("rewrite request withdrawn", a.id, () =>
      store.cancelSimplify(a.id, "u1"),
    );
    // The clock steps back.
    clock = 900;
    step("rewrite and automate", a.id, () =>
      store.markAutomate(a.id, "u1", "Pick yourself"),
    );
    step("answer with automate", a.id, () =>
      store.markAutomate(a.id, "u1", "Pick yourself", {
        outcome: "replied",
        text: "Yes",
      }),
    );
    step("automate answer taken back", a.id, () =>
      store.takeBackAnswer(
        a.id,
        { id: a.id, prompt: "Ship it today?", automate: "Pick yourself" },
        "u1",
      ),
    );
    step("re-raise with new text", paged.id, () =>
      store.reraise(paged.id, "Disk full again", { office: "whatsapp" }),
    );
    clock = 1_000;
    store.remove(closed.id, {
      outcome: "replied",
      byUserId: "u1",
      answer: "Yes",
    });
    clock = 900;
    const reopened = store.takeBackAnswer(
      closed.id,
      { id: closed.id, prompt: "Go?" },
      "u1",
    );
    expect(reopened?.id).toBe(closed.id);
    versions.push([
      "reply taken back",
      (reopened?.updatedAt ?? 0) > closed.updatedAt ? 1 : undefined,
    ]);
    expect(versions).toEqual([
      ["edit", 1],
      ["rewrite request", 1],
      ["rewrite request withdrawn", 1],
      ["rewrite and automate", 1],
      ["answer with automate", 1],
      ["automate answer taken back", 1],
      ["re-raise with new text", 1],
      ["reply taken back", 1],
    ]);
  });
});
