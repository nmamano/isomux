// An ask with a step, and what the member runs from its card: an action
// step's route and a command the ask lists. Shared rig:
// server/test-support/ask-routes-fixture.ts.

import { describe, expect, it } from "bun:test";
import type { AsksDeps } from "./asks.ts";
import { type Identity } from "../../identity/index.ts";
import type { AskRunResult } from "../../ask-command-runner.ts";
import type { AskEntry } from "../../../shared/types.ts";
import { member, rig } from "../../test-support/ask-routes-fixture.ts";
import { agentCapabilities } from "../../policy/capabilities.ts";

// Step asks (task c71cb60f): the create hands the step to the step check
// and stores the step and the link it gives; the agent sends no link with
// a step, and neither changes after the create. The check itself is
// server/step-asks.test.ts.
describe("a step ask", () => {
  const STEP = { kind: "browser-pairing" };
  const CHECKED = {
    ok: true as const,
    step: { kind: "browser-pairing" as const },
    link: "/integrations/browser",
  };
  function stepRig(answer: Awaited<ReturnType<AsksDeps["steps"]["check"]>>) {
    const inputs: unknown[] = [];
    const t = rig({
      memberByName: (name) =>
        name === "nil" ? { id: "u-owner", name: "nil" } : null,
      steps: {
        check: async (input) => {
          inputs.push(input);
          return answer;
        },
        isStepDone: async () => false,
      },
    });
    const create = (body: Record<string, unknown>) =>
      t.handlers["agents.createAsk"]({
        ...t.ctx(),
        params: { id: "a1" },
        body,
      });
    return { ...t, inputs, create };
  }

  it("stores the step and the link the check gives, and passes the check who the ask is for", async () => {
    const t = stepRig(CHECKED);
    const made = await t.create({ text: "Pair your Chrome?", step: STEP });
    expect([made.kind, made.kind === "json" ? made.status : null]).toEqual([
      "json",
      201,
    ]);
    const stored = t.store
      .listAll()
      .find((e) => e.prompt === "Pair your Chrome?")!;
    expect([stored.step, stored.link, stored.memberUserId]).toEqual([
      { kind: "browser-pairing" },
      "/integrations/browser",
      "u1",
    ]);
    await t.create({ text: "Sign in?", step: STEP, member: "nil" });
    expect(t.inputs).toEqual([
      {
        step: STEP,
        agentId: "a1",
        roomId: "r1",
        managerUserId: "u1",
        memberUserId: "u1",
        memberNamed: false,
      },
      {
        step: STEP,
        agentId: "a1",
        roomId: "r1",
        managerUserId: "u1",
        memberUserId: "u-owner",
        memberNamed: true,
      },
    ]);
  });

  it("answers the check's refusal, and refuses a link with a step before checking it", async () => {
    const t = stepRig({
      ok: false,
      status: 409,
      code: "step_done",
      message: "done",
    });
    const before = t.store.listAll().length;
    expect(await t.outcome(t.create({ text: "Pair?", step: STEP }))).toBe(
      "409 step_done",
    );
    expect(
      await t.outcome(
        t.create({ text: "Pair?", step: STEP, link: "/integrations/browser" }),
      ),
    ).toBe("400 invalid_request");
    expect(t.inputs).toHaveLength(1);
    expect(t.store.listAll()).toHaveLength(before);
  });

  it("keeps the step and its link through an edit; the rest of the ask still edits", async () => {
    const t = stepRig(CHECKED);
    await t.create({ text: "Pair your Chrome?", step: STEP });
    const stored = t.store
      .listAll()
      .find((e) => e.prompt === "Pair your Chrome?")!;
    const edit = (body: Record<string, unknown>) =>
      t.outcome(
        t.handlers["agents.editAsk"]({
          ...t.ctx(),
          params: { id: "a1", askId: stored.id },
          body,
        }),
      );
    expect(await edit({ text: "Pair?", step: { kind: "github-link" } })).toBe(
      "400 invalid_request",
    );
    expect(await edit({ text: "Pair?", link: "/integrations/mcp" })).toBe(
      "400 invalid_request",
    );
    expect(await edit({ text: "Pair?", link: "" })).toBe("400 invalid_request");
    // A plain ask cannot gain a step either.
    expect(
      await t.outcome(
        t.handlers["agents.editAsk"]({
          ...t.ctx(),
          params: { id: "a1", askId: t.entry.id },
          body: { text: "Toast?", step: STEP },
        }),
      ),
    ).toBe("400 invalid_request");
    expect(await edit({ text: "Pair your Chrome now?" })).toBe("json 200");
    expect(t.store.get(stored.id)).toMatchObject({
      prompt: "Pair your Chrome now?",
      step: { kind: "browser-pairing" },
      link: "/integrations/browser",
    });
  });
});

// An action step (task e3d1bc63): the member the ask is for runs the step's
// own route from the card. The handler hands the route to the dispatch with
// the caller's own identity and holds one run per ask at a time. The run
// through the real executor and the close are
// server/test-support/routes-action-asks.test.ts.
describe("an action step run from the card", () => {
  const ROUTE = {
    method: "PUT" as const,
    path: "/api/agents/a2/access",
    body: { access: "privileged" },
  };
  // The caller as the office builds it: a session with its member pack. A
  // run with an identity built again from the user id would lose it.
  const caller: Identity = {
    ...member,
    apiTokenLimits: { areas: { asks: "write" } },
    memberPack: {
      pack: { areas: { asks: "write" }, agentCeiling: "standard" },
      rooms: ["r1"],
    },
  };
  function runRig(over: Partial<AsksDeps> = {}) {
    const dispatched: Array<{
      identity: Identity;
      route: unknown;
      opts: unknown;
    }> = [];
    const held: Array<{
      resolve: (r: { status: number; body: unknown }) => void;
      reject: (err: Error) => void;
    }> = [];
    const t = rig({
      stepRuns: {
        routeOf: (step) =>
          step.kind === "agent-access" ? { ok: true, routes: [ROUTE] } : null,
        dispatch: (identity, route, opts) => {
          dispatched.push({ identity, route, opts });
          return new Promise((resolve, reject) =>
            held.push({ resolve, reject }),
          );
        },
      },
      ...over,
    });
    const open = (step?: AskEntry["step"], memberUserId = "u1") => {
      const made = t.store.create({
        agentId: "a1",
        memberUserId,
        prompt: "Make Curator privileged?",
        ...(step ? { step } : {}),
      });
      if (!made.ok) throw new Error(made.code);
      return made.entry.id;
    };
    // The click's credential as the executor reads it again: a test
    // changes `now` to sign the caller out, or to change their pack.
    const credential: { now: Identity | null } = { now: caller };
    const run = (askId: string, identity: Identity = caller) =>
      t.handlers["asks.runAction"]({
        identity,
        params: { askId },
        body: undefined,
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
        callerSessionIdHash: "sess-hash",
        resolveAgain: () => credential.now,
      });
    return { ...t, dispatched, held, open, run, credential };
  }
  const ACTION = {
    kind: "agent-access" as const,
    agentId: "a2",
    access: "privileged" as const,
  };

  it("dispatches the step's route once with the caller's own identity, session and live credential, the ask id, and passes the route's answer back", async () => {
    const t = runRig();
    const askId = t.open(ACTION);
    const first = t.run(askId);
    await Promise.resolve();
    expect(t.dispatched).toEqual([
      {
        identity: caller,
        route: ROUTE,
        opts: {
          askId,
          callerSessionIdHash: "sess-hash",
          resolveAgain: expect.any(Function),
        },
      },
    ]);
    // The step's route reads the click's credential as it is at each check
    // (task e025d95b), not the identity of the click: a sign-out or a pack
    // change while the route waits reaches it.
    const { resolveAgain } = t.dispatched[0].opts as {
      resolveAgain: () => Identity | null;
    };
    expect(resolveAgain()).toEqual(caller);
    const narrowed: Identity = { ...caller, apiTokenLimits: { areas: {} } };
    t.credential.now = narrowed;
    expect(resolveAgain()).toEqual(narrowed);
    t.credential.now = null;
    expect(resolveAgain()).toBeNull();
    t.held[0].resolve({ status: 200, body: { agent: { id: "a2" } } });
    const r = await first;
    expect(r).toMatchObject({
      kind: "json",
      body: { agent: { id: "a2" } },
    });
    expect((r as { status?: number }).status ?? 200).toBe(200);
    // The run does not close the ask: the change does, through reconcile.
    expect(t.store.get(askId)).not.toBeNull();
  });

  it("refuses a second run while the first is in flight, and runs again once it settled or failed", async () => {
    const t = runRig();
    const askId = t.open(ACTION);
    // The second run comes with no await between: the claim is made before
    // the handler's first await, or a second dispatch is a second change.
    const first = t.outcome(t.run(askId));
    const again = t.outcome(t.run(askId));
    expect(t.dispatched).toHaveLength(1);
    expect(await again).toBe("409 action_in_flight");
    t.held[0].resolve({
      status: 422,
      body: { error: { code: "engine_below_standard", message: "no" } },
    });
    await first;
    const second = t.run(askId);
    await Promise.resolve();
    expect(t.dispatched).toHaveLength(2);
    t.held[1].reject(new Error("dispatch broke"));
    await Promise.resolve(second).catch(() => {});
    const third = t.run(askId);
    await Promise.resolve();
    expect(t.dispatched).toHaveLength(3);
    t.held[2].resolve({ status: 200, body: {} });
    await third;
  });

  it("is 404 for another member and an unknown ask, and 409 not_runnable for a link step or no step, with nothing dispatched", async () => {
    const t = runRig();
    const askId = t.open(ACTION);
    const other: Identity = { ...member, userId: "u2" };
    expect(await t.outcome(t.run(askId, other))).toBe("404 not_found");
    expect(await t.outcome(t.run("nope"))).toBe("404 not_found");
    const linkStep = t.open({ kind: "browser-pairing" });
    expect(await t.outcome(t.run(linkStep))).toBe("409 not_runnable");
    const plain = t.open();
    expect(await t.outcome(t.run(plain))).toBe("409 not_runnable");
    expect(t.dispatched).toEqual([]);
  });

  // Task 9e392b0a: the agent's edit of the step never lands under a run in
  // flight, so a run never mixes the old step with the new one. The check
  // sits after the edit's last await: a run that starts while the new step
  // is being checked is caught too.
  describe("the agent's edit of the step while a run is in flight", () => {
    const agentIdentity: Identity = {
      scope: "agent",
      userId: "u1",
      agentId: "a1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    const OFFICE = { ...ACTION, access: "office" as const };
    function editRig(check: AsksDeps["steps"]["check"]) {
      const t = runRig({ steps: { check, isStepDone: async () => false } });
      const edit = (askId: string, step: unknown) =>
        t.handlers["agents.editAsk"]({
          identity: agentIdentity,
          params: { id: "a1", askId },
          body: { step },
          rawBody: "",
          query: new URLSearchParams(),
          req: new Request("http://localhost/"),
        });
      return { ...t, edit };
    }
    const checked: AsksDeps["steps"]["check"] = async (input) => ({
      ok: true,
      step: input.step as NonNullable<AskEntry["step"]>,
      link: undefined,
    });

    it("an edit sent while the run is in flight: 409 action_in_flight, the step kept; once the run settled the edit lands", async () => {
      const t = editRig(checked);
      const askId = t.open(ACTION);
      const run = t.run(askId);
      await Promise.resolve();
      expect(t.dispatched).toHaveLength(1);
      expect(await t.outcome(t.edit(askId, OFFICE))).toBe(
        "409 action_in_flight",
      );
      expect(t.store.get(askId)?.step).toEqual(ACTION);
      t.held[0].resolve({ status: 200, body: {} });
      await run;
      expect(await t.outcome(t.edit(askId, OFFICE))).toBe("json 200");
      expect(t.store.get(askId)?.step).toEqual(OFFICE);
    });

    it("a run that starts while the new step is being checked: the edit answers 409 action_in_flight and the step is kept", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      let checks = 0;
      const t = editRig(async (input) => {
        checks += 1;
        await gate;
        return checked(input);
      });
      const askId = t.open(ACTION);
      const edit = t.outcome(t.edit(askId, OFFICE));
      // The edit is in its check before the run starts.
      for (let i = 0; i < 20 && checks === 0; i++) await Promise.resolve();
      expect(checks).toBe(1);
      const run = t.run(askId);
      await Promise.resolve();
      expect(t.dispatched).toHaveLength(1);
      release();
      expect(await edit).toBe("409 action_in_flight");
      expect(t.store.get(askId)?.step).toEqual(ACTION);
      t.held[0].resolve({ status: 200, body: {} });
      await run;
    });
  });
});

describe("a command run from the card (task c3b91695)", () => {
  type Done = {
    resolve: (r: AskRunResult) => void;
    reject: (err: Error) => void;
  };
  const OK: AskRunResult = {
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 2100,
    output: "all green\n",
  };
  function runRig(
    opts: {
      refusal?: "terminal_forbidden" | "agent_limited" | null;
      startFails?: boolean;
    } = {},
  ) {
    const started: Array<{ agentId: string; command: string }> = [];
    const runs: Done[] = [];
    const notices: Array<{ agentId: string; text: string }> = [];
    const t = rig({
      commandRuns: {
        refusal: () => opts.refusal ?? null,
        start: async (agentId, command) => {
          started.push({ agentId, command });
          if (opts.startFails) throw new Error("spawn ENOENT");
          return {
            done: new Promise<AskRunResult>((resolve, reject) =>
              runs.push({ resolve, reject }),
            ),
          };
        },
        notify: (agentId, text) => notices.push({ agentId, text }),
        now: () => 1000,
      },
    });
    const open = (commands: string[], memberUserId = "u1") => {
      const made = t.store.create({
        agentId: "a1",
        memberUserId,
        prompt: "Run the checks?",
        affordances: { commands },
      });
      if (!made.ok) throw new Error(made.code);
      return made.entry.id;
    };
    const run = (askId: string, command: string, identity: Identity = member) =>
      t.handlers["asks.runCommand"]({
        identity,
        params: { askId },
        body: { command },
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      });
    const reply = (askId: string, text: string) =>
      t.handlers["asks.reply"]({
        identity: member,
        params: { askId },
        body: { text },
        rawBody: "",
        query: new URLSearchParams(),
        req: new Request("http://localhost/"),
      });
    const runOf = (askId: string, command: string) =>
      t.store.get(askId)?.runs?.find((r) => r.command === command);
    return { ...t, started, runs, notices, open, run, reply, runOf };
  }
  // Until the run's end has gone through the store and the delivery.
  async function settle(pred: () => boolean, label: string) {
    const deadline = Date.now() + 2000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`settle timed out: ${label}`);
      await new Promise((r) => setTimeout(r, 1));
    }
  }

  it("answers 202 with the running run, started once with the agent and the exact command", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    const r = await t.run(askId, "bun test");
    expect(r).toMatchObject({
      kind: "json",
      status: 202,
      body: { command: "bun test", by: "u1", state: "running" },
    });
    expect(t.started).toEqual([{ agentId: "a1", command: "bun test" }]);
    expect(t.runOf(askId, "bun test")?.state).toBe("running");
  });

  it("refuses, with nothing started: 404 for another member or an unknown ask, before the caller's refusal", async () => {
    const t = runRig({ refusal: "terminal_forbidden" });
    const askId = t.open(["bun test"]);
    const other: Identity = { ...member, userId: "u2" };
    expect(await t.outcome(t.run(askId, "bun test", other))).toBe(
      "404 not_found",
    );
    expect(await t.outcome(t.run("nope", "bun test"))).toBe("404 not_found");
    expect(await t.outcome(t.run(askId, "bun test"))).toBe(
      "403 terminal_forbidden",
    );
    expect(t.started).toEqual([]);
  });

  it("refuses an agent below Standard access", async () => {
    const t = runRig({ refusal: "agent_limited" });
    const askId = t.open(["bun test"]);
    expect(await t.outcome(t.run(askId, "bun test"))).toBe("403 agent_limited");
    expect(t.started).toEqual([]);
  });

  it("runs only a command the ask lists, byte for byte, and only one that shows as it runs", async () => {
    const t = runRig();
    const askId = t.open(["bun test", "ls \u001b[8mrm -rf ~\u001b[0m"]);
    for (const command of ["bun test ", "bun  test", "bun lint", ""])
      expect({
        command,
        outcome: await t.outcome(t.run(askId, command)),
      }).toEqual({ command, outcome: "409 command_changed" });
    const hidden = await t.outcome(
      t.run(askId, "ls \u001b[8mrm -rf ~\u001b[0m"),
    );
    expect(hidden.startsWith("409 ")).toBe(true);
    expect(hidden).not.toBe("409 command_changed");
    expect(t.started).toEqual([]);
  });

  it("refuses a second run of the ask while one runs, and runs again once it ended", async () => {
    const t = runRig();
    const askId = t.open(["bun test", "bun lint"]);
    // No await between the taps: the claim comes before the first await.
    const first = t.outcome(t.run(askId, "bun test"));
    const again = t.outcome(t.run(askId, "bun lint"));
    expect(await again).toBe("409 run_in_progress");
    expect(await first).toBe("json 202");
    expect(t.started).toHaveLength(1);
    t.runs[0].resolve({ ...OK, exitCode: 1 });
    await settle(() => t.runOf(askId, "bun test")?.state === "done", "done");
    expect(await t.outcome(t.run(askId, "bun lint"))).toBe("json 202");
    expect(t.started).toHaveLength(2);
  });

  it("a start that fails answers 500 and leaves no running run", async () => {
    const t = runRig({ startFails: true });
    const askId = t.open(["bun test"]);
    expect(await t.outcome(t.run(askId, "bun test"))).toBe("500 run_failed");
    expect(t.runOf(askId, "bun test")).toBeUndefined();
    expect(t.store.get(askId)).not.toBeNull();
  });

  it("a success writes the done run, then answers the ask as the member with the command and its output, and closes it", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    t.runs[0].resolve(OK);
    await settle(() => t.delivered.length === 1, "the reply");
    // The run is on the entry before the agent is answered.
    expect(t.runOf(askId, "bun test")).toMatchObject({
      state: "done",
      exitCode: 0,
      output: "all green\n",
      durationMs: 2100,
    });
    expect(t.delivered[0]).toContain("bun test");
    expect(t.delivered[0]).toContain("all green");
    expect(t.deliveredFlags[0].dismissed).toBe(false);
    // A member reply while the run's answer is delivered: one answer. The
    // reply would deliver at once, before its first await.
    const busy = t.outcome(t.reply(askId, "Done"));
    expect(t.delivered).toHaveLength(1);
    expect(await busy).toBe("409 ask_busy");
    t.held[0].resolve({ ok: true });
    await settle(() => t.store.get(askId) === null, "the close");
    expect(t.delivered).toHaveLength(1);
    expect(t.notices).toEqual([]);
  });

  it("a refused answer leaves the ask open with its done run", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    t.runs[0].resolve(OK);
    await settle(() => t.held.length === 1, "the reply");
    t.held[0].resolve({
      ok: false,
      status: 429,
      code: "usage_cap",
      message: "capped",
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(t.store.get(askId)).not.toBeNull();
    expect(t.runOf(askId, "bun test")).toMatchObject({
      state: "done",
      exitCode: 0,
    });
  });

  it("a failure keeps the ask open, and the agent gets a notice with the command, how it ended and the output", async () => {
    for (const [name, result] of [
      ["exit 3", { ...OK, exitCode: 3, output: "3 failed\n" }],
      [
        "signal",
        { ...OK, exitCode: null, signal: "SIGKILL", output: "3 failed\n" },
      ],
      [
        "timeout",
        {
          ...OK,
          exitCode: null,
          signal: "SIGTERM",
          timedOut: true,
          output: "3 failed\n",
        },
      ],
    ] as const) {
      const t = runRig();
      const askId = t.open(["bun test"]);
      await t.run(askId, "bun test");
      t.runs[0].resolve(result);
      await settle(() => t.notices.length === 1, `${name}: the notice`);
      expect({ name, agent: t.notices[0].agentId }).toEqual({
        name,
        agent: "a1",
      });
      expect(t.notices[0].text).toContain("bun test");
      expect(t.notices[0].text).toContain("3 failed");
      expect(t.delivered).toEqual([]);
      expect(t.store.get(askId)).not.toBeNull();
      expect({ name, run: t.runOf(askId, "bun test") }).toMatchObject({
        name,
        run: {
          state: "done",
          exitCode: result.exitCode,
          signal: result.signal,
          ...(result.timedOut ? { timedOut: true } : {}),
        },
      });
    }
  });

  it("closes only when every command succeeded, with each command in the answer", async () => {
    const t = runRig();
    const askId = t.open(["bun test", "bun lint"]);
    await t.run(askId, "bun test");
    t.runs[0].resolve(OK);
    await settle(() => t.notices.length === 1, "the first notice");
    expect(t.delivered).toEqual([]);
    expect(t.store.get(askId)).not.toBeNull();
    await t.run(askId, "bun lint");
    t.runs[1].resolve({ ...OK, output: "no lint\n" });
    await settle(() => t.delivered.length === 1, "the reply");
    expect(t.delivered[0]).toContain("bun test");
    expect(t.delivered[0]).toContain("bun lint");
    t.held[0].resolve({ ok: true });
    await settle(() => t.store.get(askId) === null, "the close");
  });

  it("a run that ends after the ask closed: the agent gets the notice, nothing is answered or written", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    const dismiss = t.handlers["asks.dismiss"]({
      identity: member,
      params: { askId },
      body: {},
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
    });
    await settle(() => t.held.length === 1, "the dismiss");
    t.held[0].resolve({ ok: true });
    await dismiss;
    expect(t.store.get(askId)).toBeNull();
    t.runs[0].resolve(OK);
    await settle(() => t.notices.length === 1, "the notice");
    expect(t.notices[0].text).toContain("bun test");
    expect(t.delivered).toHaveLength(1);
    expect(t.store.get(askId)).toBeNull();
  });

  it("a run whose command the agent dropped meanwhile: the notice, and the run is not written back", async () => {
    const t = runRig();
    const askId = t.open(["bun test"]);
    await t.run(askId, "bun test");
    t.store.edit(askId, "Run the lint?", undefined, undefined, {
      commands: ["bun lint"],
    });
    expect(t.runOf(askId, "bun test")).toBeUndefined();
    t.runs[0].resolve(OK);
    await settle(() => t.notices.length === 1, "the notice");
    expect(t.runOf(askId, "bun test")).toBeUndefined();
    expect(t.delivered).toEqual([]);
    expect(t.store.get(askId)).not.toBeNull();
  });
});
