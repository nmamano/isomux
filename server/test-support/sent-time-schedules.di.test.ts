// Task 00cd2494, the runs of schedules: the first prompt, a follow-up and an
// edit each say when they were sent, in the zone the run has (its TZ). An
// edit finds the engine's message without the stamp. Agents:
// sent-time.di.test.ts, which also says how the clock and the zones are set.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedMessage } from "../backends/types.ts";
import { STATE_ROOT } from "../config.ts";
import * as cronPersistence from "../cronjob-persistence.ts";
import { createCronjobManager } from "../cronjob-manager.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { baseDeps, intervalInput, waitFor } from "./cronjob-manager-fixture.ts";
import { FakeBackend, type FakeBackendConfig } from "./fake-backend.ts";
import { removeStateDir } from "./temp-state.ts";

const T0 = Date.UTC(2026, 11, 31, 22, 5);
const at = (hour: number) => `[2026-12-31 ${14 + hour}:05 PST] `;
const clockTo = (hour: number) =>
  setSystemTime(new Date(T0 + hour * 3_600_000));
const CLAUDE_HOME = join(STATE_ROOT, "sent-time-claude-home");
const FORK = "cron-fork-1";

let savedZone: string | undefined;
beforeAll(() => {
  savedZone = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
});
afterAll(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});
const fakes: FakeBackend[] = [];
beforeEach(() => {
  removeStateDir(STATE_ROOT);
  mkdirSync(STATE_ROOT, { recursive: true });
  clockTo(0);
});
afterEach(() => {
  setSystemTime();
  for (const fake of fakes.splice(0)) for (const s of fake.sessions) s.close();
});

// A run of `prompt` whose first turn is done. The fake engine keeps each input
// as it got it.
async function run(prompt: string) {
  const history: NormalizedMessage[] = [];
  const cfg: FakeBackendConfig = {
    sessionMessages: history,
    session: {
      onSend: (_t, _a, s) => {
        const n = history.length;
        history.push(
          { uuid: `u-${n}`, role: "user", text: s.sent.at(-1)!.raw },
          { uuid: `a-${n}`, role: "assistant", text: "done" },
        );
        s.completeTurn({ text: "done" });
      },
    },
  };
  const fake = new FakeBackend(cfg);
  fakes.push(fake);
  const mgr = createCronjobManager(
    baseDeps({
      resolveBackend: () => fake,
      resolveEnv: () => ({
        CLAUDE_CONFIG_DIR: CLAUDE_HOME,
        TZ: "America/Los_Angeles",
      }),
      persistence: cronPersistence,
      clock: { now: () => Date.now() },
    }),
  );
  const job = mgr.addCronjob({ ...intervalInput("Daily"), prompt });
  const { id } = mgr.runCronjobNow(job.id, "Nil")!;
  const row = () => mgr.findRun(job.id, id)!;
  const raws = () => fake.sessions.flatMap((s) => s.sent.map((m) => m.raw));
  // The nth input is in and its turn is over.
  const turn = (n: number) =>
    waitFor(
      () => raws().length === n && row().status === "completed",
      `turn ${n}`,
    );
  await turn(1);
  const leaf = row().currentSessionId ?? row().rootSessionId;
  cfg.forkResult = {
    kind: "fork",
    sessionId: FORK,
    forkedFromSessionId: leaf,
  };
  const dir = claudeProjectDir(STATE_ROOT, { CLAUDE_CONFIG_DIR: CLAUDE_HOME });
  mkdirSync(dir, { recursive: true });
  for (const sid of [leaf, FORK]) writeFileSync(join(dir, `${sid}.jsonl`), "");
  return { fake, history, mgr, jobId: job.id, runId: id, raws, turn };
}

describe("a schedule's run", () => {
  it("starts with the time in front of the prompt, in the run's zone", async () => {
    expect((await run("do the thing")).raws()).toEqual([
      `${at(0)}do the thing`,
    ]);
  });

  // The engine runs a command only at the start of a message.
  it("starts with a command as it was written", async () => {
    for (const prompt of ["/my-skill all", "  /my-skill all"])
      expect((await run(prompt)).raws()).toEqual([prompt]);
  });

  it("gives a follow-up and its edit their times, and the edit finds the follow-up", async () => {
    const r = await run("do the thing");
    clockTo(1);
    const sent = await r.mgr.sendRunMessage(
      r.jobId,
      r.runId,
      "next",
      "Nil",
      "Phone",
    );
    expect(sent.ok).toBe(true);
    await r.turn(2);
    clockTo(2);
    const entries = r.mgr.getRunTranscript(r.jobId, r.runId).entries;
    const target = entries.find(
      (e) => e.kind === "user_message" && e.content === "next",
    )!;
    await r.mgr.editRunMessage(r.jobId, r.runId, target.id, "fixed", "Nil");
    await r.turn(3);
    expect(r.raws()).toEqual([
      `${at(0)}do the thing`,
      `[Nil (Phone)] ${at(1)}next`,
      `[Nil] ${at(2)}fixed`,
    ]);
    expect(r.fake.lastForkTarget).toBe(
      r.history.find((m) => m.text.endsWith("next"))!.uuid,
    );
  });
});
