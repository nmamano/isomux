// A Codex agent whose stored effort its model no longer lists (issue #94,
// task dd5703a7): the session asks model/list on its own app-server and runs
// at the model's default effort, with one chat notice. The effort goes out at
// thread/start, in plan mode's settings, and on turn/start of a resumed
// thread (thread/resume takes no effort). A model that lists no level gets no
// effort. When model/list fails or does not show the model, the session sends
// the stored effort as before.
//
// Drives the real CodexSession through a small fake transport, as
// adapter.test.ts does.
import { afterAll, afterEach, describe, expect, it, jest } from "bun:test";
import {
  CodexSession,
  type CodexSessionInitOpts,
  type CodexTransport,
} from "./adapter.ts";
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
    if (method === "model/list") {
      const answer = this.modelList;
      if (answer === "hang") return new Promise<T>(() => {});
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve(answer as T);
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

// The effort each send site carried: thread/start, plan mode's settings, and
// every turn/start.
function sentEfforts(t: Transport) {
  return {
    threadStart: t.params("thread/start").map((p) => p.reasoningEffort),
    settings: t
      .params("thread/settings/update")
      .map(
        (p) =>
          (p.collaborationMode as { settings: { reasoning_effort: unknown } })
            .settings.reasoning_effort,
      ),
    turns: t.params("turn/start").map((p) => p.effort),
  };
}

describe("Codex session: a stored effort the model does not list", () => {
  it("a new thread starts at the model's default, with one notice", async () => {
    const t = new Transport();
    t.modelList = LISTS_MEDIUM_DEFAULT;
    const { session, it } = start(t, { planMode: true });
    await session.send("one");
    await session.send("two");
    const shown = notices(await drain(it));
    // The model/list asked included hidden models: an agent can hold one.
    expect(t.params("model/list")[0]?.includeHidden).toBe(true);
    expect(sentEfforts(t).threadStart).toEqual(["medium"]);
    expect(sentEfforts(t).settings).toEqual(["medium"]);
    // A new thread carries the effort it started with; turns send none.
    expect(sentEfforts(t).turns).toEqual([undefined, undefined]);
    const effortNotices = shown.filter(
      (text) => text.includes(MODEL) && text.includes("max"),
    );
    expect(effortNotices).toHaveLength(1);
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
    expect(sentEfforts(t).settings).toEqual(["medium"]);
    expect(sentEfforts(t).turns).toEqual(["medium", "medium"]);
    expect(
      shown.filter((text) => text.includes(MODEL) && text.includes("max")),
    ).toHaveLength(1);
  });

  it("a model with no own default runs at its first level", async () => {
    const t = new Transport();
    t.modelList = page({ model: MODEL, efforts: ["low", "high"] });
    const { session, it } = start(t);
    await session.send("one");
    await drain(it);
    expect(sentEfforts(t).threadStart).toEqual(["low"]);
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
  it("none at thread/start, null in plan mode, none on a resumed turn", async () => {
    const fresh = new Transport();
    fresh.modelList = page({ model: MODEL, efforts: [] });
    const a = start(fresh, { planMode: true });
    await a.session.send("one");
    const shownFresh = notices(await drain(a.it));
    expect(fresh.params("thread/start")).toHaveLength(1);
    expect("reasoningEffort" in fresh.params("thread/start")[0]).toBe(false);
    expect(sentEfforts(fresh).settings).toEqual([null]);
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
      expect(sentEfforts(t).threadStart).toEqual(["max"]);
      expect(sentEfforts(t).settings).toEqual(["max"]);
      expect(shown.filter((text) => text.includes(MODEL))).toHaveLength(0);
    });
  }

  it("model/list that never answers: the thread starts at the bound with the stored effort", async () => {
    jest.useFakeTimers();
    const t = new Transport();
    t.modelList = "hang";
    const { session } = start(t);
    const sent = session.send("one");
    // Let the bootstrap reach model/list (microtasks only: no timer is due).
    for (let i = 0; i < 50 && t.params("model/list").length === 0; i++)
      await Promise.resolve();
    expect(t.params("model/list")).toHaveLength(1);
    expect(t.params("thread/start")).toHaveLength(0);
    jest.advanceTimersByTime(3_000);
    jest.useRealTimers();
    // Bounded here, so a session that keeps waiting fails on this line, not
    // on the test's own timeout.
    const started = await Promise.race([
      sent.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000)),
    ]);
    expect(started).toBe(true);
    expect(sentEfforts(t).threadStart).toEqual(["max"]);
  });
});
