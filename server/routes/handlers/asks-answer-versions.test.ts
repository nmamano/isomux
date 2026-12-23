// An answer and the ask's version (an edit or a delete while an answer is on
// its way), and the answering mark a server stop leaves. Shared rig:
// server/test-support/ask-routes-fixture.ts.

import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { askHandlers, type AsksDeps } from "./asks.ts";
import { createAskStore } from "../../asks.ts";
import { type AskPersistence } from "../../ask-persistence.ts";
import type { AskHistory } from "../../ask-history.ts";
import type { RouteHandler } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import type { AskRunResult } from "../../ask-command-runner.ts";
import type { AskClosure, AskEntry } from "../../../shared/types.ts";
import { member, rig } from "../../test-support/ask-routes-fixture.ts";
import {
  agentCapabilities,
  appCapabilities,
} from "../../policy/capabilities.ts";

// Gaps 1-4 of the asks model (formal/asks, task 41d23a98). The Inbox holds an
// answer for its Undo time before it posts it, and the agent can edit the ask
// meanwhile: the answer names the version its card showed (updatedAt), and an
// answer to an older version is refused before anything is sent. An edit or
// a delete while an answer is on its way is refused too, so the answer never
// closes a text it did not answer, and a withdrawn ask is never answered.
describe("an answer and the ask's version (task 41d23a98)", () => {
  afterEach(() => {
    setSystemTime();
  });
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(false),
  };
  const appIdentity: Identity = {
    scope: "app",
    userId: "u1",
    role: "member",
    appName: "one",
    capabilities: appCapabilities(null),
  };
  const call = (
    identity: Identity,
    params: Record<string, string>,
    body: unknown,
  ) => ({
    identity,
    params,
    body,
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
  });
  // The rig with a delivery that also records the prompt the agent reads
  // (deliverAskAnswer quotes entry.prompt). `accept`: the agent takes each
  // message at once, so a refusal test that today's code lets through ends
  // on its assertion, not on a delivery held forever.
  function versionRig(accept = false) {
    const prompts: string[] = [];
    const held: Array<(result: UserSendAcceptance) => void> = [];
    const t = rig({
      deliver: (_identity, entry) => {
        prompts.push(entry.prompt);
        if (accept) return Promise.resolve({ ok: true });
        return new Promise((resolve) => held.push(resolve));
      },
    });
    const answer = (
      opId: string,
      body: Record<string, unknown>,
      askId = t.entry.id,
    ) => t.outcome(t.handlers[opId](call(member, { askId }, body)));
    const agentEdit = (body: Record<string, unknown>, askId = t.entry.id) =>
      t.outcome(
        t.handlers["agents.editAsk"](
          call(agentIdentity, { id: "a1", askId }, body),
        ),
      );
    const agentDelete = (askId = t.entry.id) =>
      t.outcome(
        t.handlers["agents.deleteAsk"](
          call(agentIdentity, { id: "a1", askId }, {}),
        ),
      );
    return { ...t, prompts, held, answer, agentEdit, agentDelete };
  }

  // One row per answer route; reply with automate is gap 1 at the rule stage
  // (the new text would go to its rule stage on the old one's answer).
  const ROUTES: Array<[string, string, Record<string, unknown>]> = [
    ["reply", "asks.reply", { text: "Dwight" }],
    ["reply and automate", "asks.reply", { text: "Dwight", automate: "" }],
    ["dismiss", "asks.dismiss", {}],
    ["postpone", "asks.postpone", { text: "Monday" }],
    ["rewrite", "asks.rewrite", { text: "Say who" }],
  ];

  it("an answer to the version before the agent's edit is 409 ask_changed on every answer route: nothing sent, the ask open with the new text, unmarked", async () => {
    for (const [label, opId, body] of ROUTES) {
      const t = versionRig(true);
      const shown = t.entry.updatedAt;
      // A later millisecond, so the edit's version differs on any clock.
      setSystemTime(new Date(Date.now() + 5));
      expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
        "json 200",
      );
      setSystemTime();
      const now = t.store.get(t.entry.id)!;
      // The enabling state: the ask changed, and its version with it.
      expect(now.prompt).toBe("Who gives the toast tonight?");
      expect(now.updatedAt).not.toBe(shown);
      const got = await t.answer(opId, { ...body, updatedAt: shown });
      const after = t.store.get(t.entry.id);
      expect({
        label,
        got,
        prompts: t.prompts,
        prompt: after?.prompt,
        marked: after?.simplifyRequestedAt !== undefined,
        automate: after?.automateRequest !== undefined,
      }).toEqual({
        label,
        got: "409 ask_changed",
        prompts: [],
        prompt: "Who gives the toast tonight?",
        marked: false,
        automate: false,
      });
    }
  });

  it("an answer to the version the ask has goes, and the agent reads that text; with no version it goes as before", async () => {
    for (const withVersion of [true, false]) {
      const t = versionRig();
      setSystemTime(new Date(Date.now() + 5));
      expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
        "json 200",
      );
      setSystemTime();
      const current = t.store.get(t.entry.id)!.updatedAt;
      const sent = t.answer("asks.reply", {
        text: "Dwight",
        ...(withVersion ? { updatedAt: current } : {}),
      });
      await Promise.resolve();
      expect({ withVersion, prompts: t.prompts }).toEqual({
        withVersion,
        prompts: ["Who gives the toast tonight?"],
      });
      t.held[0]({ ok: true });
      expect(await sent).toBe("noContent");
      expect(t.store.get(t.entry.id)).toBeNull();
    }
  });

  it("a version that is not a number is 400 invalid_updated_at, with nothing sent", async () => {
    const t = versionRig(true);
    for (const updatedAt of [String(t.entry.updatedAt), true, {}])
      expect(
        `${JSON.stringify(updatedAt)} ${await t.answer("asks.reply", { text: "Dwight", updatedAt })}`,
      ).toBe(`${JSON.stringify(updatedAt)} 400 invalid_updated_at`);
    expect(t.prompts).toEqual([]);
    expect(t.store.get(t.entry.id)?.prompt).toBe("Who gives the toast?");
  });

  it("the agent's edit and delete while a reply is on its way: 409 ask_busy, the ask as the member answered it; the reply then closes it", async () => {
    const t = versionRig();
    const reply = t.answer("asks.reply", {
      text: "Dwight",
      updatedAt: t.entry.updatedAt,
    });
    await Promise.resolve();
    expect(t.prompts).toEqual(["Who gives the toast?"]);
    expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
      "409 ask_busy",
    );
    expect(await t.agentDelete()).toBe("409 ask_busy");
    // Still open, as the member read it: the delete did not withdraw it.
    expect(t.store.get(t.entry.id)?.prompt).toBe("Who gives the toast?");
    t.held[0]({ ok: true });
    expect(await reply).toBe("noContent");
    expect(t.store.get(t.entry.id)).toBeNull();
  });

  it("an app's edit and delete of its ask while a reply is on its way: 409 ask_busy, the ask unchanged", async () => {
    const t = versionRig();
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Merge the queue?",
      app: { name: "one", createdAt: 1 },
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    const reply = t.answer("asks.reply", { text: "Yes" }, id);
    await Promise.resolve();
    expect(t.prompts).toEqual(["Merge the queue?"]);
    expect(
      await t.outcome(
        t.handlers["asks.appEdit"](
          call(appIdentity, { askId: id }, { text: "Merge it now?" }),
        ),
      ),
    ).toBe("409 ask_busy");
    expect(
      await t.outcome(
        t.handlers["asks.appDelete"](call(appIdentity, { askId: id }, {})),
      ),
    ).toBe("409 ask_busy");
    expect(t.store.get(id)?.prompt).toBe("Merge the queue?");
    t.held[0]({ ok: true });
    expect(await reply).toBe("noContent");
    expect(t.store.get(id)).toBeNull();
  });

  it("an edit that started before the reply and lands while it is on its way: 409 ask_busy, the ask as the member answered it", async () => {
    const t = versionRig();
    // The edit runs to its first await (the affordances), then the reply
    // starts its delivery before the edit writes.
    const edit = t.agentEdit({ text: "Who gives the toast tonight?" });
    const reply = t.answer("asks.reply", {
      text: "Dwight",
      updatedAt: t.entry.updatedAt,
    });
    await Promise.resolve();
    // The enabling state: the reply is on its way while the edit waits.
    expect(t.prompts).toEqual(["Who gives the toast?"]);
    expect(await edit).toBe("409 ask_busy");
    expect(t.store.get(t.entry.id)?.prompt).toBe("Who gives the toast?");
    t.held[0]({ ok: true });
    expect(await reply).toBe("noContent");
    expect(t.store.get(t.entry.id)).toBeNull();
  });

  it("the agent's edit while a rewrite request is on its way: 409 ask_busy; the mark then goes on the text the member asked about", async () => {
    const t = versionRig();
    const rewrite = t.answer("asks.rewrite", {
      text: "Say who",
      updatedAt: t.entry.updatedAt,
    });
    await Promise.resolve();
    expect(t.prompts).toEqual(["Who gives the toast?"]);
    expect(await t.agentEdit({ text: "Who gives the toast tonight?" })).toBe(
      "409 ask_busy",
    );
    t.held[0]({ ok: true });
    expect(await rewrite).toBe("noContent");
    const after = t.store.get(t.entry.id);
    expect([after?.prompt, typeof after?.simplifyRequestedAt]).toEqual([
      "Who gives the toast?",
      "number",
    ]);
  });
});

// Gap 5 of the asks model (formal/asks, task 3d7c839e). The store writes the
// answer's mark before the delivery, and the agent's acceptance settles it.
// A server stop between the acceptance and the close leaves the mark on
// disk: the ask is busy after the restart, and the boot settles the mark
// from the agent's chat and queue (store.settleAtBoot; the office's
// `reached` is in server/test-support/asks.test.ts). A stop here is a
// second store and handler set booted from what the first wrote while the
// delivery was held: the agent has the message, the close never ran.
describe("an answer and a server stop (task 3d7c839e)", () => {
  afterEach(() => {
    setSystemTime();
  });
  const agentIdentity: Identity = {
    scope: "agent",
    userId: "u1",
    agentId: "a1",
    role: "member",
    capabilities: agentCapabilities(false),
  };
  const DRAFT = { app: "whatsapp", routeId: "r1", text: "see you at 5" };

  function stopRig(over: Partial<AsksDeps> = {}) {
    setSystemTime(new Date(1_000_000));
    const disk = { entries: null as AskEntry[] | null, failing: false };
    const fileOf = (d: typeof disk): AskPersistence => ({
      load: () =>
        d.entries === null
          ? { kind: "missing" }
          : { kind: "data", value: structuredClone(d.entries) },
      save: (entries) => {
        if (d.failing) throw new Error("disk full");
        d.entries = structuredClone(entries);
      },
      quarantine: () => true,
    });
    // Each close as the history got it.
    const closures: string[] = [];
    const history = {
      record: (entry: AskEntry, closure: AskClosure) =>
        closures.push(
          `${entry.id} ${closure.outcome} ${closure.answer ?? "-"} ${closure.byUserId ?? "-"}`,
        ),
      recordEvent: () => {},
      reopen: () => {},
      has: () => false,
      getById: () => null,
    } as unknown as AskHistory;
    // Each delivery: its text, the answer id on its ref, and the mark the
    // file held when it went.
    const sent: Array<{
      askId: string;
      text: string;
      answerId: string | undefined;
      markOnDisk: string | undefined;
    }> = [];
    const held: Array<{
      resolve: (result: UserSendAcceptance) => void;
      reject: (err: Error) => void;
    }> = [];
    // Off: the agent takes each delivery at once, so a second answer that
    // today's code lets through ends on its assertion, not on a delivery
    // held forever.
    const hold = { on: true };
    const t = rig(
      {
        deliver: (_identity, entry, text, opts) => {
          sent.push({
            askId: entry.id,
            text,
            answerId: opts.answerId,
            markOnDisk: disk.entries?.find((e) => e.id === entry.id)?.answering
              ?.id,
          });
          if (!hold.on) return Promise.resolve({ ok: true });
          return new Promise((resolve, reject) =>
            held.push({ resolve, reject }),
          );
        },
        messaging: {
          answer: async (_entry, input) => ({
            kind: "deliver",
            text: `SENT ${input.text ?? ""}`,
            outcome: "replied",
          }),
        },
        ...over,
      },
      { persistence: fileOf(disk), history },
    );
    // The file as a stop now leaves it.
    const atStop = () => structuredClone(disk.entries);
    // A boot from `entries`: a new store and handler set on its own file.
    const bootFrom = (entries: AskEntry[] | null) => {
      const store = createAskStore({
        persistence: fileOf({ entries, failing: false }),
        history,
      });
      return { store, handlers: askHandlers({ ...t.deps, store }) };
    };
    const call = (
      handlers: Record<string, RouteHandler>,
      opId: string,
      body: Record<string, unknown> = {},
      opts: { identity?: Identity; params?: Record<string, string> } = {},
    ) =>
      t.outcome(
        handlers[opId]({
          identity: opts.identity ?? member,
          params: opts.params ?? { askId: t.entry.id },
          body,
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        }),
      );
    const agentDelete = (
      handlers: Record<string, RouteHandler>,
      askId = t.entry.id,
    ) =>
      call(
        handlers,
        "agents.deleteAsk",
        {},
        {
          identity: agentIdentity,
          params: { id: "a1", askId },
        },
      );
    return {
      ...t,
      disk,
      closures,
      sent,
      held,
      hold,
      atStop,
      bootFrom,
      call,
      agentDelete,
    };
  }
  async function until(pred: () => boolean, label: string) {
    const deadline = Date.now() + 2000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
      await new Promise((r) => setTimeout(r, 1));
    }
  }
  // A handler that throws reads as "threw".
  const settled = (p: Promise<string>) => p.catch(() => "threw");

  // The incident of the model (AsksStop stopAnswerTwice). MUTANTS: the
  // mark written after the delivery (dies on markOnDisk); answering() that
  // ignores the mark (dies on the busy refusals); settleAtBoot that drops a
  // reached mark (dies on the close).
  it("after a stop between the agent's acceptance and the close, the ask is busy until the boot closes it, and a second answer never goes", async () => {
    const t = stopRig();
    const first = settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    const answerId = t.sent[0].answerId;
    expect(typeof answerId).toBe("string");
    // The mark was on disk before the reply went, with the reply's id.
    expect(t.sent[0].markOnDisk).toBe(answerId);
    const after = t.bootFrom(t.atStop());
    t.hold.on = false;
    expect({
      reply: await t.call(after.handlers, "asks.reply", {
        text: "Jim",
        updatedAt: t.entry.updatedAt,
      }),
      dismiss: await t.call(after.handlers, "asks.dismiss", {}),
      postpone: await t.call(after.handlers, "asks.postpone", {}),
      agentDelete: await t.agentDelete(after.handlers),
    }).toEqual({
      reply: "409 ask_busy",
      dismiss: "409 ask_busy",
      postpone: "409 ask_busy",
      agentDelete: "409 ask_busy",
    });
    const boot = after.store.settleAtBoot(
      (entry) => entry.answering?.id === answerId,
    );
    expect(boot.map((e) => e.id)).toEqual([t.entry.id]);
    expect({
      open: after.store.get(t.entry.id),
      closures: t.closures,
      again: await t.call(after.handlers, "asks.reply", { text: "Jim" }),
      sent: t.sent.map((s) => s.text),
    }).toEqual({
      open: null,
      closures: [`${t.entry.id} replied Dwight u1`],
      again: "404 not_found",
      sent: ["Dwight"],
    });
    t.held[0].resolve({ ok: true });
    await first;
  });

  // A stop before the agent took it: the boot drops the mark, and the
  // member answers again with the version their card shows. MUTANTS:
  // settleAtBoot that settles an unreached mark (dies on the open ask); a
  // mark that changes updatedAt (dies on ask_changed).
  it("after a stop before the agent took the answer, the boot drops the mark and the member's next answer goes", async () => {
    const t = stopRig();
    void settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    const after = t.bootFrom(t.atStop());
    after.store.settleAtBoot(() => false);
    expect({
      mark: after.store.get(t.entry.id)?.answering,
      closures: t.closures,
    }).toEqual({ mark: undefined, closures: [] });
    const again = settled(
      t.call(after.handlers, "asks.reply", {
        text: "Jim",
        updatedAt: t.entry.updatedAt,
      }),
    );
    await until(() => t.sent.length === 2, "the second reply went");
    expect(t.sent.map((s) => s.text)).toEqual(["Dwight", "Jim"]);
    t.held[1].resolve({ ok: true });
    expect(await again).toBe("noContent");
    t.held[0].resolve({ ok: true });
  });

  // Each answer route marks the ask with the step its close runs today, and
  // the boot runs that step: the ask after a stop and boot is the ask after
  // a live acceptance. MUTANT: a route's mark with the wrong step (dies on
  // its row's boot state).
  type Row = {
    label: string;
    op: string;
    body: Record<string, unknown>;
    // The ask the row answers, made ready on the rig's store.
    prep?: (t: ReturnType<typeof stopRig>) => string;
    // The ask after the answer: "closed <outcome> <answer> <by>" or
    // "open" with its automate request and rewrite mark.
    want: string;
  };
  const ROWS: Row[] = [
    {
      label: "reply",
      op: "asks.reply",
      body: { text: "Dwight" },
      want: "closed replied Dwight u1",
    },
    {
      label: "reply and automate",
      op: "asks.reply",
      body: { text: "Dwight", automate: "Pick yourself" },
      want: "open automate=Pick yourself answer=replied:Dwight",
    },
    {
      label: "dismiss",
      op: "asks.dismiss",
      body: { text: "Not needed" },
      want: "closed dismissed Not needed u1",
    },
    {
      label: "postpone",
      op: "asks.postpone",
      body: { text: "Monday" },
      want: "closed postponed Monday u1",
    },
    {
      label: "postpone and automate",
      op: "asks.postpone",
      body: { text: "Monday", automate: "" },
      want: "open automate= answer=postponed:Monday",
    },
    {
      label: "dismiss at the rule stage",
      op: "asks.dismiss",
      body: {},
      prep: (t) => {
        t.store.markAutomate(t.entry.id, "u1", "Pick yourself", {
          outcome: "replied",
          text: "Dwight",
        });
        return t.entry.id;
      },
      // The close of an ask at its rule stage records the answer that
      // reached the rule stage (askClosureFor).
      want: "closed replied Dwight u1",
    },
    {
      label: "rewrite",
      op: "asks.rewrite",
      body: { text: "Say who" },
      want: "open rewrite",
    },
    {
      label: "rewrite and automate",
      op: "asks.rewrite",
      body: { text: "Say who", automate: "Pick yourself" },
      want: "open automate=Pick yourself rewrite",
    },
    { label: "simplify", op: "asks.simplify", body: {}, want: "open rewrite" },
    {
      label: "rewrite withdrawn",
      op: "asks.simplifyUndo",
      body: {},
      prep: (t) => {
        t.store.requestSimplify(t.entry.id, "u1");
        return t.entry.id;
      },
      want: "open",
    },
    {
      label: "messaging draft",
      op: "asks.reply",
      body: { text: "Dwight" },
      prep: (t) => {
        const made = t.store.create({
          agentId: "a1",
          memberUserId: "u1",
          prompt: "Send this reply?",
          messaging: DRAFT,
        });
        if (!made.ok) throw new Error(made.code);
        return made.entry.id;
      },
      want: "closed replied Dwight u1",
    },
  ];
  const stateOf = (
    store: ReturnType<typeof createAskStore>,
    closures: string[],
    id: string,
  ) => {
    const e = store.get(id);
    if (!e)
      return (closures.find((c) => c.startsWith(`${id} `)) ?? "gone").replace(
        `${id} `,
        "closed ",
      );
    const a = e.automateRequest;
    return [
      "open",
      ...(a
        ? [
            `automate=${a.words}`,
            ...(a.answer
              ? [`answer=${a.answer.outcome}:${a.answer.text ?? "-"}`]
              : []),
          ]
        : []),
      ...(e.simplifyRequestedAt !== undefined ? ["rewrite"] : []),
      ...(e.answering ? ["MARKED"] : []),
    ].join(" ");
  };
  async function answerRow(row: Row, mode: "live" | "boot") {
    const t = stopRig();
    const id = row.prep ? row.prep(t) : t.entry.id;
    const pending = settled(
      t.call(t.handlers, row.op, row.body, { params: { askId: id } }),
    );
    await until(() => t.sent.length === 1, `${row.label} went`);
    // The enabling state: the mark on disk carries the delivery's id.
    const marked =
      t.sent[0].answerId !== undefined &&
      t.sent[0].markOnDisk === t.sent[0].answerId;
    if (mode === "live") {
      t.held[0].resolve({ ok: true });
      const result = await pending;
      return { marked, result, state: stateOf(t.store, t.closures, id) };
    }
    const after = t.bootFrom(t.atStop());
    after.store.settleAtBoot(
      (entry) => entry.answering?.id === t.sent[0].answerId,
    );
    const state = stateOf(after.store, t.closures, id);
    t.held[0].resolve({ ok: true });
    await pending;
    return { marked, result: "noContent", state };
  }
  it("each answer route marks the ask with the step its close runs, and a boot runs it as the live close does", async () => {
    for (const row of ROWS) {
      for (const mode of ["live", "boot"] as const)
        expect({
          label: row.label,
          mode,
          ...(await answerRow(row, mode)),
        }).toEqual({
          label: row.label,
          mode,
          marked: true,
          result: "noContent",
          state: row.want,
        });
    }
  });

  // MUTANT: a refusal that leaves the mark (dies on busy, and on the next
  // reply).
  it("a refused delivery leaves no mark: the member answers again with the version their card shows", async () => {
    const t = stopRig();
    const first = settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    t.held[0].resolve({
      ok: false,
      status: 409,
      code: "agent_busy",
      message: "busy",
    } as UserSendAcceptance);
    expect(await first).toBe("409 agent_busy");
    expect({
      mark: t.store.get(t.entry.id)?.answering,
      onDisk: t.disk.entries?.find((e) => e.id === t.entry.id)?.answering,
      busy: t.store.answering(t.entry.id),
    }).toEqual({ mark: undefined, onDisk: undefined, busy: false });
    const again = settled(
      t.call(t.handlers, "asks.reply", {
        text: "Jim",
        updatedAt: t.entry.updatedAt,
      }),
    );
    await until(() => t.sent.length === 2, "the second reply went");
    t.held[1].resolve({ ok: true });
    expect(await again).toBe("noContent");
  });

  // The writeFail limit of the model: the agent has the answer, the close
  // cannot be written. MUTANT: the in-flight guard alone (dies on the
  // second reply, which today goes).
  it("when the close cannot be written, the ask stays busy, never answered twice, and the next boot closes it", async () => {
    const t = stopRig();
    const first = settled(t.call(t.handlers, "asks.reply", { text: "Dwight" }));
    await until(() => t.sent.length === 1, "the reply went");
    const answerId = t.sent[0].answerId;
    t.disk.failing = true;
    t.hold.on = false;
    t.held[0].resolve({ ok: true });
    // The agent has it: the member's reply is done, the close is logged.
    expect(await first).toBe("noContent");
    // The disk works again; the close was not written.
    t.disk.failing = false;
    expect({
      reply: await t.call(t.handlers, "asks.reply", { text: "Jim" }),
      agentDelete: await t.agentDelete(t.handlers),
      sent: t.sent.map((s) => s.text),
    }).toEqual({
      reply: "409 ask_busy",
      agentDelete: "409 ask_busy",
      sent: ["Dwight"],
    });
    const after = t.bootFrom(t.disk.entries);
    after.store.settleAtBoot((entry) => entry.answering?.id === answerId);
    expect({
      open: after.store.get(t.entry.id),
      closures: t.closures,
    }).toEqual({ open: null, closures: [`${t.entry.id} replied Dwight u1`] });
  });

  // MUTANT: the delivery sent although the mark could not be written (dies
  // on sent).
  it("when the mark cannot be written, nothing is sent and the member can answer again", async () => {
    const t = stopRig();
    t.disk.failing = true;
    t.hold.on = false;
    const first = await settled(
      t.call(t.handlers, "asks.reply", { text: "Dwight" }),
    );
    // A 500, or a throw the route turns into one.
    expect(first === "threw" || first.startsWith("500 ") ? "500" : first).toBe(
      "500",
    );
    expect({
      sent: t.sent.length,
      busy: t.store.answering(t.entry.id),
    }).toEqual({ sent: 0, busy: false });
    t.disk.failing = false;
    expect(await t.call(t.handlers, "asks.reply", { text: "Jim" })).toBe(
      "noContent",
    );
    expect(t.sent.map((s) => s.text)).toEqual(["Jim"]);
  });

  // A delivery that throws: the handler reads the agent's chat and queue
  // now (askAnswerReached) and settles or drops the mark, so the ask is
  // not busy until the next restart. MUTANT: a throw that leaves the mark
  // (dies on busy in both rows).
  it("a delivery that throws settles the mark from the agent's chat and queue now", async () => {
    for (const reached of [true, false]) {
      const asked: string[] = [];
      const t = stopRig({
        askAnswerReached: (agentId, askId, answerId) => {
          asked.push(`${agentId} ${askId} ${answerId}`);
          return reached;
        },
      });
      const first = settled(
        t.call(t.handlers, "asks.reply", { text: "Dwight" }),
      );
      await until(() => t.sent.length === 1, "the reply went");
      t.held[0].reject(new Error("socket closed"));
      await first;
      expect({
        reached,
        asked,
        open: t.store.get(t.entry.id)?.id ?? null,
        mark: t.store.get(t.entry.id)?.answering,
        busy: t.store.answering(t.entry.id),
        closures: t.closures,
      }).toEqual({
        reached,
        asked: [`a1 ${t.entry.id} ${t.sent[0].answerId}`],
        open: reached ? null : t.entry.id,
        mark: undefined,
        busy: false,
        closures: reached ? [`${t.entry.id} replied Dwight u1`] : [],
      });
    }
  });

  // The answer a run gives when every command of the ask succeeded (task
  // c3b91695) is an answer too. MUTANT: finishRun without the mark (dies
  // on markOnDisk, and on the busy refusal after the stop).
  it("a run's answer is marked too: after a stop the ask is busy", async () => {
    const runs: Array<(r: AskRunResult) => void> = [];
    const t = stopRig({
      commandRuns: {
        refusal: () => null,
        start: async () => ({
          done: new Promise<AskRunResult>((resolve) => runs.push(resolve)),
        }),
        notify: () => {},
        now: () => 1000,
      },
    });
    const made = t.store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Run the checks?",
      affordances: { commands: ["bun test"] },
    });
    if (!made.ok) throw new Error(made.code);
    const id = made.entry.id;
    expect(
      await t.call(
        t.handlers,
        "asks.runCommand",
        { command: "bun test" },
        {
          params: { askId: id },
        },
      ),
    ).toBe("json 202");
    await until(() => runs.length === 1, "the run started");
    runs[0]({
      exitCode: 0,
      signal: null,
      timedOut: false,
      durationMs: 5,
      output: "ok\n",
    });
    await until(() => t.sent.length === 1, "the run's answer went");
    expect(t.sent[0].markOnDisk).toBe(t.sent[0].answerId);
    expect(t.sent[0].answerId).toBeDefined();
    const after = t.bootFrom(t.atStop());
    t.hold.on = false;
    expect(
      await t.call(
        after.handlers,
        "asks.reply",
        { text: "Jim" },
        {
          params: { askId: id },
        },
      ),
    ).toBe("409 ask_busy");
    t.held[0].resolve({ ok: true });
  });
});
