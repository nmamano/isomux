import { describe, expect, it } from "bun:test";
import { createVendorReach, type VendorReach } from "./vendor-reach.ts";

// Whether an engine vendor's host answers (task 7fb543c9). A launch asks
// before it starts Codex or Claude Code; the answer decides whether the
// engine skips its call to that host. These tests drive the probe with a
// fake fetch and a fake clock for freshness. waitMs and timeoutMs are real
// waits, kept short.

const WAIT_MS = 30;
const TIMEOUT_MS = 150;
const FRESH_MS = 60_000;

type Probe = {
  url: string;
  init: RequestInit;
  answer: (status: number) => void;
  fail: (err: Error) => void;
};

function setup(opts: { freshMs?: number } = {}) {
  const probes: Probe[] = [];
  const clock = { t: 1_000_000 };
  const fetch = (url: string, init: RequestInit): Promise<Response> =>
    new Promise((resolve, reject) => {
      probes.push({
        url,
        init,
        answer: (status) => resolve(new Response(null, { status })),
        fail: reject,
      });
      // A probe with no answer ends only when the reach aborts it.
      init.signal?.addEventListener("abort", () =>
        reject(
          init.signal!.reason ?? new DOMException("aborted", "AbortError"),
        ),
      );
    });
  const reach: VendorReach = createVendorReach({
    fetch,
    now: () => clock.t,
    freshMs: "freshMs" in opts ? opts.freshMs : FRESH_MS,
    waitMs: WAIT_MS,
    timeoutMs: TIMEOUT_MS,
  });
  return { reach, probes, clock };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Lets a settled probe's handlers run.
const settle = () => sleep(5);
const refused = () => new TypeError("fetch failed: connection refused");

describe("vendor reach", () => {
  it("probes only when a launch asks, with a bare HEAD to the host's root", async () => {
    const { reach, probes } = setup();
    expect(probes).toHaveLength(0);
    const pending = reach.reach("chatgpt.com");
    expect(probes).toHaveLength(1);
    const { url, init } = probes[0];
    expect(url).toBe("https://chatgpt.com/");
    expect(init.method).toBe("HEAD");
    expect(init.body ?? null).toBeNull();
    // No credentials and no office data go to the vendor.
    const headers = new Headers(init.headers);
    for (const name of [
      "authorization",
      "proxy-authorization",
      "cookie",
      "x-api-key",
    ])
      expect(headers.has(name)).toBe(false);
    probes[0].answer(403);
    expect(await pending).toBe("answered");
  });

  it("counts any HTTP status as answered", async () => {
    for (const status of [200, 301, 403, 404, 503]) {
      const { reach, probes } = setup();
      const pending = reach.reach("api.anthropic.com");
      probes[0].answer(status);
      expect(await pending).toBe("answered");
    }
  });

  it("counts a network error before the timeout as refused, and remembers it", async () => {
    const { reach, probes } = setup();
    const pending = reach.reach("chatgpt.com");
    probes[0].fail(refused());
    expect(await pending).toBe("refused");
    expect(reach.reachNow("chatgpt.com")).toBe("refused");
    expect(await reach.reach("chatgpt.com")).toBe("refused");
    expect(probes).toHaveLength(1);
  });

  it("gives a launch silent after waitMs, and records silent when the probe times out", async () => {
    const { reach, probes, clock } = setup();
    const started = performance.now();
    expect(await reach.reach("chatgpt.com")).toBe("silent");
    const waited = performance.now() - started;
    // The launch waited for the probe, but not for its whole timeout.
    expect(waited).toBeGreaterThanOrEqual(WAIT_MS - 5);
    expect(waited).toBeLessThan(TIMEOUT_MS);
    expect(probes).toHaveLength(1);
    await sleep(TIMEOUT_MS + 30);
    expect(reach.reachNow("chatgpt.com")).toBe("silent");
    expect(probes).toHaveLength(1);
    // The timed-out probe left a result: once it is stale, a launch starts a
    // new probe. A probe still in flight would block a second one.
    clock.t += FRESH_MS + 1;
    expect(reach.reachNow("chatgpt.com")).toBe("silent");
    expect(probes).toHaveLength(2);
  });

  it("records a probe that answers after the launch stopped waiting", async () => {
    const { reach, probes } = setup();
    expect(await reach.reach("chatgpt.com")).toBe("silent");
    probes[0].answer(200);
    await settle();
    expect(reach.reachNow("chatgpt.com")).toBe("answered");
    expect(await reach.reach("chatgpt.com")).toBe("answered");
    expect(probes).toHaveLength(1);
  });

  it("reachNow with no result: answered at once with one probe in flight, silent once waitMs passed", async () => {
    const { reach, probes, clock } = setup();
    expect(reach.reachNow("api.anthropic.com")).toBe("answered");
    expect(probes).toHaveLength(1);
    expect(reach.reachNow("api.anthropic.com")).toBe("answered");
    expect(probes).toHaveLength(1);
    clock.t += WAIT_MS + 1;
    await sleep(WAIT_MS + 10);
    expect(reach.reachNow("api.anthropic.com")).toBe("silent");
    expect(probes).toHaveLength(1);
    // The answer then replaces the guess.
    probes[0].answer(200);
    await settle();
    expect(reach.reachNow("api.anthropic.com")).toBe("answered");
    expect(probes).toHaveLength(1);
  });

  it("gives concurrent launches one probe and its result", async () => {
    const { reach, probes } = setup();
    const launches = [
      reach.reach("chatgpt.com"),
      reach.reach("chatgpt.com"),
      reach.reach("chatgpt.com"),
    ];
    expect(probes).toHaveLength(1);
    probes[0].fail(refused());
    expect(await Promise.all(launches)).toEqual([
      "refused",
      "refused",
      "refused",
    ]);
  });

  it("uses a fresh result without a probe, and a stale one at once while one refresh runs", async () => {
    const { reach, probes, clock } = setup();
    const first = reach.reach("chatgpt.com");
    probes[0].fail(refused());
    expect(await first).toBe("refused");
    clock.t += FRESH_MS - 1;
    expect(reach.reachNow("chatgpt.com")).toBe("refused");
    expect(probes).toHaveLength(1);
    clock.t += 2;
    // Stale: the old result now, and a refresh in the background.
    expect(reach.reachNow("chatgpt.com")).toBe("refused");
    expect(probes).toHaveLength(2);
    const started = performance.now();
    expect(await reach.reach("chatgpt.com")).toBe("refused");
    expect(performance.now() - started).toBeLessThan(WAIT_MS);
    expect(probes).toHaveLength(2);
    probes[1].answer(200);
    await settle();
    expect(reach.reachNow("chatgpt.com")).toBe("answered");
    expect(probes).toHaveLength(2);
  });

  it("probes and remembers each host apart", async () => {
    const { reach, probes } = setup();
    const a = reach.reach("chatgpt.com");
    const b = reach.reach("api.anthropic.com");
    expect(probes.map((p) => p.url)).toEqual([
      "https://chatgpt.com/",
      "https://api.anthropic.com/",
    ]);
    probes[0].fail(refused());
    probes[1].answer(404);
    expect([await a, await b]).toEqual(["refused", "answered"]);
    expect(reach.reachNow("chatgpt.com")).toBe("refused");
    expect(reach.reachNow("api.anthropic.com")).toBe("answered");
    expect(probes).toHaveLength(2);
  });

  it("probes a host at most every 10 minutes by default", async () => {
    const { reach, probes, clock } = setup({ freshMs: undefined });
    const first = reach.reach("chatgpt.com");
    probes[0].answer(200);
    expect(await first).toBe("answered");
    clock.t += 10 * 60_000 - 1;
    reach.reachNow("chatgpt.com");
    expect(probes).toHaveLength(1);
    clock.t += 2;
    reach.reachNow("chatgpt.com");
    expect(probes).toHaveLength(2);
  });
});
