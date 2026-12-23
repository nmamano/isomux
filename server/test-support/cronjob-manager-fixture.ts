// A CronjobManager on injected fakes, for the cronjob-manager*.di.test.ts files:
// backend, env and user resolution, persistence, clock and scheduler. Schedules
// fire only when a test drives the clock, and no provider is called. The
// in-memory persistence keeps the manager off the disk; a test that touches the
// disk is safe, because the test preload sets ISOMUX_HOME to a temp dir before
// config.ts is imported.

import { FakeBackend } from "./fake-backend.ts";
import { makeFakeCronPersistence } from "./fake-cron-persistence.ts";
import { STATE_ROOT } from "../config.ts";
import { createCronjobManager } from "../cronjob-manager.ts";

export type CronDeps = Parameters<typeof createCronjobManager>[0];
export type CronEvent = Parameters<NonNullable<CronDeps["eventSink"]>>[0];
// AddCronjobInput is a factory-local interface; derive it from the method.
export type AddCronjobInput = Parameters<
  ReturnType<typeof createCronjobManager>["addCronjob"]
>[0];

export async function waitFor(pred: () => boolean, label = "cond") {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`waitFor timed out: ${label}`);
}

// A fake scheduler that records registrations and never auto-fires, so tests
// drive time deterministically.
export function fakeScheduler() {
  const timeouts: { fn: () => void; ms?: number }[] = [];
  const intervals: { fn: () => void; ms?: number }[] = [];
  const scheduler: CronDeps["scheduler"] = {
    setTimeout: ((fn: () => void, ms?: number) => {
      timeouts.push({ fn, ms });
      return timeouts.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimeout: () => {},
    setInterval: ((fn: () => void, ms?: number) => {
      intervals.push({ fn, ms });
      return intervals.length as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval,
    clearInterval: () => {},
  };
  return { scheduler, timeouts, intervals };
}

export const FIXED_NOW = 1_000_000; // far below real Date.now(): proves the fake clock.

export function baseDeps(over: Partial<CronDeps> = {}): CronDeps {
  return {
    resolveBackend: () => new FakeBackend(),
    resolveEnv: () => ({}),
    resolveEnvironmentKey: () => "test-environment",
    resolveEnvironmentRevision: () => "test-revision",
    resolveUser: () => undefined,
    persistence: makeFakeCronPersistence(),
    clock: { now: () => FIXED_NOW },
    scheduler: fakeScheduler().scheduler,
    renderMemoryForPrompt: () => null,
    ...over,
  };
}

export function intervalInput(name: string): AddCronjobInput {
  return {
    name,
    schedule: { type: "interval", minutes: 60 },
    prompt: "do the thing",
    cwd: STATE_ROOT,
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    username: "Nil",
  };
}

export function capture() {
  const events: CronEvent[] = [];
  const sink = (e: CronEvent) => events.push(e);
  return { events, sink };
}
