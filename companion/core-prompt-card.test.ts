// The first-use prompt of an app, also answered from a card in the member's
// Isomux Inbox (task 1557fc23): the companion makes a random id per prompt,
// tells the office (promptOpened), takes the card's answer once while that
// prompt is open and its card has not expired, and says how it settled
// (promptClosed). The office is untrusted here: an id it sends that this
// process did not make, or sends again, changes nothing.
import { test, expect, afterAll, afterEach, jest } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCore, type CoreDeps, type PromptAnswer } from "./core";
import { GrantStore, appKey } from "./grants";
import type {
  ComputerCall,
  ComputerPromptClosed,
  ComputerPromptOpened,
  ComputerResult,
} from "../shared/computer-protocol";
import { fakeDriver, type FakeWindow } from "./test-fixtures/driver";
import { calculator, cmd } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-prompt-card-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => void jest.useRealTimers());

const CALC = 101;
const CMD = 104;
const ID = /^[A-Za-z0-9_-]{22}$/;

// One prompt at the computer, as the test drives it.
interface LocalPrompt {
  agent: string;
  app: string;
  signal: AbortSignal | undefined;
  answer(a: PromptAnswer): void;
}

let seq = 0;
function setup(
  options: {
    promptWaitMs?: number;
    promptRemoteMs?: number;
    storePath?: string;
    throwingHooks?: boolean;
  } = {},
) {
  const windows = new Map<number, FakeWindow & { identity: typeof calculator }>(
    [
      [
        CALC,
        {
          pid: 7140,
          title: "Calculator",
          rows: ['[0] Button "Two" [actions=[invoke]]'],
          identity: calculator,
        },
      ],
      [CMD, { pid: 900, title: "Command Prompt", rows: [], identity: cmd }],
    ],
  );
  const store = new GrantStore(
    options.storePath ?? join(dir, `grants-${++seq}.json`),
  );
  const local: LocalPrompt[] = [];
  const opened: ComputerPromptOpened[] = [];
  const closed: ComputerPromptClosed[] = [];
  const deps: CoreDeps = {
    driver: fakeDriver(windows),
    resolveWindow: (id) => {
      const w = windows.get(id);
      return Promise.resolve(w ? { pid: w.pid, identity: w.identity } : null);
    },
    prompt: (agent, app, signal) =>
      new Promise<PromptAnswer>((resolve) =>
        local.push({ agent: agent.id, app: app.name, signal, answer: resolve }),
      ),
    promptOpened: (frame) => {
      if (options.throwingHooks) throw new Error("socket gone");
      opened.push(structuredClone(frame));
    },
    promptClosed: (frame) => {
      if (options.throwingHooks) throw new Error("socket gone");
      closed.push(structuredClone(frame));
    },
    grants: store,
    ownProcess: () => false,
    log: () => {},
    promptWaitMs: options.promptWaitMs ?? 5000,
    promptRemoteMs: options.promptRemoteMs ?? 60_000,
    scrollSettle: { firstMs: 0, nextMs: 0 },
  };
  const core = createCore(deps);
  let id = 0;
  const call = (
    window: number,
    agent = { id: "agent-1", name: "Helper" },
  ): Promise<ComputerResult> =>
    core.handleCall({
      kind: "call",
      id: String(++id),
      agent,
      action: "state",
      args: { window },
    } satisfies ComputerCall);
  return { core, call, store, local, opened, closed };
}

const until = async <T>(get: () => T | undefined, what: string) => {
  for (let i = 0; i < 400; i++) {
    const v = get();
    if (v !== undefined) return v;
    await Bun.sleep(5);
  }
  throw new Error("timed out waiting for " + what);
};
const settled = async () => {
  for (let i = 0; i < 5; i++) await Bun.sleep(0);
};
// On fake timers until() and settled() never end: this waits on no timer.
const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
const failedCode = (r: ComputerResult) => {
  expect(r.ok).toBe(false);
  return (r as Extract<ComputerResult, { ok: false }>).code;
};
const grantsOf = (store: GrantStore) => ({
  session: [...store.grants().session],
  always: [...store.grants().always],
});

test("first use opens a card with a fresh id; its answer applies once, closes the prompt at the computer, and the later local answer is ignored", async () => {
  const t = setup();
  const pending = t.call(CALC);
  const card = await until(() => t.opened[0], "promptOpened");
  expect(card.kind).toBe("prompt");
  expect(card.id).toMatch(ID);
  expect(card.agent).toEqual({ id: "agent-1", name: "Helper" });
  expect(card.app.name).toContain(calculator.name);
  expect(card.app.whole).toBe(false);
  expect(t.local).toHaveLength(1);
  expect(t.local[0].signal?.aborted).toBe(false);
  expect(t.core.openPrompts()).toEqual([card]);

  t.core.answerPrompt(card.id, "session");
  expect((await pending).ok).toBe(true);
  expect(grantsOf(t.store)).toEqual({
    session: [appKey(calculator)],
    always: [],
  });
  // The window at the computer closes.
  expect(t.local[0].signal?.aborted).toBe(true);
  expect(t.closed).toEqual([
    {
      kind: "promptClosed",
      id: card.id,
      answer: "session",
      by: "office",
      waited: [],
    },
  ]);
  expect(t.core.openPrompts()).toEqual([]);

  // The prompt window's own answer after the abort, and the card's answer
  // sent again, change nothing.
  t.local[0].answer("always");
  t.core.answerPrompt(card.id, "always");
  await settled();
  expect(grantsOf(t.store)).toEqual({
    session: [appKey(calculator)],
    always: [],
  });
  expect(t.closed).toHaveLength(1);
  expect(t.opened).toHaveLength(1);
});

test("the answer at the computer wins: the card closes, and a card answer after it is ignored", async () => {
  const t = setup();
  const pending = t.call(CALC);
  const card = await until(() => t.opened[0], "promptOpened");
  t.local[0].answer("deny");
  expect(failedCode(await pending)).toBe("app_denied");
  expect(t.closed).toEqual([
    {
      kind: "promptClosed",
      id: card.id,
      answer: "deny",
      by: "computer",
      waited: [],
    },
  ]);
  expect(t.core.openPrompts()).toEqual([]);
  t.core.answerPrompt(card.id, "always");
  await settled();
  expect(grantsOf(t.store)).toEqual({ session: [], always: [] });
  expect(t.closed).toHaveLength(1);
  // A denied app asks again: a new prompt with a new card id.
  const again = t.call(CALC);
  const second = await until(() => t.opened[1], "second promptOpened");
  expect(second.id).not.toBe(card.id);
  t.core.answerPrompt(second.id, "deny");
  expect(failedCode(await again)).toBe("app_denied");
});

test("an app that reaches the whole computer says so on its card", async () => {
  const t = setup();
  void t.call(CMD);
  const card = await until(() => t.opened[0], "promptOpened");
  expect(card.app.whole).toBe(true);
  t.core.answerPrompt(card.id, "deny");
});

test("an id this process did not open, or an answer that is not one of the three, changes nothing", async () => {
  // The same grant file in two processes: the first process's prompt for
  // Calculator, then the companion restarts and prompts again for it.
  const storePath = join(dir, `grants-shared-${++seq}.json`);
  const before = setup({ storePath, promptWaitMs: 20 });
  void before.call(CALC);
  const old = await until(() => before.opened[0], "first process card");
  before.store.close();

  const t = setup({ storePath });
  const pending = t.call(CALC);
  const card = await until(() => t.opened[0], "promptOpened");
  expect(card.id).not.toBe(old.id);

  t.core.answerPrompt(old.id, "always");
  t.core.answerPrompt("A".repeat(22), "always");
  t.core.answerPrompt("", "always");
  for (const bad of ["Always", "allow", "", "session "])
    t.core.answerPrompt(card.id, bad as PromptAnswer);
  await settled();
  expect(grantsOf(t.store)).toEqual({ session: [], always: [] });
  expect(t.closed).toEqual([]);
  expect(t.local[0].signal?.aborted).toBe(false);
  expect(t.core.openPrompts()).toEqual([card]);

  // The real id still works.
  t.core.answerPrompt(card.id, "always");
  expect((await pending).ok).toBe(true);
  expect(grantsOf(t.store).always).toEqual([appKey(calculator)]);
});

test("calls that stopped waiting share the one card, and its close names each of their agents once", async () => {
  const t = setup({ promptWaitMs: 30 });
  const a1 = { id: "agent-1", name: "Helper" };
  const a2 = { id: "agent-2", name: "Builder" };
  expect(failedCode(await t.call(CALC, a1))).toBe("app_unanswered");
  expect(failedCode(await t.call(CALC, a2))).toBe("app_unanswered");
  expect(failedCode(await t.call(CALC, a1))).toBe("app_unanswered");
  expect(t.local).toHaveLength(1);
  expect(t.opened).toHaveLength(1);
  const card = t.opened[0];
  t.core.answerPrompt(card.id, "always");
  const close = await until(() => t.closed[0], "promptClosed");
  expect(close).toMatchObject({
    kind: "promptClosed",
    id: card.id,
    answer: "always",
    by: "office",
  });
  const waited = (close as { waited: string[] }).waited;
  expect([...waited].sort()).toEqual(["agent-1", "agent-2"]);
  expect((await t.call(CALC, a2)).ok).toBe(true);
});

test("a card expires after its time: the prompt at the computer stays, the old id is dead, and a later call opens a new card", async () => {
  // The clock moves only where the test moves it, so a slow box cannot expire
  // the card early or end the retry's wait before its answer.
  jest.useFakeTimers();
  const t = setup({ promptWaitMs: 20, promptRemoteMs: 300 });
  const pending = t.call(CALC);
  await flush();
  const first = t.opened[0];
  jest.advanceTimersByTime(20);
  expect(failedCode(await pending)).toBe("app_unanswered");
  jest.advanceTimersByTime(279);
  expect(t.core.openPrompts()).toEqual([first]);
  expect(t.closed).toEqual([]);

  jest.advanceTimersByTime(1);
  expect(t.closed).toEqual([
    { kind: "promptClosed", id: first.id, expired: true },
  ]);
  expect(t.local).toHaveLength(1);
  expect(t.local[0].signal?.aborted).toBe(false);
  expect(t.core.openPrompts()).toEqual([]);
  t.core.answerPrompt(first.id, "session");
  await flush();
  expect(grantsOf(t.store)).toEqual({ session: [], always: [] });

  // A retry joins the prompt still open at the computer, with a new card.
  const retry = t.call(CALC);
  await flush();
  expect(t.opened).toHaveLength(2);
  const second = t.opened[1];
  expect(second.id).toMatch(ID);
  expect(second.id).not.toBe(first.id);
  expect(t.local).toHaveLength(1);
  expect(t.core.openPrompts()).toEqual([second]);
  t.core.answerPrompt(first.id, "always");
  await flush();
  expect(grantsOf(t.store)).toEqual({ session: [], always: [] });
  t.core.answerPrompt(second.id, "session");
  expect((await retry).ok).toBe(true);
  expect(t.local[0].signal?.aborted).toBe(true);
  expect(t.closed.at(-1)).toMatchObject({
    id: second.id,
    answer: "session",
    by: "office",
  });
  expect(t.closed).toHaveLength(2);
});

test("an office hook that throws never fails the call", async () => {
  const t = setup({ throwingHooks: true });
  const pending = t.call(CALC);
  await until(() => t.local[0], "local prompt");
  t.local[0].answer("session");
  expect((await pending).ok).toBe(true);
});
