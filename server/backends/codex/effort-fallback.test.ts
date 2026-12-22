// A Codex agent whose stored effort its model no longer lists (issue #94,
// task dd5703a7): the session asks model/list on its own app-server and runs
// at the model's default effort, with one chat notice. A model that lists no
// level gets no effort. When model/list fails or does not show the model, the
// session sends the stored effort as before.
//
// The session start does not wait for model/list (task 186f5829): thread/start
// carries no effort, and every turn/start carries it, so the first turn is
// where the effort reaches the thread. A collaboration mode that the start set
// before the list answered is set again with the effort from the list before
// the first turn: the mode's settings outrank the turn's effort.
//
// Drives the real CodexSession through a small fake transport, as
// test-support/codex-session-fixture.ts does.
import { afterAll, afterEach, describe, expect, it, jest } from "bun:test";
import { CodexSession, type CodexSessionInitOpts } from "./session.ts";
import type { CodexTransport } from "./transport.ts";
import type { NotificationHandler, ServerRequestHandler } from "./client.ts";
import type { InitializeResponse } from "./_generated/InitializeResponse.ts";
import type { NormalizedEvent } from "../types.ts";
import type { CodexSafetyHookIdentity } from "./safety-hook-install.ts";

const THREAD_ID = "thread-effort-1";

type ModelList =
  { data: unknown[]; nextCursor: string | null } | Error | "hang";

class Transport implements CodexTransport {
  readonly requests: { method: string; params?: unknown }[] = [];
  modelList: ModelList = { data: [], nextCursor: null };
  // thread/resume answers with this stored collaboration mode.
  resumeMode: unknown = null;
  // When set, model/list answers only once a request of this method was
  // sent (or release() is called): the list answers after that step.
  holdListUntil: string | null = null;
  // thread/settings/update calls from this one on (1-based) are refused.
  refuseSettingsFrom = Infinity;
  // When true, thread/settings/update answers only after model/list has
  // answered: the list answers while the mode is being set.
  settingsAnswerAfterList = false;
  private releaseList: (() => void) | null = null;
  private listAnswered: Promise<void> | null = null;

  release(): void {
    this.releaseList?.();
  }

  start(): Promise<CodexSafetyHookIdentity | null> {
    return Promise.resolve(null);
  }
  initialize(): Promise<InitializeResponse> {
    return Promise.resolve({
      userAgent: "fake-codex",
      codexHome: "/tmp/fake-codex-home",
      platformFamily: "unix",
      platformOs: "linux",
    });
  }
  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    this.requests.push({ method, params });
    if (method === this.holdListUntil) this.release();
    if (method === "model/list") {
      const answer = this.modelList;
      if (answer === "hang") return new Promise<T>(() => {});
      const settle = (): Promise<T> =>
        answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer as T);
      if (!this.holdListUntil) return settle();
      const answer$ = new Promise<void>((resolve) => {
        this.releaseList = resolve;
      }).then(settle);
      this.listAnswered = answer$.then(
        () => {},
        () => {},
      );
      return answer$;
    }
    if (method === "thread/settings/update") {
      const n = this.params(method).length;
      if (n >= this.refuseSettingsFrom)
        return Promise.reject(new Error("settings refused by the fake"));
      const listAnswered = this.listAnswered;
      if (this.settingsAnswerAfterList && listAnswered)
        // A timer after the answer: the session has read the list by then.
        return listAnswered
          .then(() => new Promise((resolve) => setTimeout(resolve, 10)))
          .then(() => ({}) as T);
    }
    if (method === "thread/start")
      return Promise.resolve({ thread: { id: THREAD_ID } } as T);
    if (method === "thread/resume")
      return Promise.resolve({
        thread: { id: THREAD_ID, path: null },
        collaborationMode: this.resumeMode,
      } as T);
    if (method === "config/read")
      return Promise.resolve({
        config: { mcp_servers: {} },
        origins: {},
        layers: null,
      } as T);
    if (method === "skills/list") {
      const cwds = (params as { cwds?: string[] } | undefined)?.cwds ?? [];
      return Promise.resolve({
        data: cwds.map((cwd) => ({ cwd, skills: [], errors: [] })),
      } as T);
    }
    return Promise.resolve({} as T);
  }
  respondWithError(): void {}
  onNotification(_handler: NotificationHandler): () => void {
    return () => {};
  }
  onServerRequest(_handler: ServerRequestHandler): () => void {
    return () => {};
  }
  onStderr(): () => void {
    return () => {};
  }
  onExit(): () => void {
    return () => {};
  }
  close(): Promise<void> {
    return Promise.resolve();
  }

  params(method: string): Record<string, unknown>[] {
    return this.requests
      .filter((r) => r.method === method)
      .map((r) => (r.params ?? {}) as Record<string, unknown>);
  }
}

// One model/list page in the app-server's wire shape.
const page = (
  ...models: {
    model: string;
    efforts: string[];
    defaultEffort?: string;
  }[]
): ModelList => ({
  data: models.map((m) => ({
    id: m.model,
    model: m.model,
    displayName: m.model,
    description: "",
    hidden: false,
    isDefault: false,
    supportedReasoningEfforts: m.efforts.map((reasoningEffort) => ({
      reasoningEffort,
      description: "",
    })),
    ...(m.defaultEffort ? { defaultReasoningEffort: m.defaultEffort } : {}),
  })),
  nextCursor: null,
});

const MODEL = "gpt-test";
const LISTS_MEDIUM_DEFAULT = page(
  { model: "other", efforts: ["max"] },
  { model: MODEL, efforts: ["low", "medium", "high"], defaultEffort: "medium" },
);

const sessions: CodexSession[] = [];
afterAll(() => {
  for (const s of sessions) s.close();
});
afterEach(() => {
  jest.useRealTimers();
});

function start(
  transport: Transport,
  overrides: Partial<CodexSessionInitOpts> = {},
) {
  const session = new CodexSession({
    agentId: "effort-agent",
    cwd: "/tmp",
    systemPrompt: "",
    modelFamily: MODEL,
    effort: "max",
    permissionMode: "on-request",
    ...overrides,
    client: transport,
  });
  sessions.push(session);
  return { session, it: session.stream() };
}

// The events the session has queued, read until it is quiet for 100 ms.
async function drain(it: AsyncIterator<NormalizedEvent>) {
  const events: NormalizedEvent[] = [];
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 100);
    });
    const next = await Promise.race([it.next(), quiet]);
    clearTimeout(timer);
    if (next === null || next.done) return events;
    events.push(next.value);
  }
}

const notices = (events: NormalizedEvent[]) =>
  events.flatMap((e) =>
    e.kind === "system_text"
      ? [typeof e.text === "string" ? e.text : JSON.stringify(e.text)]
      : [],
  );

const effortNotices = (shown: string[]) =>
  shown.filter((text) => text.includes(MODEL) && text.includes("max"));

type ModeSettings = { mode: string; settings: { reasoning_effort: unknown } };

// The effort each send site carried: thread/start, the collaboration mode's
// settings, and every turn/start.
function sentEfforts(t: Transport) {
  return {
    threadStart: t.params("thread/start").map((p) => p.reasoningEffort),
    settings: t
      .params("thread/settings/update")
      .map(
        (p) => (p.collaborationMode as ModeSettings).settings.reasoning_effort,
      ),
    modes: t
      .params("thread/settings/update")
      .map((p) => (p.collaborationMode as ModeSettings).mode),
    turns: t.params("turn/start").map((p) => p.effort),
  };
}

// The collaboration mode in force when the first turn started: the last
// thread/settings/update sent before it.
function modeAtFirstTurn(t: Transport): ModeSettings | undefined {
  const firstTurn = t.requests.findIndex((r) => r.method === "turn/start");
  expect(firstTurn).toBeGreaterThanOrEqual(0);
  const before = t.requests
    .slice(0, firstTurn)
    .filter((r) => r.method === "thread/settings/update");
  return (
    before.at(-1)?.params as { collaborationMode: ModeSettings } | undefined
  )?.collaborationMode;
}

// thread/start carries no effort at all: the turns carry it.
function threadStartHasNoEffort(t: Transport) {
  expect(t.params("thread/start")).toHaveLength(1);
  expect("reasoningEffort" in t.params("thread/start")[0]).toBe(false);
}

// Polls (real timers) until the transport saw `count` requests of `method`.
async function waitForRequests(t: Transport, method: string, count: number) {
  for (let i = 0; i < 100 && t.params(method).length < count; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(t.params(method)).toHaveLength(count);
}

describe("Codex session: a new thread gets the effort on its turns", () => {
  it("a listed effort goes out on every turn, none at thread/start", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    const { session, it } = start(t, { effort: "low" });
    await session.send("one");
    await session.send("two");
    const shown = notices(await drain(it));
    threadStartHasNoEffort(t);
    expect(sentEfforts(t).turns).toEqual(["low", "low"]);
    expect(shown.filter((text) => text.includes(MODEL))).toHaveLength(0);
  });
});

describe("Codex session: a stored effort the model does not list", () => {
  it("a new thread runs at the model's default, with one notice", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    const { session, it } = start(t, { planMode: true });
    await session.send("one");
    await session.send("two");
    const shown = notices(await drain(it));
    // The model/list asked included hidden models: an agent can hold one.
    expect(t.params("model/list")[0]?.includeHidden).toBe(true);
    threadStartHasNoEffort(t);
    expect(modeAtFirstTurn(t)?.mode).toBe("plan");
    expect(modeAtFirstTurn(t)?.settings.reasoning_effort).toBe("medium");
    expect(sentEfforts(t).turns).toEqual(["medium", "medium"]);
    expect(effortNotices(shown)).toHaveLength(1);
  });

  it("a resumed thread in plan mode gets the default in its settings and on every turn", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    t.resumeMode = { mode: "plan", settings: {} };
    const { session, it } = start(t, { resumeThreadId: THREAD_ID });
    await session.send("one");
    await session.send("two");
    const shown = notices(await drain(it));
    expect(t.params("thread/resume")).toHaveLength(1);
    expect(modeAtFirstTurn(t)?.mode).toBe("plan");
    expect(modeAtFirstTurn(t)?.settings.reasoning_effort).toBe("medium");
    expect(sentEfforts(t).turns).toEqual(["medium", "medium"]);
    expect(effortNotices(shown)).toHaveLength(1);
  });

  it("a model with no own default runs at its first level", async () => {
    const t = new Transport();
    t.modelList = page({ model: MODEL, efforts: ["low", "high"] });
    const { session, it } = start(t);
    await session.send("one");
    await drain(it);
    threadStartHasNoEffort(t);
    expect(sentEfforts(t).turns).toEqual(["low"]);
  });
});

describe("Codex session: a resumed thread gets the stored effort", () => {
  // An effort edit replaces the session with a resume, and thread/resume
  // takes no effort: the turn is where the edit reaches the thread.
  it("a listed effort goes out on every turn, with no notice", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    const { session, it } = start(t, {
      resumeThreadId: THREAD_ID,
      effort: "low",
    });
    await session.send("one");
    await session.send("two");
    const shown = notices(await drain(it));
    expect(sentEfforts(t).turns).toEqual(["low", "low"]);
    expect(shown.filter((text) => text.includes(MODEL))).toHaveLength(0);
  });
});

describe("Codex session: a model that lists no level gets no effort", () => {
  it("none at thread/start, null in plan mode, none on any turn", async () => {
    const fresh = new Transport();
    fresh.modelList = page({ model: MODEL, efforts: [] });
    const a = start(fresh, { planMode: true });
    await a.session.send("one");
    const shownFresh = notices(await drain(a.it));
    threadStartHasNoEffort(fresh);
    expect(modeAtFirstTurn(fresh)?.settings.reasoning_effort).toBeNull();
    expect(fresh.params("turn/start")).toHaveLength(1);
    expect("effort" in fresh.params("turn/start")[0]).toBe(false);
    expect(shownFresh.filter((text) => text.includes(MODEL))).toHaveLength(0);

    const resumed = new Transport();
    resumed.modelList = page({ model: MODEL, efforts: [] });
    const b = start(resumed, { resumeThreadId: THREAD_ID });
    await b.session.send("one");
    await drain(b.it);
    expect(resumed.params("turn/start")).toHaveLength(1);
    expect("effort" in resumed.params("turn/start")[0]).toBe(false);
  });
});

describe("Codex session: model/list says nothing about the model", () => {
  const cases: [string, () => ModelList][] = [
    ["model/list fails", () => new Error("model/list failed")],
    ["model/list answers no data", () => ({}) as ModelList],
    [
      "the list does not show the model",
      () => page({ model: "other", efforts: ["low"] }),
    ],
  ];
  for (const [name, answer] of cases) {
    it(`${name}: the stored effort goes out, with no notice`, async () => {
      const t = new Transport();
      t.modelList = answer();
      const { session, it } = start(t, { planMode: true });
      await session.send("one");
      const shown = notices(await drain(it));
      // The session asked: the stored effort is the answer to a list that
      // says nothing, not to a list never read.
      expect(t.params("model/list")).toHaveLength(1);
      threadStartHasNoEffort(t);
      expect(modeAtFirstTurn(t)?.settings.reasoning_effort).toBe("max");
      expect(sentEfforts(t).turns).toEqual(["max"]);
      expect(shown.filter((text) => text.includes(MODEL))).toHaveLength(0);
    });
  }

  it("model/list that never answers: the thread starts at once, the first turn waits for the bound", async () => {
    jest.useFakeTimers();
    const t = new Transport();
    t.modelList = "hang";
    // Full access skips the sandbox probe, so the start is microtasks only.
    const { session } = start(t, { sandbox: "danger-full-access" });
    let settled = false;
    const sent = session.send("one").finally(() => {
      settled = true;
    });
    // No timer advanced: the start must not wait for model/list.
    for (let i = 0; i < 200 && t.params("thread/start").length === 0; i++)
      await Promise.resolve();
    expect(t.params("model/list")).toHaveLength(1);
    threadStartHasNoEffort(t);
    for (let i = 0; i < 200; i++) await Promise.resolve();
    // The first turn waits for the list's bound.
    expect(t.params("turn/start")).toHaveLength(0);
    expect(settled).toBe(false);
    jest.advanceTimersByTime(3_000);
    jest.useRealTimers();
    // Bounded here, so a session that keeps waiting fails on this line, not
    // on the test's own timeout.
    const done = await Promise.race([
      sent.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000)),
    ]);
    expect(done).toBe(true);
    expect(sentEfforts(t).turns).toEqual(["max"]);
  });
});

// model/list answers only after the start set the collaboration mode with the
// stored effort: the mode is set again with the effort from the list before
// the first turn.
describe("Codex session: model/list answers after the start set the mode", () => {
  it("plan mode is set again with the default before the first turn", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    t.holdListUntil = "thread/settings/update";
    const { session, it } = start(t, { planMode: true });
    await session.send("one");
    const shown = notices(await drain(it));
    expect(sentEfforts(t).settings).toEqual(["max", "medium"]);
    expect(sentEfforts(t).modes).toEqual(["plan", "plan"]);
    expect(modeAtFirstTurn(t)?.settings.reasoning_effort).toBe("medium");
    expect(sentEfforts(t).turns).toEqual(["medium"]);
    expect(effortNotices(shown)).toHaveLength(1);
  });

  it("a resumed plan thread turned to default mode is set to default again", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    t.holdListUntil = "thread/settings/update";
    t.resumeMode = { mode: "plan", settings: {} };
    const { session, it } = start(t, {
      resumeThreadId: THREAD_ID,
      planMode: false,
    });
    await session.send("one");
    await drain(it);
    expect(sentEfforts(t).modes).toEqual(["default", "default"]);
    expect(sentEfforts(t).settings).toEqual(["max", "medium"]);
    expect(modeAtFirstTurn(t)?.settings.reasoning_effort).toBe("medium");
    expect(sentEfforts(t).turns).toEqual(["medium"]);
  });

  it("the list answers while the mode is being set: the mode is set again", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    t.holdListUntil = "thread/settings/update";
    t.settingsAnswerAfterList = true;
    const { session, it } = start(t, { planMode: true });
    await session.send("one");
    await drain(it);
    // The start's mode went out with the stored effort, whatever the session
    // knows by the time Codex answers it.
    expect(sentEfforts(t).settings).toEqual(["max", "medium"]);
    expect(modeAtFirstTurn(t)?.settings.reasoning_effort).toBe("medium");
  });

  it("a model with no level: the mode is set again with no effort", async () => {
    const t = new Transport();
    t.modelList = page({ model: MODEL, efforts: [] });
    t.holdListUntil = "thread/settings/update";
    const { session, it } = start(t, { planMode: true });
    await session.send("one");
    await drain(it);
    expect(sentEfforts(t).settings).toEqual(["max", null]);
    expect(t.params("turn/start")).toHaveLength(1);
    expect("effort" in t.params("turn/start")[0]).toBe(false);
  });

  it("a listed effort: the mode is not set again", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    t.holdListUntil = "thread/settings/update";
    const { session, it } = start(t, { planMode: true, effort: "high" });
    await session.send("one");
    await drain(it);
    // The list was read: the hold was released and the effort kept.
    expect(t.params("model/list")).toHaveLength(1);
    expect(sentEfforts(t).settings).toEqual(["high"]);
    expect(sentEfforts(t).turns).toEqual(["high"]);
  });

  it("a refused re-set is shown, and the send still goes out", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    t.holdListUntil = "thread/settings/update";
    t.refuseSettingsFrom = 2;
    const { session, it } = start(t, { planMode: true });
    await session.send("one");
    const shown = notices(await drain(it));
    expect(t.params("thread/settings/update")).toHaveLength(2);
    expect(
      shown.filter((text) => text.includes("settings refused by the fake")),
    ).toHaveLength(1);
    expect(sentEfforts(t).turns).toEqual(["medium"]);
  });

  it("plan mode turned on before the list answers waits for it and carries the listed effort", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    // Released by hand below.
    t.holdListUntil = "never-sent";
    const { session, it } = start(t);
    await waitForRequests(t, "thread/start", 1);
    const turnedOn = session.setPlanMode(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.params("model/list")).toHaveLength(1);
    expect(t.params("thread/settings/update")).toHaveLength(0);
    t.release();
    await turnedOn;
    await drain(it);
    expect(sentEfforts(t).modes).toEqual(["plan"]);
    expect(sentEfforts(t).settings).toEqual(["medium"]);
  });

  it("a session closed before the list answers sets nothing again and posts no notice", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    // Released by hand below, after the close.
    t.holdListUntil = "never-sent";
    const { session, it } = start(t, { planMode: true });
    await waitForRequests(t, "thread/settings/update", 1);
    session.close();
    t.release();
    const shown = notices(await drain(it));
    expect(t.params("model/list")).toHaveLength(1);
    expect(t.params("thread/settings/update")).toHaveLength(1);
    expect(effortNotices(shown)).toHaveLength(0);
  });
});
