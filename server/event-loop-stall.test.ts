// The event-loop stall log (task 2ece7247): a check every 100 ms that writes
// one "[event-loop]" line when it runs 200 ms or more late, naming what
// started in the stalled window and what was in flight. The monitor runs on a
// fake clock here; the front-door, turn, session and schedule wiring is in
// server/test-support/event-loop-stall-wiring.test.ts.
//
// The line is a log line, not a protocol: these tests assert the values it
// carries and the two sections the agreed design gives it (what started in
// the window, then what was "in flight"), never its wording.

import { describe, expect, it } from "bun:test";
import {
  createStallMonitor,
  noteLoopActivity,
  routeLabel,
  trackRequest,
  wsTypeLabel,
  type StallMonitorDeps,
} from "./event-loop-stall.ts";

// The wall clock is chosen so the due time of the stall in "the stall line"
// test is 16:00:00.000Z.
const WALL0 = Date.UTC(2026, 11, 7, 16, 0, 0, 0) - 1100;

type DepName = Exclude<keyof StallMonitorDeps, "now">;

function rig() {
  const s = {
    t: 0,
    cpu: { user: 0, system: 0 },
    busy: [] as string[],
    logs: [] as string[],
    rssCalls: 0,
    busyCalls: 0,
    // The dep that throws on every call, if any.
    throwing: null as DepName | null,
  };
  const guard = (name: DepName) => {
    if (s.throwing === name) throw new Error(`${name} failed`);
  };
  const monitor = createStallMonitor(
    {
      now: () => s.t,
      wallNow: () => {
        guard("wallNow");
        return WALL0 + s.t;
      },
      cpuUsage: () => {
        guard("cpuUsage");
        return { ...s.cpu };
      },
      loadAvg: () => {
        guard("loadAvg");
        return 3.21;
      },
      rssBytes: () => {
        s.rssCalls++;
        guard("rssBytes");
        return 1.9e9;
      },
      busyAgents: () => {
        s.busyCalls++;
        guard("busyAgents");
        return s.busy;
      },
      log: (line) => {
        guard("log");
        s.logs.push(line);
      },
    },
    { intervalMs: 100, thresholdMs: 200, minLogGapMs: 60_000 },
  );
  monitor.check();
  // n checks, each on time.
  const onTime = (n = 1) => {
    for (let i = 0; i < n; i++) {
      s.t += 100;
      monitor.check();
    }
  };
  // One check that runs `lag` ms late.
  const stall = (lag: number) => {
    s.t += 100 + lag;
    monitor.check();
  };
  return { s, monitor, onTime, stall };
}

// The line's two sections. "in flight" is the one phrase these tests rely on:
// without a fixed boundary no test can tell a request that started in the
// window from one that was still running.
function sections(line: string): { window: string; inFlight: string } {
  const at = line.indexOf("in flight");
  expect(at).toBeGreaterThan(-1);
  return { window: line.slice(0, at), inFlight: line.slice(at) };
}

describe("createStallMonitor", () => {
  it("logs a check that is 200 ms late, and not one that is 199 ms late", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime(3);
    stall(199);
    expect(s.logs).toHaveLength(0);
    onTime(3);
    stall(200);
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0].startsWith("[event-loop]")).toBe(true);
    expect(s.logs[0]).toMatch(/\b200\b/);
    monitor.stop();
  });

  it("gives the stall, its due time, the process cpu over the window, the load, and what started since the last on-time check, in order", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime(9);
    // Before the last on-time check: not in the window.
    noteLoopActivity("turn", "agent-old claude");
    s.cpu = { user: 5_000_000, system: 1_000_000 };
    onTime(1);
    expect(s.t).toBe(1000);
    noteLoopActivity("session", "agent-new claude new");
    for (let i = 0; i < 3; i++) noteLoopActivity("http", "GET /agents");
    noteLoopActivity("schedule", "job-one scheduled");
    // 389 ms of process cpu in the stalled window.
    s.cpu = { user: 5_300_000, system: 1_089_000 };
    // rss and the busy agents are read only at a stall.
    expect({ rss: s.rssCalls, busy: s.busyCalls }).toEqual({ rss: 0, busy: 0 });
    stall(517);
    expect({ rss: s.rssCalls, busy: s.busyCalls }).toEqual({ rss: 1, busy: 1 });

    expect(s.logs).toHaveLength(1);
    const line = s.logs[0];
    expect(line).toMatch(/\b517\b/);
    expect(line).toMatch(/\b389\b/);
    expect(line).toContain("3.21");
    // When the late check was due: the last on-time check plus the interval.
    expect(line).toContain("2026-12-07T16:00:00.000Z");
    const { window } = sections(line);
    expect(window).not.toContain("agent-old");
    const order = [
      "session agent-new claude new",
      "http GET /agents x3",
      "schedule job-one scheduled",
    ].map((entry) => window.indexOf(entry));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    monitor.stop();
  });

  it("says how many notes the ring could not keep", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime();
    // The ring keeps 256.
    for (let i = 0; i < 333; i++) noteLoopActivity("ws", "flood");
    stall(300);
    expect(s.logs).toHaveLength(1);
    const { window } = sections(s.logs[0]);
    expect(window).toContain("ws flood");
    expect(window).toMatch(/\+77\b/);
    monitor.stop();
  });

  it("names at most 12 groups that started in the window, and counts the rest", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime();
    for (let i = 1; i <= 15; i++)
      noteLoopActivity("timer", `lbl-${String(i).padStart(2, "0")}`);
    stall(300);
    const { window } = sections(s.logs[0]);
    expect(window).toContain("timer lbl-01");
    expect(window).toContain("timer lbl-12");
    expect(window).not.toContain("lbl-13");
    expect(window).toMatch(/\+3\b/);
    monitor.stop();
  });

  it("names the requests in flight, most first, at most 6 groups", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime();
    const ends: (() => void)[] = [];
    try {
      for (let n = 1; n <= 8; n++)
        for (let i = 0; i < n; i++) ends.push(trackRequest(`GET /c${n}`));
      stall(300);
      const { window, inFlight } = sections(s.logs[0]);
      // A tracked request is also noted as started.
      expect(window).toContain("http GET /c8 x8");
      expect(inFlight).toContain("GET /c8 x8");
      expect(inFlight).toContain("GET /c3 x3");
      expect(inFlight).not.toContain("GET /c2");
      expect(inFlight).not.toContain("GET /c1");
    } finally {
      for (const end of ends) end();
    }
    // Ended requests are no longer in flight.
    onTime(601);
    stall(300);
    expect(s.logs).toHaveLength(2);
    expect(sections(s.logs[1]).inFlight).not.toContain("GET /c");
    monitor.stop();
  });

  it("keeps a request in flight until its end runs; a second end changes nothing", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime();
    const first = trackRequest("GET /twice");
    const second = trackRequest("GET /twice");
    try {
      first();
      first();
      stall(300);
      expect(sections(s.logs[0]).inFlight).toContain("GET /twice");
    } finally {
      second();
    }
    onTime(601);
    stall(300);
    expect(s.logs).toHaveLength(2);
    expect(sections(s.logs[1]).inFlight).not.toContain("GET /twice");
    monitor.stop();
  });

  it("names the agents with a running turn and a request that started before the window", () => {
    const { s, monitor, onTime, stall } = rig();
    const old = trackRequest("GET /old");
    try {
      onTime(2);
      s.busy = ["agent-x claude", "agent-y codex"];
      stall(300);
      const { window, inFlight } = sections(s.logs[0]);
      expect(inFlight).toContain("agent-x claude");
      expect(inFlight).toContain("agent-y codex");
      expect(inFlight).toContain("GET /old");
      expect(window).not.toContain("GET /old");
    } finally {
      old();
    }
    monitor.stop();
  });
});

describe("createStallMonitor rate limit", () => {
  it("logs one line per minute, except a stall at least twice the largest logged in that minute; the next line counts what it skipped", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime();
    stall(300);
    expect(s.logs).toHaveLength(1);
    onTime(100);
    // Under 2 x 300: skipped.
    stall(500);
    expect(s.logs).toHaveLength(1);
    onTime(100);
    // Exactly 2 x 300: logged, with the skipped one.
    stall(600);
    expect(s.logs).toHaveLength(2);
    expect(s.logs[1]).toMatch(/\b600\b/);
    expect(s.logs[1]).toMatch(/\+1\b/);
    expect(s.logs[1]).toMatch(/\b500\b/);
    onTime(100);
    // Under 2 x 600: skipped.
    stall(1100);
    expect(s.logs).toHaveLength(2);
    // A minute after the last line, any stall is logged again.
    onTime(600);
    stall(250);
    expect(s.logs).toHaveLength(3);
    expect(s.logs[2]).toMatch(/\b250\b/);
    expect(s.logs[2]).toMatch(/\+1\b/);
    expect(s.logs[2]).toMatch(/\b1100\b/);
    monitor.stop();
  });

  it("measures the twice-as-large bar only against the lines of the last minute", () => {
    const { s, monitor, onTime, stall } = rig();
    onTime();
    stall(1000);
    onTime(610);
    stall(300);
    expect(s.logs).toHaveLength(2);
    onTime(50);
    // 2 x 300 <= 700 < 2 x 1000; the 1000 ms line is over a minute old.
    stall(700);
    expect(s.logs).toHaveLength(3);
    expect(s.logs[2]).toMatch(/\b700\b/);
    monitor.stop();
  });
});

describe("createStallMonitor never throws", () => {
  const deps: DepName[] = [
    "wallNow",
    "cpuUsage",
    "loadAvg",
    "rssBytes",
    "busyAgents",
    "log",
  ];
  for (const dep of deps) {
    it(`keeps working when ${dep} throws`, () => {
      const { s, monitor, onTime, stall } = rig();
      s.throwing = dep;
      // A throw out of check() fails the test here.
      onTime(3);
      stall(300);
      onTime(3);
      const before = s.logs.length;
      s.throwing = null;
      onTime(601);
      stall(300);
      expect(s.logs.length).toBe(before + 1);
      expect(s.logs.at(-1)).toMatch(/\b300\b/);
      monitor.stop();
    });
  }
});

describe("routeLabel", () => {
  const cases: [string, string, string][] = [
    ["GET", "http://127.0.0.1:4000/agents?back=1#top", "GET /agents"],
    ["GET", "http://127.0.0.1:4000/", "GET /"],
    ["GET", "http://h/api/webhooks", "GET /api/webhooks"],
    // An id carries a digit.
    [
      "POST",
      "http://h/api/agents/agent-1779193531305-cbpr/messages",
      "POST /api/agents/:id/messages",
    ],
    // A token of letters only: over 24 characters.
    [
      "GET",
      `http://h/api/files/${"abcdefghijklmnopqrstuvwxy"}`,
      "GET /api/files/:id",
    ],
    // 24 letters is a route segment.
    [
      "GET",
      `http://h/api/files/${"abcdefghijklmnopqrstuvwx"}`,
      "GET /api/files/abcdefghijklmnopqrstuvwx",
    ],
    // Percent-encoding (a newline, a non-ASCII letter) is not a route segment.
    ["GET", "http://h/api/a%0A[event-loop]x/b", "GET /api/:id/b"],
    ["GET", "http://h/api/café", "GET /api/:id"],
    ["GET", "http://h/hooks/ab.cd", "GET /hooks/:id"],
  ];
  for (const [method, url, label] of cases) {
    it(`${method} ${url} -> ${label}`, () => {
      expect(routeLabel(method, url, false)).toBe(label);
    });
  }

  it("keeps at most 5 segments", () => {
    const label = routeLabel("GET", "http://h/a/b/c/d/e/f/g", false);
    expect(label).toContain("GET /a/b/c/d/e");
    expect(label).not.toContain("f");
  });

  it("labels an app-host request without its method or path", () => {
    expect(routeLabel("POST", "http://hello.office.example/secret", true)).toBe(
      "app-host",
    );
  });

  it("never throws, and never passes a line break, on a URL that does not parse", () => {
    for (const url of ["/api/x", "http://a b/x", "", "http://h/x\ny"]) {
      const label = routeLabel("GET", url, false);
      expect({
        url,
        ok: /^GET\b/.test(label) && !/[\r\n]/.test(label),
      }).toEqual({ url, ok: true });
    }
  });
});

describe("wsTypeLabel", () => {
  const cases: [unknown, string][] = [
    ["agent_send", "agent_send"],
    ["ping", "ping"],
    ["a".repeat(40), "a".repeat(40)],
    ["a".repeat(41), "?"],
    ["Agent_Send", "?"],
    ["bad\n[event-loop] stalled", "?"],
    ["", "?"],
    [42, "?"],
    [undefined, "?"],
    [{ type: "ping" }, "?"],
  ];
  for (const [type, label] of cases) {
    it(`${JSON.stringify(type)} -> ${label}`, () => {
      expect(wsTypeLabel(type)).toBe(label);
    });
  }
});
