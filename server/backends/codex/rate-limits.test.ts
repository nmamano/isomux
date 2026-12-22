// The subscription usage of a Codex account, and the usage-limit stop. The
// tests drive the real session or backend; the fake transport is in
// test-support/codex-session-fixture.ts.

import { afterAll, describe, expect, it } from "bun:test";
import {
  codexUsageLimitResetMs,
  mergeRateLimitSnapshots,
  normalizeCodexSubscriptionUsage,
} from "./rate-limits.ts";
import { CODEX_LIMIT_RESET_READ_MS, CodexSession } from "./session.ts";
import type { RateLimitSnapshot } from "./_generated/v2/RateLimitSnapshot.ts";
import {
  bootstrapped,
  closeCodexSessions,
  CODEX_LIMIT_KINDS,
  expectKind,
  FakeCodexTransport,
  FIXTURE_THREAD_ID,
  nextEvent,
  retryClock,
  start,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

// ---------------------------------------------------------------------------
// Subscription rate limits (the usage pill)
// ---------------------------------------------------------------------------

describe("codex subscription usage", () => {
  const week = { usedPercent: 34.5, windowDurationMins: 10080, resetsAt: null };
  const fiveHour = { usedPercent: 80, windowDurationMins: 300, resetsAt: null };

  // A full RateLimitSnapshot with the fields a test cares about overridden.
  function snapshot(
    over: Partial<Record<string, unknown>> = {},
  ): RateLimitSnapshot {
    return {
      limitId: "codex",
      limitName: null,
      normalModelSlug: null,
      primary: week,
      secondary: null,
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      planType: "plus",
      rateLimitReachedType: null,
      ...over,
    };
  }

  // The merge rule for `spendControlReached`, which is the ONE field in a
  // snapshot merge that does not fall back to the older value. Codex 0.153.4
  // added it as required and documented `None` as "unavailable, not a
  // sparse-update recovery". The regression this guards: writing
  // `newer ?? older` here, the way every neighbouring field is written (the
  // session-level sparse-merge tests below hold those), would keep reporting
  // a spend control the backend has stopped reporting.
  it("spendControlReached: a newer null beats an older value, rather than falling back", () => {
    for (const older of [true, false]) {
      const merged = mergeRateLimitSnapshots(
        snapshot({ spendControlReached: older }),
        snapshot({ spendControlReached: null }),
      );
      expect({ older, merged: merged.spendControlReached }).toEqual({
        older,
        merged: null,
      });
    }
  });

  // codexUsageLimitResetMs reads the reached type: a sparse update that
  // dropped it would turn a credit limit into a window limit with a reset.
  it("rateLimitReachedType falls back when the newer snapshot omits it", () => {
    const merged = mergeRateLimitSnapshots(
      snapshot({ rateLimitReachedType: "workspace_owner_credits_depleted" }),
      snapshot({ rateLimitReachedType: null }),
    );
    expect(merged.rateLimitReachedType).toBe(
      "workspace_owner_credits_depleted",
    );
  });

  async function usageOf(session: CodexSession) {
    const r = await session.getSubscriptionUsage();
    if (r.kind !== "usage") throw new Error(`expected usage, got ${r.kind}`);
    return r.usage;
  }

  // shortLabel is the pill's tag, from the same duration: only an exact week
  // is "WK", and an unknown duration has no tag.
  it("labels and tags a window by its duration and reads resetsAt in either epoch unit", () => {
    const windowOf = (win: Record<string, unknown>) => {
      const out = normalizeCodexSubscriptionUsage(
        snapshot({ primary: { ...week, ...win } }),
      );
      if (out.kind !== "usage") throw new Error(out.kind);
      return out.usage.windows[0];
    };
    for (const [minutes, label, shortLabel] of [
      [10080, "Weekly", "WK"],
      [20160, "14-day", "14d"],
      [1440, "Daily", "1d"],
      [300, "5-hour", "5h"],
      [43200, "30-day", "30d"],
      [90, "90-minute", "90m"],
      [null, "Plan allowance", null],
    ] as const) {
      const w = windowOf({ windowDurationMins: minutes });
      expect({
        durationMins: w.durationMins,
        label: w.label,
        shortLabel: w.shortLabel,
      }).toEqual({ durationMins: minutes, label, shortLabel });
    }
    // Codex sends seconds today (the reference script feeds it straight to
    // datetime.fromtimestamp) but the generated schema only promises a number.
    for (const [resetsAt, resetsAtMs] of [
      [1785000000, 1785000000000],
      [1785000000000, 1785000000000],
      [null, null],
      [0, null],
      ["soon", null],
    ] as const) {
      expect({
        resetsAt,
        resetsAtMs: windowOf({ resetsAt }).resetsAtMs,
      }).toEqual({ resetsAt, resetsAtMs });
    }
  });

  it("normalizes a snapshot into display order, longest window first", () => {
    // primary/secondary slot meaning has moved across codex versions, so the
    // ordering is derived from the durations, never from the slot.
    const out = normalizeCodexSubscriptionUsage(
      snapshot({ primary: fiveHour, secondary: week }),
    );
    expect(out).toEqual({
      kind: "usage",
      usage: {
        plan: "Plus",
        windows: [
          {
            label: "Weekly",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 34.5,
            resetsAtMs: null,
          },
          {
            label: "5-hour",
            shortLabel: "5h",
            durationMins: 300,
            usedPercent: 80,
            resetsAtMs: null,
          },
        ],
      },
    });
  });

  it("clamps out-of-range percentages at the wire boundary", () => {
    const out = normalizeCodexSubscriptionUsage(
      snapshot({
        primary: { ...week, usedPercent: 130 },
        secondary: { ...fiveHour, usedPercent: -4 },
      }),
    );
    expect(out).toEqual({
      kind: "usage",
      usage: {
        plan: "Plus",
        windows: [
          {
            label: "Weekly",
            shortLabel: "WK",
            durationMins: 10080,
            usedPercent: 100,
            resetsAtMs: null,
          },
          {
            label: "5-hour",
            shortLabel: "5h",
            durationMins: 300,
            usedPercent: 0,
            resetsAtMs: null,
          },
        ],
      },
    });
  });

  it("maps wire plan slugs to ChatGPT display names, unknown slugs verbatim (task bf1d2573)", () => {
    const planOf = (planType: string) => {
      const out = normalizeCodexSubscriptionUsage(snapshot({ planType }));
      if (out.kind !== "usage") throw new Error(out.kind);
      return out.usage.plan;
    };
    // The pill shows a display name, never the raw slug, and the three Pro
    // tiers stay distinguishable from each other.
    const pro = ["pro", "prolite", "promax"].map(planOf);
    expect(new Set(pro).size).toBe(3);
    for (const [i, slug] of ["pro", "prolite", "promax"].entries()) {
      expect(pro[i]).not.toBe(slug);
    }
    // Codex's own grouping: a "business" account shows as the Enterprise
    // tier, and "team" shows as the Business tier.
    expect(planOf("business")).toBe(planOf("enterprise"));
    expect(planOf("team")).toBe(planOf("self_serve_business_usage_based"));
    expect(planOf("team")).not.toBe(planOf("business"));
    // A slug this table doesn't know survives untouched.
    expect(planOf("future_plan")).toBe("future_plan");
  });

  it("separates 'nothing to report' from 'nothing asked yet'", () => {
    // A snapshot with no usable window is an answer: clear the pill.
    expect(
      normalizeCodexSubscriptionUsage(
        snapshot({ primary: null, secondary: null }),
      ),
    ).toEqual({ kind: "unavailable" });
    // No snapshot at all is not an answer.
    expect(normalizeCodexSubscriptionUsage(null)).toEqual({ kind: "unknown" });
  });

  it("serves pushed rate limits without issuing a read request", async () => {
    const { session, fake } = await bootstrapped();
    const beforePush = Date.now();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot(),
    });
    const first = await session.getSubscriptionUsage();
    if (first.kind !== "usage")
      throw new Error(`expected usage, got ${first.kind}`);
    const usage = first.usage;
    expect(usage.plan).toBe("Plus");
    expect(usage.windows[0]).toEqual({
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 34.5,
      resetsAtMs: null,
    });
    expect(
      fake.requests.some((r) => r.method === "account/rateLimits/read"),
    ).toBe(false);
    expect(first.observedAtMs).toBeGreaterThanOrEqual(beforePush);
    const second = await session.getSubscriptionUsage();
    expect(second.kind).toBe("usage");
    if (second.kind === "usage") {
      expect(second.observedAtMs).toBe(first.observedAtMs);
    }
  });

  it("issues a fresh rate-limit read for every forced refresh", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot(),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    await session.getSubscriptionUsage({ forceRefresh: true });
    await session.getSubscriptionUsage({ forceRefresh: true });
    expect(
      fake.requests.filter((r) => r.method === "account/rateLimits/read")
        .length,
    ).toBe(2);
  });

  it("lets a forced read authoritatively clear older pushed limits", async () => {
    const fake = new FakeCodexTransport();
    const { session } = await bootstrapped(fake);
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot(),
    });
    expect((await session.getSubscriptionUsage()).kind).toBe("usage");
    fake.rateLimitsReadResponse = {
      rateLimits: null,
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    expect(await session.getSubscriptionUsage({ forceRefresh: true })).toEqual({
      kind: "unavailable",
    });
  });

  it("merges sparse updates instead of letting a null clear a known value", async () => {
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ secondary: fiveHour }),
    });
    // A rolling update carrying only a fresher weekly number: the plan and the
    // 5-hour window are "not included", NOT "gone".
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "codex",
        primary: { ...week, usedPercent: 41 },
        secondary: null,
        planType: null,
      }),
    });
    const usage = await usageOf(session);
    expect(usage.plan).toBe("Plus");
    expect(usage.windows.map((w) => w.usedPercent)).toEqual([41, 80]);
  });

  it("merges window FIELDS, so a percentage-only update keeps duration and reset", async () => {
    // The sparse rule is recursive. Replacing the whole window on every push
    // would drop windowDurationMins - and with it the label, which is derived
    // from the duration - the first time codex sent a bare percentage.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        primary: {
          usedPercent: 34.5,
          windowDurationMins: 10080,
          resetsAt: 1785000000,
        },
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        primary: { usedPercent: 41, windowDurationMins: null, resetsAt: null },
      }),
    });
    const usage = await usageOf(session);
    expect(usage.windows[0]).toEqual({
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 41,
      resetsAtMs: 1785000000000,
    });
  });

  it("keeps separate metered buckets apart and prefers the codex one", async () => {
    // A business account can meter more than one thing; blending two meters
    // would invent a number that describes neither.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "some-other-meter",
        primary: { ...week, usedPercent: 3 },
        planType: "business",
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ limitId: "codex", planType: "business" }),
    });
    const usage = await usageOf(session);
    expect(usage.windows[0].usedPercent).toBe(34.5);
  });

  it("falls back to one account/rateLimits/read before anything was pushed", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({ limitId: null, planType: "pro" }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    expect((await usageOf(session)).windows[0].usedPercent).toBe(34.5);
    // Cached now: a second call is served locally.
    await session.getSubscriptionUsage();
    expect(
      fake.requests.filter((r) => r.method === "account/rateLimits/read")
        .length,
    ).toBe(1);
  });

  it("ingests the keyed buckets from a read, not just the legacy view", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      // Historical single-bucket view describes a different meter here.
      rateLimits: snapshot({
        limitId: "legacy-meter",
        primary: { ...week, usedPercent: 2 },
      }),
      rateLimitsByLimitId: {
        codex: snapshot({ primary: { ...week, usedPercent: 77 } }),
      },
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    expect((await usageOf(session)).windows[0].usedPercent).toBe(77);
  });

  it("lets a notification that lands mid-read win over the read's baseline", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 10 } }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.holdRateLimitsRead = true;
    const { session } = await bootstrapped(fake);
    const pending = session.getSubscriptionUsage();
    // The read is issued after bootstrap resolves, so wait for it to be in
    // flight before racing a notification against it.
    for (let i = 0; i < 200 && !fake.rateLimitsReadParked(); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(fake.rateLimitsReadParked()).toBe(true);
    // Fresher data arrives while the read is still in flight.
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 55 } }),
    });
    fake.releaseRateLimitsRead();
    const result = await pending;
    expect(result.kind).toBe("usage");
    expect((await usageOf(session)).windows[0].usedPercent).toBe(55);
  });

  it("marks a forced caller that joins an overtaken read as refreshed", async () => {
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 10 } }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.holdRateLimitsRead = true;
    const { session } = await bootstrapped(fake);
    const periodic = session.getSubscriptionUsage();
    for (let i = 0; i < 200 && !fake.rateLimitsReadParked(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ primary: { ...week, usedPercent: 55 } }),
    });
    const forced = session.getSubscriptionUsage({ forceRefresh: true });
    fake.releaseRateLimitsRead();
    await periodic;
    const result = await forced;
    expect(result).toMatchObject({
      kind: "usage",
      refreshed: true,
      usage: { windows: [{ usedPercent: 55 }] },
    });
  });

  it("lets a late read fill metadata a sparse push left null, without undoing it", async () => {
    // Sparse-first ordering: a percentage-only notification creates the bucket
    // while the read is still out. Skipping the read wholesale for an existing
    // key (the first version of this) meant the window's duration - and so its
    // label and reset time - never arrived.
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      rateLimits: snapshot({
        primary: {
          usedPercent: 10,
          windowDurationMins: 10080,
          resetsAt: 1785000000,
        },
      }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.holdRateLimitsRead = true;
    const { session } = await bootstrapped(fake);
    const pending = session.getSubscriptionUsage();
    for (let i = 0; i < 200 && !fake.rateLimitsReadParked(); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        planType: null,
        primary: { usedPercent: 55, windowDurationMins: null, resetsAt: null },
      }),
    });
    fake.releaseRateLimitsRead();
    await pending;
    const usage = await usageOf(session);
    expect(usage.windows[0]).toEqual({
      // Fresher number from the push, metadata from the older read.
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 55,
      resetsAtMs: 1785000000000,
    });
    // Plan came from the baseline too - the push left it null.
    expect(usage.plan).toBe("Plus");
  });

  it("files a keyed read entry under its MAP key, not its nullable limitId", async () => {
    // The response map key is the authoritative metered id; limitId inside the
    // snapshot is nullable metadata. Filing by the latter would drop a
    // { codex: {limitId: null} } entry into the legacy bucket, where it can
    // lose selection to an unrelated meter.
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadResponse = {
      // Historical view, id-less: this is what occupies the legacy bucket.
      rateLimits: snapshot({
        limitId: null,
        primary: { ...week, usedPercent: 4 },
      }),
      // Keyed entry whose own limitId is absent. Filing it by that null would
      // land it on top of the legacy bucket above, and the pill would show 4.
      rateLimitsByLimitId: {
        codex: snapshot({
          limitId: null,
          primary: { ...week, usedPercent: 66 },
        }),
      },
      rateLimitResetCredits: null,
    };
    const { session } = await bootstrapped(fake);
    expect((await usageOf(session)).windows[0].usedPercent).toBe(66);
  });

  it("routes an id-less rolling update to the one bucket it can only mean", async () => {
    // Rolling updates may omit limitId entirely. With a single known meter
    // that is unambiguous, and filing it as a separate legacy bucket would
    // strand the fresher number where nothing displays it.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "codex",
        primary: {
          usedPercent: 20,
          windowDurationMins: 10080,
          resetsAt: 1785000000,
        },
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: null,
        planType: null,
        primary: { usedPercent: 47, windowDurationMins: null, resetsAt: null },
      }),
    });
    const usage = await usageOf(session);
    expect(usage.plan).toBe("Plus");
    expect(usage.windows[0]).toEqual({
      label: "Weekly",
      shortLabel: "WK",
      durationMins: 10080,
      usedPercent: 47,
      resetsAtMs: 1785000000000,
    });
  });

  it("drops an id-less update when several meters make it ambiguous", async () => {
    // Misfiling would show one meter's number under another meter's name; the
    // next keyed push or read re-syncs, so dropping is the safe answer.
    const { session, fake } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({ limitId: "codex" }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: "other-meter",
        primary: { ...week, usedPercent: 9 },
      }),
    });
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: snapshot({
        limitId: null,
        primary: { ...week, usedPercent: 99 },
      }),
    });
    // codex bucket still reads its own last known value.
    expect((await usageOf(session)).windows[0].usedPercent).toBe(34.5);
  });

  it("reports 'unknown', not a clear, when the read fails", async () => {
    // An unreachable or unauthenticated read teaches us nothing, so a pill
    // populated from an earlier reading must survive it.
    const fake = new FakeCodexTransport();
    fake.rateLimitsReadError = new Error("not signed in");
    const { session } = await bootstrapped(fake);
    expect(await session.getSubscriptionUsage()).toEqual({ kind: "unknown" });
  });

  const READ = "account/rateLimits/read";
  // MUTANT: the read does not wait, and asks an app-server not yet started.
  it("a read asked for during the start waits for the thread", async () => {
    const { session, fake } = start();
    await session.getSubscriptionUsage();
    expect(fake.requests.map((r) => r.method)).toEqual(["thread/start", READ]);
  });

  // MUTANT: the read ignores the failed start. Its empty answer would clear
  // the pill.
  it("a session that could not start reads nothing and reports 'unknown'", async () => {
    const fake = new FakeCodexTransport();
    fake.bootstrapError = new Error("thread/start refused");
    const { session } = start(fake);
    expect(await session.getSubscriptionUsage()).toEqual({ kind: "unknown" });
    expect(fake.requests.map((r) => r.method)).toEqual(["thread/start"]);
  });
});

// Usage-limit stops, for the resume after the reset (server/limit-resume.ts).
// LIMIT_TEXT is a real Codex stop from an isomux conversation log
// (~/.isomux/logs/agent-1778482355712-dyrp/019ef5d8-4564-7b11-94fa-04facd047c75.jsonl,
// 2026-06-24), where only the text survives. The rest of the payloads follow
// the generated app-server types (ErrorNotification, TurnError,
// RateLimitSnapshot); no raw instance of them was found.
describe("Codex usage-limit stop", () => {
  const LIMIT_TEXT =
    "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Jun 25th, 2026 9:36 AM.";
  // Epoch seconds, as app-server sends them, in the future.
  const FIVE_HOUR_RESET = Math.floor(Date.now() / 1000) + 3 * 3600;
  const WEEK_RESET = FIVE_HOUR_RESET + 4 * 24 * 3600;

  function limits(over: Partial<RateLimitSnapshot> = {}): RateLimitSnapshot {
    return {
      limitId: "codex",
      limitName: null,
      normalModelSlug: null,
      primary: {
        usedPercent: 100,
        windowDurationMins: 300,
        resetsAt: FIVE_HOUR_RESET,
      },
      secondary: {
        usedPercent: 41,
        windowDurationMins: 10080,
        resetsAt: WEEK_RESET,
      },
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      planType: "plus",
      rateLimitReachedType: "rate_limit_reached",
      ...over,
    };
  }

  // The stop as app-server reports it: the error notification, then the
  // failed turn.
  function fireStop(
    fake: FakeCodexTransport,
    codexErrorInfo = "usageLimitExceeded",
  ) {
    const error = {
      message: LIMIT_TEXT,
      codexErrorInfo,
      additionalDetails: null,
      misalignment: null,
    };
    fake.fireNotification("error", {
      error,
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    fake.fireNotification("turn/completed", {
      threadId: FIXTURE_THREAD_ID,
      turn: { id: "turn-1", status: "failed", error },
    });
  }

  const reads = (fake: FakeCodexTransport) =>
    fake.requests.filter((r) => r.method === "account/rateLimits/read").length;

  // The stop replaces Codex's sentence, which names the server's time zone
  // (task 9845e1da): no error event carries it. The first event after the
  // stop's notifications is the stop itself.
  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: reports the reset from the pushed limits, in place of the error, before the turn's end`, async () => {
      const { session, fake, it } = await bootstrapped();
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fireStop(fake, kind);
      expect(await nextEvent(it, "stop")).toEqual({
        kind: "usage_limit_stop",
        resetsAtMs: FIVE_HOUR_RESET * 1000,
      });
      expect(
        expectKind(await nextEvent(it, "turn end"), "turn_completed").status,
      ).toBe("failed");
      expect(reads(fake)).toBe(0);
    });

  // No turn/completed: the watchdog ends the turn on the notification's error.
  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: the turn watchdog ends a silent usage-limited turn with the reset`, async () => {
      const watchdog = retryClock("watchdog");
      const { session, fake, it } = await bootstrapped(undefined, {
        scheduleTurnWatchdog: (delayMs, run) =>
          watchdog.scheduleRetry(delayMs, run),
      });
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fake.fireNotification("error", {
        error: { message: LIMIT_TEXT, codexErrorInfo: kind },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
      });
      await watchdog.runNext();
      expect(await nextEvent(it, "stop")).toEqual({
        kind: "usage_limit_stop",
        resetsAtMs: FIVE_HOUR_RESET * 1000,
      });
      expect(
        expectKind(await nextEvent(it, "turn end"), "turn_completed").status,
      ).toBe("failed");
    });

  it("reads the limits once when the push does not show the stop, and ends the turn after the read", async () => {
    const fake = new FakeCodexTransport();
    fake.holdRateLimitsRead = true;
    const { session, it } = await bootstrapped(fake);
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: limits({
        rateLimitReachedType: null,
        primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: 1 },
      }),
    });
    await session.send("work");
    fireStop(fake);
    await Promise.resolve();
    expect(reads(fake)).toBe(1);
    fake.rateLimitsReadResponse = {
      rateLimits: limits(),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    fake.releaseRateLimitsRead();
    expect(await nextEvent(it, "stop")).toEqual({
      kind: "usage_limit_stop",
      resetsAtMs: FIVE_HOUR_RESET * 1000,
    });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
  });

  it("a pushed reset already past is read again: the stop carries the read's reset", async () => {
    // The cache still shows the 5-hour window that stopped an earlier turn;
    // this turn hit the weekly limit.
    const fake = new FakeCodexTransport();
    const past = Math.floor(Date.now() / 1000) - 60;
    fake.rateLimitsReadResponse = {
      rateLimits: limits({
        primary: {
          usedPercent: 3,
          windowDurationMins: 300,
          resetsAt: FIVE_HOUR_RESET,
        },
        secondary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: WEEK_RESET,
        },
      }),
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
    };
    const { session, it } = await bootstrapped(fake);
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: limits({
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: past },
      }),
    });
    await session.send("work");
    fireStop(fake);
    expect(await nextEvent(it, "stop")).toEqual({
      kind: "usage_limit_stop",
      resetsAtMs: WEEK_RESET * 1000,
    });
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(reads(fake)).toBe(1);
  });

  it("a read that does not answer in time ends the turn with no stop: Codex's sentence is shown, then the turn ends", async () => {
    const clock = retryClock();
    const fake = new FakeCodexTransport();
    fake.holdRateLimitsRead = true;
    const { session, it } = await bootstrapped(fake, {
      scheduleRetry: (delayMs, run) => clock.scheduleRetry(delayMs, run),
    });
    await session.send("work");
    fireStop(fake);
    expect(clock.pending.map((t) => t.delayMs)).toEqual([
      CODEX_LIMIT_RESET_READ_MS,
    ]);
    await clock.runNext();
    expect(expectKind(await nextEvent(it, "error"), "error").message).toBe(
      LIMIT_TEXT,
    );
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
  });

  it("a usage-limited turn the subprocess ends before turn/completed still shows Codex's sentence", async () => {
    const { session, fake, it } = await bootstrapped();
    fake.fireNotification("account/rateLimits/updated", {
      rateLimits: limits(),
    });
    await session.send("work");
    fake.fireNotification("error", {
      error: { message: LIMIT_TEXT, codexErrorInfo: "usageLimitExceeded" },
      willRetry: false,
      threadId: FIXTURE_THREAD_ID,
      turnId: "turn-1",
    });
    fake.fireExit(1);
    expect(expectKind(await nextEvent(it, "error"), "error").message).toBe(
      LIMIT_TEXT,
    );
    expect(
      expectKind(await nextEvent(it, "exit failure"), "turn_completed").status,
    ).toBe("failed");
  });

  it("another failure reports no stop and reads nothing", async () => {
    const { session, fake, it } = await bootstrapped();
    await session.send("work");
    fireStop(fake, "badRequest");
    expectKind(await nextEvent(it, "error"), "error");
    expectKind(await nextEvent(it, "turn end"), "turn_completed");
    expect(reads(fake)).toBe(0);
  });

  // The error notification names the limit and the turn/completed after it
  // does not: the notification alone marks the stop.
  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: the error notification marks the stop when the turn's error names no kind`, async () => {
      const { session, fake, it } = await bootstrapped();
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fake.fireNotification("error", {
        error: { message: LIMIT_TEXT, codexErrorInfo: kind },
        willRetry: false,
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
      });
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: {
          id: "turn-1",
          status: "failed",
          error: { message: LIMIT_TEXT, codexErrorInfo: null },
        },
      });
      expect(await nextEvent(it, "stop")).toEqual({
        kind: "usage_limit_stop",
        resetsAtMs: FIVE_HOUR_RESET * 1000,
      });
    });

  for (const kind of CODEX_LIMIT_KINDS)
    it(`${kind}: the turn's own error alone marks the stop`, async () => {
      const { session, fake, it } = await bootstrapped();
      fake.fireNotification("account/rateLimits/updated", {
        rateLimits: limits(),
      });
      await session.send("work");
      fake.fireNotification("turn/completed", {
        threadId: FIXTURE_THREAD_ID,
        turn: {
          id: "turn-1",
          status: "failed",
          error: { message: LIMIT_TEXT, codexErrorInfo: kind },
        },
      });
      expect((await nextEvent(it, "stop")).kind).toBe("usage_limit_stop");
    });

  describe("codexUsageLimitResetMs", () => {
    it("takes the window at the limit, in epoch ms", () => {
      expect(codexUsageLimitResetMs(limits())).toBe(FIVE_HOUR_RESET * 1000);
    });
    it("waits for the later reset when both windows are at the limit", () => {
      const both = limits({
        secondary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: WEEK_RESET,
        },
      });
      expect(codexUsageLimitResetMs(both)).toBe(WEEK_RESET * 1000);
    });
    it("a reached window limit with no window at 100% takes the fullest window", () => {
      const near = limits({
        primary: {
          usedPercent: 99.6,
          windowDurationMins: 300,
          resetsAt: FIVE_HOUR_RESET,
        },
      });
      expect(codexUsageLimitResetMs(near)).toBe(FIVE_HOUR_RESET * 1000);
    });
    it("a snapshot that names no type counts only with a window at 100%", () => {
      expect(
        codexUsageLimitResetMs(limits({ rateLimitReachedType: null })),
      ).toBe(FIVE_HOUR_RESET * 1000);
      expect(
        codexUsageLimitResetMs(
          limits({
            rateLimitReachedType: null,
            primary: {
              usedPercent: 99,
              windowDurationMins: 300,
              resetsAt: FIVE_HOUR_RESET,
            },
          }),
        ),
      ).toBeNull();
    });
    it("limits that do not end at a window reset give no reset", () => {
      for (const type of [
        "workspace_owner_credits_depleted",
        "workspace_member_credits_depleted",
        "workspace_owner_usage_limit_reached",
        "workspace_member_usage_limit_reached",
      ] as const)
        expect(
          codexUsageLimitResetMs(limits({ rateLimitReachedType: type })),
        ).toBeNull();
      expect(
        codexUsageLimitResetMs(limits({ spendControlReached: true })),
      ).toBeNull();
    });
    it("no snapshot, or no reset time, gives none", () => {
      expect(codexUsageLimitResetMs(null)).toBeNull();
      expect(
        codexUsageLimitResetMs(
          limits({
            primary: {
              usedPercent: 100,
              windowDurationMins: 300,
              resetsAt: null,
            },
            secondary: null,
          }),
        ),
      ).toBeNull();
    });
  });
});
