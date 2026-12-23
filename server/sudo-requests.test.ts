// The sudo request core (task 43a28eed), with a fake runner: what an agent
// may ask and who may answer, that one run per agent goes at a time, what
// closes the ask, the run row a restart needs, what the agent hears, and that
// the password reaches only the runner.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AskClosure, AskEntry } from "../shared/types.ts";
import type { AskHistory } from "./ask-history.ts";
import type { LogMessage } from "../shared/i18n/log-message.ts";
import { createAskStore, type AskChange } from "./asks.ts";
import { createAskFilePersistence } from "./ask-persistence.ts";
import { askShownToOwnerAsOther, askVisibleTo } from "./ask-audience.ts";
import {
  createSudoRequests,
  sudoCwdState,
  SUDO_PASSWORD_MAX,
  SUDO_REQUEST_REASON_MAX,
  SUDO_REQUESTS_OPEN_MAX,
  SUDO_WRONG_PASSWORD_MAX,
  type SudoOutcome,
} from "./sudo-requests.ts";
import type { SudoProbe, SudoRunResult, SudoStart } from "./sudo-runner.ts";
import { createSudoRunStore, type SudoRunStore } from "./sudo-run-store.ts";
import { localAgentFs } from "./agent-host.ts";
import { createNotReadyHost } from "./member-hosts.ts";
import { takePolicyEvents } from "./policy/policy-events.ts";
import {
  plantFactsInvalid as plant,
  restorePlantedPolicies,
} from "./test-support/policy-plant.ts";

const PASSWORD = "Mark3r-pa55word-43a28eed";
const COMMAND = "apt-get install -y jq";
const REASON = "To parse the API output.";
const NOW = 1_780_000_000_000;

const MEMBERS: Record<string, string> = {
  Nil: "u-owner",
  Dana: "u-owner2",
  Alice: "u-alice",
  Eve: "u-eve",
};
// a1 and a3 belong to owners, a2 to a member who is no owner; a4 reads text
// from strangers (below Standard).
const AGENTS: Record<string, { manager: string; cwd: string }> = {
  a1: { manager: "u-owner", cwd: "/work/a1" },
  a2: { manager: "u-alice", cwd: "/work/a2" },
  a3: { manager: "u-owner", cwd: "/work/a3" },
  a4: { manager: "u-owner", cwd: "/work/a4" },
};

type Report = {
  agentId: string;
  requestId: string;
  outcome: SudoOutcome;
  line: LogMessage;
  member: string;
  notice: string | null;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const RESULT: SudoRunResult = {
  exitCode: 0,
  signal: null,
  timedOut: false,
  durationMs: 1234,
  output: "Setting up jq (1.7.1-3) ...\n",
};

const roots: string[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
  // Bun ends the server on a rejection no one handles.
  expect(unhandled).toEqual([]);
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "isomux-sudo-requests-"));
  roots.push(root);
  const asksPath = join(root, "asks.json");
  const runsPath = join(root, "sudo-runs.json");
  const owners = new Set(["u-owner", "u-owner2"]);
  const limited = new Set(["a4"]);
  const audience = {
    isOfficeOwner: (userId: string) => owners.has(userId),
    agentRoomId: (agentId: string) =>
      Object.hasOwn(AGENTS, agentId) ? "r1" : null,
    canSeeRoom: (userId: string) => userId !== "u-eve",
    roomHidden: () => false,
    roomMemberIds: () => [],
  };
  const events: AskChange[] = [];
  const reports: Report[] = [];
  const control = {
    probe: "available" as SudoProbe,
    // What start answers next; by default a run that ends when the test
    // resolves its done.
    next: [] as (() => Promise<SudoStart>)[],
    reportThrows: false,
    removeThrows: false,
    // Task 5cb34bef: a run store whose write or read fails.
    addThrows: false,
    listThrows: false,
    // Task b94dfd25 4b: the agent's cwd on its host, and the agents whose
    // manager has their own OS user.
    cwdState: new Map<string, "ok" | "missing" | "not_ready">(),
    ownOsUser: new Set<string>(),
  };
  const starts: {
    command: string;
    cwd: string;
    password: string;
    ownOsUser: boolean;
  }[] = [];
  const done: ReturnType<typeof deferred<SudoRunResult>>[] = [];
  let probes = 0;
  // Each close the ask store records, with the sudo request it closed.
  const closures: { requestId: string | undefined; closure: AskClosure }[] = [];
  const history = {
    record: (entry: AskEntry, closure: AskClosure) =>
      closures.push({ requestId: entry.sudo?.requestId, closure }),
    recordEvent: () => {},
    has: () => false,
    pageAskId: () => null,
    recordPage: () => {},
  } as unknown as AskHistory;

  function boot() {
    const asks = createAskStore({
      persistence: createAskFilePersistence(asksPath),
      onChange: (change) => events.push(change),
      history,
    });
    const store = createSudoRunStore(runsPath);
    const runs: SudoRunStore = {
      add: (row) => {
        if (control.addThrows) throw new Error("disk full");
        store.add(row);
      },
      remove: (requestId) => {
        if (control.removeThrows) throw new Error("disk full");
        store.remove(requestId);
      },
      list: () => {
        if (control.listThrows) throw new Error("EIO");
        return store.list();
      },
    };
    const requests = createSudoRequests({
      asks,
      audience,
      agentUserId: (agentId) =>
        Object.hasOwn(AGENTS, agentId) ? AGENTS[agentId].manager : undefined,
      agentCwd: (agentId) =>
        Object.hasOwn(AGENTS, agentId) ? AGENTS[agentId].cwd : null,
      cwdState: async (agentId) => control.cwdState.get(agentId) ?? "ok",
      ownOsUser: (agentId) => control.ownOsUser.has(agentId),
      agentLimited: (agentId) => limited.has(agentId),
      isOfficeOwner: (userId) => owners.has(userId),
      memberByName: (name) => {
        const found = Object.keys(MEMBERS).find(
          (m) => m.toLowerCase() === name.toLowerCase(),
        );
        return found ? { id: MEMBERS[found], name: found } : null;
      },
      memberName: (userId) =>
        Object.keys(MEMBERS).find((m) => MEMBERS[m] === userId) ?? null,
      probe: async () => {
        probes++;
        return control.probe;
      },
      start: (opts) => {
        starts.push({
          command: opts.command,
          cwd: opts.cwd,
          password: opts.password,
          ownOsUser: opts.ownOsUser,
        });
        const next = control.next.shift();
        if (next) return next();
        const d = deferred<SudoRunResult>();
        done.push(d);
        return Promise.resolve({ kind: "started", done: d.promise });
      },
      runs,
      report: (agentId, requestId, outcome, line, member, notice) => {
        reports.push({ agentId, requestId, outcome, line, member, notice });
        if (control.reportThrows) throw new Error("agent gone");
      },
      now: () => NOW,
    });
    return { asks, requests, runs: store };
  }
  const first = boot();
  return {
    ...first,
    boot,
    asksPath,
    runsPath,
    owners,
    audience,
    events,
    reports,
    closures,
    control,
    starts,
    done,
    probes: () => probes,
  };
}

type T = ReturnType<typeof setup>;
type Result = {
  ok: boolean;
  status?: number;
  code?: string;
  detail?: Record<string, unknown>;
};
const failure = (r: Result) => (r.ok ? "ok" : `${r.status} ${r.code}`);
const status = (r: Result) => (r.ok ? 200 : r.status);
const outcomes = (t: T) =>
  t.reports.map((r) => [r.agentId, r.outcome, r.member]);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function open(
  t: T,
  agentId = "a1",
  body: Record<string, unknown> = { command: COMMAND, reason: REASON },
): Promise<string> {
  const r = await t.requests.open(agentId, body);
  if (!r.ok) throw new Error(`open refused: ${r.status} ${r.code}`);
  return r.requestId;
}

// `password` absent sends PASSWORD; present (even undefined) sends it as is.
const run = (
  t: T,
  requestId: string,
  opts: { user?: string; agent?: string; password?: unknown } = {},
) =>
  t.requests.run(opts.user ?? "u-owner", opts.agent ?? "a1", requestId, {
    password: "password" in opts ? opts.password : PASSWORD,
  });

const refused =
  (reason = "sudo: 1 incorrect password attempt") =>
  () =>
    Promise.resolve<SudoStart>({ kind: "auth_failed", reason });

describe("the agent's request", () => {
  it("opens an ask for the manager with the command, the agent's cwd and the reason", async () => {
    const t = setup();
    const requestId = await open(t);
    const entries = t.asks.listAll();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      agentId: "a1",
      memberUserId: "u-owner",
      prompt: REASON,
      sudo: { requestId, command: COMMAND, cwd: "/work/a1" },
    });
    // A sudo ask is answered by its form, never by an option or a link.
    expect(entries[0].options).toBeUndefined();
    expect(entries[0].link).toBeUndefined();
    expect(entries[0].secret).toBeUndefined();
  });

  it("goes to another owner the agent names", async () => {
    const t = setup();
    await open(t, "a1", { command: COMMAND, reason: REASON, member: "dana" });
    expect(t.asks.listAll()[0].memberUserId).toBe("u-owner2");
  });

  // A shared ask (task 9461c464) is a plain ask only: the password is one
  // owner's.
  it("goes to one owner: a member list or the whole room is refused", async () => {
    const t = setup();
    const list = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
      member: ["dana"],
    });
    const room = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
      room: true,
    });
    expect([list, room].map(failure)).toEqual([
      "422 invalid_members",
      "422 invalid_members",
    ]);
    expect(t.asks.listAll()).toEqual([]);
  });

  it("only an office owner answers: the box account's password is theirs", async () => {
    const t = setup();
    // The manager of a2 is no owner, and neither is a named member.
    const byManager = await t.requests.open("a2", {
      command: COMMAND,
      reason: REASON,
    });
    const byName = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
      member: "Alice",
    });
    const unknown = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
      member: "Zed",
    });
    expect([byManager, byName, unknown].map(failure)).toEqual([
      "403 member_not_allowed",
      "403 member_not_allowed",
      "422 unknown_member",
    ]);
    expect(t.asks.listAll()).toEqual([]);
  });

  it("an agent below Standard may not ask", async () => {
    const t = setup();
    const r = await t.requests.open("a4", { command: COMMAND, reason: REASON });
    expect(failure(r)).toBe("403 agent_limited");
    expect(t.asks.listAll()).toEqual([]);
  });

  it("refuses a command the card could not show as it runs", async () => {
    const t = setup();
    for (const [command, reason] of [
      ["sudo apt-get update", "leading_sudo"],
      ["apt-get update\nrm -rf /", "forbidden_character"],
      ["echo \u202eevil", "forbidden_character"],
      ["echo a\u200bb", "forbidden_character"],
      ["x".repeat(2001), "too_long"],
      ["", "missing"],
    ] as const) {
      const r = await t.requests.open("a1", { command, reason: REASON });
      expect({
        command,
        result: failure(r),
        reason: r.ok ? null : r.detail?.reason,
      }).toEqual({
        command,
        result: "400 invalid_command",
        reason,
      });
    }
    expect(t.asks.listAll()).toEqual([]);
  });

  it("needs a reason the card can show", async () => {
    const t = setup();
    for (const reason of [
      undefined,
      "",
      "x".repeat(SUDO_REQUEST_REASON_MAX + 1),
    ]) {
      const r = await t.requests.open("a1", { command: COMMAND, reason });
      expect(failure(r)).toBe("400 invalid_reason");
    }
    await open(t, "a1", {
      command: COMMAND,
      reason: "x".repeat(SUDO_REQUEST_REASON_MAX),
    });
  });

  it("is not offered where the account has no sudo, or needs no password", async () => {
    const t = setup();
    t.control.probe = "unavailable";
    const none = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    t.control.probe = "no_password_needed";
    const free = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    expect([none, free].map(failure)).toEqual([
      "409 sudo_unavailable",
      "409 no_password_needed",
    ]);
    expect(t.asks.listAll()).toEqual([]);
  });

  it(`keeps at most ${SUDO_REQUESTS_OPEN_MAX} open requests per agent`, async () => {
    const t = setup();
    for (let i = 0; i < SUDO_REQUESTS_OPEN_MAX; i++) await open(t);
    const over = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    expect(failure(over)).toBe("429 too_many_requests");
    // Another agent's requests are its own.
    await open(t, "a3");
  });

  it("is seen and answered by its member only, not shown to other owners", async () => {
    const t = setup();
    await open(t);
    const [entry] = t.asks.listAll();
    expect(askVisibleTo(entry, "u-owner", t.audience)).toBe(true);
    expect(askVisibleTo(entry, "u-owner2", t.audience)).toBe(false);
    expect(askShownToOwnerAsOther(entry, "u-owner2", t.audience)).toBe(false);
  });

  it("survives a restart as an open ask", async () => {
    const t = setup();
    const requestId = await open(t);
    const again = t.boot();
    expect(again.asks.listAll()[0]?.sudo).toEqual({
      requestId,
      command: COMMAND,
      cwd: "/work/a1",
    });
  });

  it("the asks file drops a sudo ask with a bad shape", async () => {
    const t = setup();
    await open(t);
    const [good] = JSON.parse(readFileSync(t.asksPath, "utf8")) as AskEntry[];
    const bad: [string, Record<string, unknown>][] = [
      ["no command", { ...good, sudo: { ...good.sudo, command: undefined } }],
      ["no cwd", { ...good, sudo: { ...good.sudo, cwd: 7 } }],
      ["no member", { ...good, memberUserId: undefined }],
      ["options", { ...good, options: ["Run", "Decline"] }],
    ];
    for (const [label, entry] of bad) {
      writeFileSync(t.asksPath, JSON.stringify([entry]));
      const { asks } = t.boot();
      let listed: number;
      try {
        listed = asks.listAll().length;
      } catch {
        listed = 0;
      }
      expect({ label, listed }).toEqual({ label, listed: 0 });
    }
  });
});

// Task b94dfd25 4b: the agent's cwd is checked on the agent's host when it
// asks (its manager's own OS user's runner, or the office's files), and an
// agent whose manager has their own OS user always asks: that user has no
// sudo, so "no password needed" on the office's account does not help it.
describe("an agent's cwd and its manager's own OS user", () => {
  it("a cwd that is not there, or a host that is not ready, opens no ask", async () => {
    const t = setup();
    t.control.cwdState.set("a1", "missing");
    t.control.cwdState.set("a3", "not_ready");
    const missing = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    const notReady = await t.requests.open("a3", {
      command: COMMAND,
      reason: REASON,
    });
    expect([missing, notReady].map(failure)).toEqual([
      "422 cwd_not_found",
      "409 member_os_user",
    ]);
    expect(t.asks.listAll()).toEqual([]);
    // The enabling condition: the same agents ask once their cwd is there.
    t.control.cwdState.clear();
    await open(t, "a1");
    await open(t, "a3");
    expect(t.asks.listAll()).toHaveLength(2);
  });

  it("where sudo needs no password, an office agent is told to run it, and an agent of a member with their own OS user asks", async () => {
    const t = setup();
    t.control.probe = "no_password_needed";
    t.control.ownOsUser.add("a3");
    const office = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    expect(failure(office)).toBe("409 no_password_needed");
    const requestId = await open(t, "a3");
    expect(t.asks.listAll().map((e) => [e.agentId, e.sudo?.requestId])).toEqual(
      [["a3", requestId]],
    );
    // Where the office's account has no sudo, no one asks.
    t.control.probe = "unavailable";
    const none = await t.requests.open("a3", {
      command: COMMAND,
      reason: REASON,
    });
    expect(failure(none)).toBe("409 sudo_unavailable");
  });

  it("the run tells the runner whose agent it is, so a member's run gets root's home", async () => {
    const t = setup();
    t.control.ownOsUser.add("a3");
    const office = await open(t, "a1");
    const member = await open(t, "a3");
    expect(failure(await run(t, office))).toBe("ok");
    expect(failure(await run(t, member, { agent: "a3" }))).toBe("ok");
    expect(t.starts.map((s) => [s.cwd, s.ownOsUser])).toEqual([
      ["/work/a1", false],
      ["/work/a3", true],
    ]);
  });
});

describe("sudoCwdState", () => {
  const errno = (code: string) =>
    Object.assign(new Error(code), { code }) as NodeJS.ErrnoException;
  const failing = (err: unknown) => () => Promise.reject(err);

  it("a folder is ok; a file, a missing path or a path the host cannot enter is missing, on either host", async () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-sudo-cwd-"));
    roots.push(root);
    const file = join(root, "file");
    writeFileSync(file, "x");
    const out: Record<string, string> = {};
    for (const memberHost of [false, true]) {
      out[`dir ${memberHost}`] = await sudoCwdState(
        localAgentFs.stat,
        root,
        memberHost,
      );
      out[`file ${memberHost}`] = await sudoCwdState(
        localAgentFs.stat,
        file,
        memberHost,
      );
      out[`gone ${memberHost}`] = await sudoCwdState(
        localAgentFs.stat,
        join(root, "gone"),
        memberHost,
      );
      for (const code of ["ENOENT", "ENOTDIR", "EACCES", "ELOOP"])
        out[`${code} ${memberHost}`] = await sudoCwdState(
          failing(errno(code)),
          root,
          memberHost,
        );
    }
    expect(out).toEqual({
      "dir false": "ok",
      "file false": "missing",
      "gone false": "missing",
      "ENOENT false": "missing",
      "ENOTDIR false": "missing",
      "EACCES false": "missing",
      "ELOOP false": "missing",
      "dir true": "ok",
      "file true": "missing",
      "gone true": "missing",
      "ENOENT true": "missing",
      "ENOTDIR true": "missing",
      "EACCES true": "missing",
      "ELOOP true": "missing",
    });
  });

  it("a member's host that cannot answer is not_ready; the office's own files never are", async () => {
    // The host of a member whose OS user is broken (member-hosts.ts).
    const notReady = createNotReadyHost("u-alice", "no runner");
    const runnerGone = failing(errno("ECONNREFUSED"));
    const noCode = failing(new Error("bad reply"));
    expect([
      await sudoCwdState(notReady.fs.stat, "/home/alice", true),
      await sudoCwdState(runnerGone, "/home/alice", true),
      await sudoCwdState(noCode, "/home/alice", true),
      await sudoCwdState(runnerGone, "/work/a1", false),
      await sudoCwdState(noCode, "/work/a1", false),
    ]).toEqual(["not_ready", "not_ready", "not_ready", "missing", "missing"]);
  });
});

describe("the owner runs it", () => {
  it("starts the command once with the password, closes the ask and keeps a run row", async () => {
    const t = setup();
    const requestId = await open(t);
    const r = await run(t, requestId);
    expect(failure(r)).toBe("ok");
    expect(t.starts).toEqual([
      {
        command: COMMAND,
        cwd: "/work/a1",
        password: PASSWORD,
        ownOsUser: false,
      },
    ]);
    expect(t.asks.listAll()).toEqual([]);
    expect(t.runs.list()).toEqual([
      {
        requestId,
        agentId: "a1",
        command: COMMAND,
        startedAt: NOW,
        memberUserId: "u-owner",
      },
    ]);
    // "started" is a chat line; the agent hears at the end.
    expect(t.reports.map((x) => [x.outcome, x.member, x.notice])).toEqual([
      ["started", "u-owner", null],
    ]);
  });

  it("tells the agent the exit and the output when the run ends, and drops the row", async () => {
    const t = setup();
    const requestId = await open(t);
    await run(t, requestId);
    t.done[0].resolve({
      ...RESULT,
      exitCode: 2,
      output: "E: Unable to locate package",
    });
    await flush();
    expect(outcomes(t)).toEqual([
      ["a1", "started", "u-owner"],
      ["a1", "finished", "u-owner"],
    ]);
    const notice = t.reports[1].notice ?? "";
    expect(notice).toContain("E: Unable to locate package");
    expect(notice).toMatch(/\b2\b/);
    expect(t.reports[1].requestId).toBe(requestId);
    expect(t.runs.list()).toEqual([]);
  });

  it("a timed-out run reads differently from one that ended", async () => {
    const t = setup();
    await run(t, await open(t));
    t.done[0].resolve({
      ...RESULT,
      exitCode: null,
      signal: "SIGTERM",
      timedOut: true,
    });
    await flush();
    await run(t, await open(t));
    t.done[1].resolve({
      ...RESULT,
      exitCode: null,
      signal: "SIGTERM",
      timedOut: false,
    });
    await flush();
    const notices = t.reports
      .filter((x) => x.outcome === "finished")
      .map((x) => x.notice);
    expect(notices).toHaveLength(2);
    expect(notices[0]).not.toBe(notices[1]);
  });

  it("the password is one line of at most SUDO_PASSWORD_MAX characters", async () => {
    const t = setup();
    const requestId = await open(t);
    // sudo -S reads a line per attempt and hands the rest of stdin to the
    // command, which could echo it to the agent.
    for (const password of [
      undefined,
      "",
      7,
      "wrong\nright",
      "pass\rword",
      "pass\0word",
      "x".repeat(SUDO_PASSWORD_MAX + 1),
    ]) {
      const r = await run(t, requestId, { password });
      expect({ password, result: failure(r) }).toEqual({
        password,
        result: "400 invalid_password",
      });
    }
    expect(t.starts).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
    expect(
      failure(
        await run(t, requestId, { password: "x".repeat(SUDO_PASSWORD_MAX) }),
      ),
    ).toBe("ok");
  });

  it("no one but the ask's member runs or declines it", async () => {
    const t = setup();
    const requestId = await open(t);
    const results = [
      await run(t, requestId, { user: "u-owner2" }),
      await run(t, requestId, { user: "u-alice" }),
      await t.requests.run(null, "a1", requestId, { password: PASSWORD }),
      t.requests.decline("u-owner2", "a1", requestId),
    ];
    expect(results.map(status)).toEqual([403, 403, 403, 403]);
    // The request is the agent's: another agent id finds nothing.
    expect(failure(await run(t, requestId, { agent: "a3" }))).toBe(
      "404 not_found",
    );
    expect(failure(await run(t, "no-such-request"))).toBe("404 not_found");
    expect(t.starts).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
  });

  it("an owner who lost the role since the ask opened no longer runs it", async () => {
    const t = setup();
    const requestId = await open(t);
    t.owners.delete("u-owner");
    expect(status(await run(t, requestId))).toBe(403);
    expect(t.starts).toEqual([]);
  });

  it("a room-limited audience does not answer", async () => {
    const t = setup();
    const requestId = await open(t);
    const roomLimited = {
      ...t.audience,
      isOfficeOwner: () => false,
      canSeeRoom: () => false,
    };
    const r = await t.requests.run(
      "u-owner",
      "a1",
      requestId,
      { password: PASSWORD },
      roomLimited,
    );
    expect(status(r)).toBe(403);
    expect(t.starts).toEqual([]);
  });
});

describe("one run per agent", () => {
  it("a second run while sudo checks the password is refused, and start runs once", async () => {
    const t = setup();
    const requestId = await open(t);
    const other = await open(t);
    const auth = deferred<SudoStart>();
    t.control.next.push(() => auth.promise);
    // No await between the calls: the lock is taken before the first await.
    const first = run(t, requestId);
    const same = run(t, requestId, { password: "another-try" });
    const second = run(t, other);
    const decline = t.requests.decline("u-owner", "a1", requestId);
    expect(failure(await same)).toBe("409 run_in_progress");
    expect(failure(await second)).toBe("409 run_in_progress");
    expect(failure(decline)).toBe("409 run_in_progress");
    const d = deferred<SudoRunResult>();
    auth.resolve({ kind: "started", done: d.promise });
    expect(failure(await first)).toBe("ok");
    expect(t.starts).toHaveLength(1);
    // The lock holds until the run ends.
    expect(failure(await run(t, other))).toBe("409 run_in_progress");
    d.resolve(RESULT);
    await flush();
    expect(failure(await run(t, other))).toBe("ok");
  });

  it("another agent's run is not held by it", async () => {
    const t = setup();
    await run(t, await open(t));
    expect(failure(await run(t, await open(t, "a3"), { agent: "a3" }))).toBe(
      "ok",
    );
  });

  it("a run whose done rejects still frees the agent and drops the row", async () => {
    const t = setup();
    await run(t, await open(t));
    t.done[0].reject(new Error("spawn lost"));
    await flush();
    expect(t.runs.list()).toEqual([]);
    // The agent still hears that the run ended, with an unknown result.
    const lost = t.reports.find((x) => x.outcome === "finished");
    expect(lost?.notice).toContain(COMMAND);
    expect(failure(await run(t, await open(t)))).toBe("ok");
  });

  it("a throw in report or in the run store frees the agent and crashes nothing", async () => {
    const t = setup();
    await run(t, await open(t));
    t.control.reportThrows = true;
    t.done[0].resolve(RESULT);
    await flush();
    expect(t.runs.list()).toEqual([]);
    t.control.reportThrows = false;
    expect(failure(await run(t, await open(t)))).toBe("ok");
    t.control.removeThrows = true;
    t.done[1].resolve(RESULT);
    await flush();
    t.control.removeThrows = false;
    // The agent still hears its result.
    expect(t.reports.filter((x) => x.outcome === "finished")).toHaveLength(2);
    expect(failure(await run(t, await open(t)))).toBe("ok");
  });
});

describe("sudo does not start the command", () => {
  it("answers with sudo's reason and the attempts left; the ask stays open and the agent is free", async () => {
    const t = setup();
    const requestId = await open(t);
    t.control.next.push(refused());
    const r = await run(t, requestId, { password: "wrong" });
    expect(failure(r)).toBe("422 not_started");
    expect(r.ok ? null : r.detail).toEqual({
      reason: "sudo: 1 incorrect password attempt",
      attemptsLeft: SUDO_WRONG_PASSWORD_MAX - 1,
    });
    expect(t.asks.listAll()).toHaveLength(1);
    expect(t.runs.list()).toEqual([]);
    expect(t.reports).toEqual([]);
    expect(failure(await run(t, requestId))).toBe("ok");
  });

  it(`closes the ask after ${SUDO_WRONG_PASSWORD_MAX} attempts`, async () => {
    const t = setup();
    const requestId = await open(t);
    const left: unknown[] = [];
    for (let i = 0; i < SUDO_WRONG_PASSWORD_MAX; i++) {
      t.control.next.push(refused());
      const r = await run(t, requestId, { password: `wrong-${i}` });
      expect(failure(r)).toBe("422 not_started");
      left.push(r.ok ? null : r.detail?.attemptsLeft);
    }
    expect(left).toEqual([2, 1, 0]);
    expect(t.asks.listAll()).toEqual([]);
    expect(outcomes(t)).toEqual([["a1", "locked_out", "u-owner"]]);
    expect(failure(await run(t, requestId))).toBe("404 not_found");
  });

  it("a start that throws: 500 run_failed, the ask stays open, no row, the agent is free", async () => {
    const t = setup();
    const requestId = await open(t);
    t.control.next.push(() => Promise.reject(new Error("ENOENT: cwd")));
    const r = await run(t, requestId);
    expect(failure(r)).toBe("500 run_failed");
    expect(t.asks.listAll()).toHaveLength(1);
    expect(t.runs.list()).toEqual([]);
    expect(failure(await run(t, requestId))).toBe("ok");
  });

  it("the run row is on disk before sudo is spawned, and goes at each refusal and at the lock-out (task 5cb34bef)", async () => {
    const t = setup();
    const requestId = await open(t);
    // What a restart while sudo checks the password would find.
    const atSpawn: unknown[] = [];
    const left: unknown[] = [];
    for (let i = 0; i < SUDO_WRONG_PASSWORD_MAX; i++) {
      t.control.next.push(() => {
        atSpawn.push(createSudoRunStore(t.runsPath).list());
        return refused()();
      });
      const r = await run(t, requestId, { password: `wrong-${i}` });
      expect(failure(r)).toBe("422 not_started");
      left.push(createSudoRunStore(t.runsPath).list());
    }
    const row = {
      requestId,
      agentId: "a1",
      command: COMMAND,
      startedAt: NOW,
      memberUserId: "u-owner",
    };
    expect(atSpawn).toEqual([[row], [row], [row]]);
    // The last one is the lock-out: the ask closed.
    expect(left).toEqual([[], [], []]);
    expect(outcomes(t)).toEqual([["a1", "locked_out", "u-owner"]]);
  });

  it("a run row that cannot be written: 500 request_failed, sudo is never spawned, the ask stays open (task 5cb34bef)", async () => {
    const t = setup();
    const requestId = await open(t);
    t.control.addThrows = true;
    const r = await run(t, requestId);
    expect(failure(r)).toBe("500 request_failed");
    expect(t.starts).toEqual([]);
    expect(t.asks.listAll().map((e) => e.sudo?.requestId)).toEqual([requestId]);
    // The agent is free.
    t.control.addThrows = false;
    expect(failure(await run(t, requestId))).toBe("ok");
    expect(t.starts).toHaveLength(1);
  });

  it("run rows that cannot be read: 500 request_failed, sudo is never spawned (task 5cb34bef)", async () => {
    const t = setup();
    const requestId = await open(t);
    t.control.listThrows = true;
    const r = await run(t, requestId);
    t.control.listThrows = false;
    expect(failure(r)).toBe("500 request_failed");
    expect(t.starts).toEqual([]);
    expect(failure(await run(t, requestId))).toBe("ok");
  });
});

describe("the owner declines", () => {
  it("closes the ask and tells the agent; nothing runs", async () => {
    const t = setup();
    const requestId = await open(t);
    expect(failure(t.requests.decline("u-owner", "a1", requestId))).toBe("ok");
    expect(t.asks.listAll()).toEqual([]);
    expect(t.starts).toEqual([]);
    expect(outcomes(t)).toEqual([["a1", "declined", "u-owner"]]);
    expect(t.reports[0].requestId).toBe(requestId);
  });
});

describe("a restart during a run", () => {
  it("tells the agent the result is unknown and drops the row", async () => {
    const t = setup();
    const requestId = await open(t);
    await run(t, requestId);
    t.reports.length = 0;
    // The server stops before done: the next boot finds the row.
    const again = t.boot();
    again.requests.recover();
    expect(outcomes(t)).toEqual([["a1", "restarted", "u-owner"]]);
    expect(t.reports[0].requestId).toBe(requestId);
    expect(t.reports[0].notice).toContain(COMMAND);
    expect(again.runs.list()).toEqual([]);
  });

  it("a report that throws stops neither the boot nor the other rows", async () => {
    const t = setup();
    await run(t, await open(t));
    await run(t, await open(t, "a3"), { agent: "a3" });
    t.reports.length = 0;
    t.control.reportThrows = true;
    const again = t.boot();
    again.requests.recover();
    expect(t.reports.map((x) => x.agentId).sort()).toEqual(["a1", "a3"]);
    expect(again.runs.list()).toEqual([]);
  });
});

// Task 5cb34bef gap startWindow: the server stops after the row is written
// and before it read sudo's answer. The next boot finds the row and the
// request still open.
describe("a stop while sudo checks the password", () => {
  // A Run left in sudo's auth by a stop, and the instance of the next boot.
  async function stoppedInAuth(t: T, requestId: string, user = "u-owner") {
    t.control.next.push(() => new Promise<SudoStart>(() => {}));
    void run(t, requestId, { user });
    await flush();
    expect(t.starts).toHaveLength(1);
    t.reports.length = 0;
    return t.boot();
  }

  it("until the boot's recover, the request is held: Run and Decline are refused and sudo is not spawned again", async () => {
    const t = setup();
    const requestId = await open(t);
    const again = await stoppedInAuth(t, requestId);
    // The enabling state: the request is open and its row is on disk.
    expect(again.asks.listAll().map((e) => e.sudo?.requestId)).toEqual([
      requestId,
    ]);
    expect(again.runs.list().map((row) => row.requestId)).toEqual([requestId]);
    const r = await again.requests.run("u-owner", "a1", requestId, {
      password: PASSWORD,
    });
    expect(failure(r)).toBe("409 run_in_progress");
    expect(failure(again.requests.decline("u-owner", "a1", requestId))).toBe(
      "409 run_in_progress",
    );
    expect(t.starts).toHaveLength(1);
    expect(again.runs.list().map((row) => row.requestId)).toEqual([requestId]);
    expect(again.asks.listAll()).toHaveLength(1);
  });

  it("a row holds only its own request: another request of the agent runs", async () => {
    const t = setup();
    const held = await open(t);
    const other = await open(t);
    const again = await stoppedInAuth(t, held);
    const r = await again.requests.run("u-owner", "a1", other, {
      password: PASSWORD,
    });
    expect(failure(r)).toBe("ok");
    expect(t.starts).toHaveLength(2);
  });

  it("recover closes the open request as ran by the row's member, tells the agent the result is unknown and drops the row", async () => {
    const t = setup();
    // Dana is the member the request names; the agent's manager is Nil.
    const requestId = await open(t, "a1", {
      command: COMMAND,
      reason: REASON,
      member: "Dana",
    });
    const again = await stoppedInAuth(t, requestId, "u-owner2");
    again.requests.recover();
    expect(again.asks.listAll()).toEqual([]);
    expect(
      t.closures
        .filter((c) => c.requestId === requestId)
        .map((c) => [c.closure.outcome, c.closure.byUserId]),
    ).toEqual([["ran", "u-owner2"]]);
    expect(outcomes(t)).toEqual([["a1", "restarted", "u-owner2"]]);
    expect(again.runs.list()).toEqual([]);
    // Nothing is left to run.
    expect(
      failure(
        await again.requests.run("u-owner2", "a1", requestId, {
          password: PASSWORD,
        }),
      ),
    ).toBe("404 not_found");
    expect(t.starts).toHaveLength(1);
  });

  it("recover does not close again a request the run already closed", async () => {
    const t = setup();
    const requestId = await open(t);
    await run(t, requestId);
    const again = t.boot();
    again.requests.recover();
    expect(
      t.closures
        .filter((c) => c.requestId === requestId)
        .map((c) => c.closure.outcome),
    ).toEqual(["ran"]);
    expect(again.runs.list()).toEqual([]);
  });

  it("a close that throws stops neither the report nor the other rows", async () => {
    const t = setup();
    const first = await open(t);
    const second = await open(t, "a3");
    t.control.next.push(() => new Promise<SudoStart>(() => {}));
    t.control.next.push(() => new Promise<SudoStart>(() => {}));
    void run(t, first);
    void run(t, second, { agent: "a3" });
    await flush();
    t.reports.length = 0;
    const again = t.boot();
    const remove = again.asks.remove.bind(again.asks);
    let calls = 0;
    again.asks.remove = (id, close) => {
      calls++;
      if (calls === 1) throw new Error("disk full");
      return remove(id, close);
    };
    again.requests.recover();
    expect(calls).toBe(2);
    expect(t.reports.map((x) => [x.agentId, x.outcome]).sort()).toEqual([
      ["a1", "restarted"],
      ["a3", "restarted"],
    ]);
    expect(again.runs.list()).toEqual([]);
    expect(again.asks.listAll()).toHaveLength(1);
  });
});

// The rows recover() reports are the ones a stop left: a Run started after
// the boot and before recover() is no restart's (task 5cb34bef).
describe("a Run between the boot and recover()", () => {
  it("recover() neither reports nor drops the row of a run started after the boot", async () => {
    const t = setup();
    const cut = await open(t);
    t.control.next.push(() => new Promise<SudoStart>(() => {}));
    void run(t, cut);
    await flush();
    const later = await open(t, "a3");
    const again = t.boot();
    t.reports.length = 0;
    expect(
      failure(
        await again.requests.run("u-owner", "a3", later, {
          password: PASSWORD,
        }),
      ),
    ).toBe("ok");
    again.requests.recover();
    expect(t.reports.map((x) => [x.agentId, x.outcome])).toEqual([
      ["a3", "started"],
      ["a1", "restarted"],
    ]);
    expect(again.runs.list().map((row) => row.requestId)).toEqual([later]);
    // The run still ends as a run.
    t.done.at(-1)!.resolve(RESULT);
    await flush();
    expect(t.reports.map((x) => [x.agentId, x.outcome]).at(-1)).toEqual([
      "a3",
      "finished",
    ]);
    expect(again.runs.list()).toEqual([]);
  });
});

// Where the root side outlives a stop (bun run dev), a sudo that had the
// password can start the command after the boot: the removal of the agent
// waits for recover() too, while a row of the agent is left from the stop
// (Isomux Worker 5's TLC finding, SudoOutlives).
describe("whenAnswered before recover()", () => {
  async function leftInAuth(t: T, requestId: string, agent = "a1") {
    t.control.next.push(() => new Promise<SudoStart>(() => {}));
    void run(t, requestId, { agent });
    await flush();
    t.reports.length = 0;
  }

  it("waits while a row of the agent is left from the stop, and runs once recover() closed its request as ran", async () => {
    const t = setup();
    const requestId = await open(t);
    const other = await open(t);
    await leftInAuth(t, requestId);
    const again = t.boot();
    const seen: { open: (string | undefined)[]; reports: string[] }[] = [];
    again.requests.whenAnswered("a1", () => {
      seen.push({
        open: again.asks.listAll().map((e) => e.sudo?.requestId),
        reports: t.reports.map((x) => x.outcome),
      });
      again.asks.removeAgent("a1");
    });
    expect(seen).toEqual([]);
    again.requests.recover();
    expect(seen).toEqual([{ open: [other], reports: ["restarted"] }]);
    const closed = (id: string) =>
      t.closures
        .filter((c) => c.requestId === id)
        .map((c) => c.closure.outcome);
    expect(closed(requestId)).toEqual(["ran"]);
    expect(closed(other)).toEqual(["agent_removed"]);
  });

  it("a Run of the agent answered before recover(): the removal still waits for recover() when a row of the agent is left", async () => {
    const t = setup();
    const left = await open(t);
    const later = await open(t);
    await leftInAuth(t, left);
    const again = t.boot();
    const auth = deferred<SudoStart>();
    t.control.next.push(() => auth.promise);
    const pending = again.requests.run("u-owner", "a1", later, {
      password: "wrong",
    });
    await flush();
    const seen: (string | undefined)[][] = [];
    again.requests.whenAnswered("a1", () => {
      seen.push(again.asks.listAll().map((e) => e.sudo?.requestId));
      again.asks.removeAgent("a1");
    });
    auth.resolve({ kind: "auth_failed", reason: "sudo: 1 incorrect password" });
    expect(failure(await pending)).toBe("422 not_started");
    // The left request is still open: its sudo may start the command.
    expect(seen).toEqual([]);
    again.requests.recover();
    expect(seen).toEqual([[later]]);
    expect(
      t.closures
        .filter((c) => c.requestId === left)
        .map((c) => c.closure.outcome),
    ).toEqual(["ran"]);
  });

  it("runs at once for an agent with no row left from the stop", async () => {
    const t = setup();
    await leftInAuth(t, await open(t));
    const again = t.boot();
    let calls = 0;
    again.requests.whenAnswered("a3", () => calls++);
    expect(calls).toBe(1);
  });

  it("after recover(), the row of a live run does not hold it", async () => {
    const t = setup();
    await leftInAuth(t, await open(t));
    const again = t.boot();
    again.requests.recover();
    const opened = await again.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    if (!opened.ok) throw new Error("open refused");
    expect(
      failure(
        await again.requests.run("u-owner", "a1", opened.requestId, {
          password: PASSWORD,
        }),
      ),
    ).toBe("ok");
    expect(again.runs.list()).toHaveLength(1);
    let calls = 0;
    again.requests.whenAnswered("a1", () => calls++);
    expect(calls).toBe(1);
  });

  it("a recover() that cannot read the rows still runs the waiting callbacks", async () => {
    const t = setup();
    await leftInAuth(t, await open(t));
    t.control.listThrows = true;
    const saved = console.error;
    console.error = () => {};
    let calls = 0;
    try {
      const again = t.boot();
      again.requests.whenAnswered("a1", () => calls++);
      again.requests.recover();
    } finally {
      console.error = saved;
      t.control.listThrows = false;
    }
    expect(calls).toBe(1);
  });
});

// Task 5cb34bef gap agentRemoved: the agent's removal closes its asks only
// once sudo answered a Run in flight (office-event-fanout.ts calls
// removeAgent through whenAnswered).
describe("whenAnswered", () => {
  it("runs at once when the agent has no Run, and when sudo already started the command", async () => {
    const t = setup();
    let calls = 0;
    t.requests.whenAnswered("a1", () => calls++);
    expect(calls).toBe(1);
    await run(t, await open(t));
    // The command runs (the agent is still busy), but sudo answered.
    expect(failure(await run(t, await open(t)))).toBe("409 run_in_progress");
    t.requests.whenAnswered("a1", () => calls++);
    expect(calls).toBe(2);
  });

  it("another agent's Run does not hold it", async () => {
    const t = setup();
    t.control.next.push(() => new Promise<SudoStart>(() => {}));
    void run(t, await open(t));
    await flush();
    let calls = 0;
    t.requests.whenAnswered("a3", () => calls++);
    expect(calls).toBe(1);
  });

  it("waits while sudo checks the password, and runs once the request closed as ran", async () => {
    const t = setup();
    const requestId = await open(t);
    const other = await open(t);
    const auth = deferred<SudoStart>();
    t.control.next.push(() => auth.promise);
    const pending = run(t, requestId);
    await flush();
    const seen: { open: (string | undefined)[]; reports: string[] }[] = [];
    // What the fan-out does for a removed agent.
    t.requests.whenAnswered("a1", () => {
      seen.push({
        open: t.asks.listAll().map((e) => e.sudo?.requestId),
        reports: t.reports.map((x) => x.outcome),
      });
      t.asks.removeAgent("a1");
    });
    expect(seen).toEqual([]);
    auth.resolve({ kind: "started", done: new Promise(() => {}) });
    expect(failure(await pending)).toBe("ok");
    expect(seen).toEqual([{ open: [other], reports: ["started"] }]);
    const closed = (id: string) =>
      t.closures
        .filter((c) => c.requestId === id)
        .map((c) => c.closure.outcome);
    expect(closed(requestId)).toEqual(["ran"]);
    expect(closed(other)).toEqual(["agent_removed"]);
  });

  it("waits while sudo checks the password, and runs after a refusal, with the request still open", async () => {
    const t = setup();
    const requestId = await open(t);
    const auth = deferred<SudoStart>();
    t.control.next.push(() => auth.promise);
    const pending = run(t, requestId, { password: "wrong" });
    await flush();
    const seen: (string | undefined)[][] = [];
    t.requests.whenAnswered("a1", () => {
      seen.push(t.asks.listAll().map((e) => e.sudo?.requestId));
      t.asks.removeAgent("a1");
    });
    expect(seen).toEqual([]);
    auth.resolve({ kind: "auth_failed", reason: "sudo: 1 incorrect password" });
    expect(failure(await pending)).toBe("422 not_started");
    expect(seen).toEqual([[requestId]]);
    expect(
      t.closures
        .filter((c) => c.requestId === requestId)
        .map((c) => c.closure.outcome),
    ).toEqual(["agent_removed"]);
  });

  it("runs after the lock-out closed the request", async () => {
    const t = setup();
    const requestId = await open(t);
    for (let i = 0; i < SUDO_WRONG_PASSWORD_MAX - 1; i++) {
      t.control.next.push(refused());
      await run(t, requestId, { password: `wrong-${i}` });
    }
    const auth = deferred<SudoStart>();
    t.control.next.push(() => auth.promise);
    const pending = run(t, requestId, { password: "wrong-last" });
    await flush();
    const seen: string[][] = [];
    t.requests.whenAnswered("a1", () =>
      seen.push(t.reports.map((x) => x.outcome)),
    );
    expect(seen).toEqual([]);
    auth.resolve({
      kind: "auth_failed",
      reason: "sudo: 3 incorrect password attempts",
    });
    expect(failure(await pending)).toBe("422 not_started");
    expect(seen).toEqual([["locked_out"]]);
  });

  it("runs after a start that throws", async () => {
    const t = setup();
    const requestId = await open(t);
    const auth = deferred<SudoStart>();
    t.control.next.push(() => auth.promise);
    const pending = run(t, requestId);
    await flush();
    let calls = 0;
    t.requests.whenAnswered("a1", () => calls++);
    expect(calls).toBe(0);
    auth.reject(new Error("spawn failed"));
    expect(failure(await pending)).toBe("500 run_failed");
    expect(calls).toBe(1);
  });

  it("a callback that throws reaches neither the Run's answer nor the next callback, and each runs once", async () => {
    const t = setup();
    const requestId = await open(t);
    const auth = deferred<SudoStart>();
    const ran = deferred<SudoRunResult>();
    t.control.next.push(() => auth.promise);
    const pending = run(t, requestId);
    await flush();
    const calls: string[] = [];
    const errors: unknown[][] = [];
    const saved = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      t.requests.whenAnswered("a1", () => {
        calls.push("first");
        throw new Error("removeAgent failed");
      });
      t.requests.whenAnswered("a1", () => calls.push("second"));
      auth.resolve({ kind: "started", done: ran.promise });
      expect(failure(await pending)).toBe("ok");
    } finally {
      console.error = saved;
    }
    expect(calls).toEqual(["first", "second"]);
    // A later Run of the agent does not run them again.
    ran.resolve(RESULT);
    await flush();
    expect(failure(await run(t, await open(t)))).toBe("ok");
    expect(calls).toEqual(["first", "second"]);
  });
});

describe("the run store", () => {
  it("keeps rows across instances in a file only the account reads", () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-sudo-runs-"));
    roots.push(root);
    const path = join(root, "sudo-runs.json");
    const row = {
      requestId: "q1",
      agentId: "a1",
      command: COMMAND,
      startedAt: NOW,
      memberUserId: "u-owner",
    };
    createSudoRunStore(path).add(row);
    createSudoRunStore(path).add({ ...row, requestId: "q2" });
    expect(
      createSudoRunStore(path)
        .list()
        .map((r) => r.requestId),
    ).toEqual(["q1", "q2"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    createSudoRunStore(path).remove("q1");
    expect(createSudoRunStore(path).list()).toEqual([
      { ...row, requestId: "q2" },
    ]);
  });
});

describe("the password goes to the runner only", () => {
  it("is in no answer, ask, ask event, report, run row or console line", async () => {
    const t = setup();
    const lines: unknown[][] = [];
    const saved = { ...console };
    for (const key of ["log", "error", "warn", "info", "debug"] as const)
      console[key] = (...args: unknown[]) => lines.push(args);
    const results: unknown[] = [];
    try {
      const a = await open(t);
      t.control.next.push(refused());
      results.push(await run(t, a));
      results.push(await run(t, a, { password: `${PASSWORD}\n` }));
      results.push(await run(t, a, { user: "u-owner2" }));
      results.push(await run(t, a));
      const rows = JSON.stringify(t.runs.list());
      t.done[0].resolve(RESULT);
      await flush();
      const b = await open(t);
      t.control.next.push(() => Promise.reject(new Error(`boom ${PASSWORD}`)));
      results.push(await run(t, b));
      results.push(t.requests.decline("u-owner", "a1", b));
      const everything = JSON.stringify({
        results,
        rows,
        events: t.events,
        reports: t.reports,
        asks: readFileSync(t.asksPath, "utf8"),
        lines,
      });
      expect(everything).not.toContain(PASSWORD);
    } finally {
      Object.assign(console, saved);
    }
    // It did reach the runner.
    expect(t.starts.map((s) => s.password)).toContain(PASSWORD);
  });
});

// Task 00d83732 slice 18: the policy core decides who opens and who answers
// (ask.name, ask.see use "sudo"). A failure of the rules is a 500 with its
// code at each site, never a refusal that lies and never an allow.
describe("a failure of the policy core", () => {
  afterEach(restorePlantedPolicies);

  // MUTANT: answerable reads the failure as a refusal (403) or as an allow
  // (the run starts) (each dies on the list).
  it("at the answer: Run and Decline answer 500 with the code; nothing runs and the ask stays open", async () => {
    const t = setup();
    const requestId = await open(t);
    plant("ask-facts-invalid");
    const results = [
      await run(t, requestId),
      t.requests.decline("u-owner", "a1", requestId),
    ];
    expect(results.map(failure)).toEqual([
      "500 policy_facts_invalid",
      "500 policy_facts_invalid",
    ]);
    expect(t.starts).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
    takePolicyEvents();
  });

  // MUTANT: the opener's or the member's decision reads the failure as its
  // refusal (403) or as an allow (an ask opens) (each dies on its line).
  it("at the open: the opener's and the named member's decisions each answer 500 with the code; no ask opens", async () => {
    const t = setup();
    plant("name-facts-invalid", "sudoOpener");
    const opener = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    plant("name-facts-invalid", "sudo");
    const named = await t.requests.open("a1", {
      command: COMMAND,
      reason: REASON,
    });
    expect([failure(opener), failure(named)]).toEqual([
      "500 policy_facts_invalid",
      "500 policy_facts_invalid",
    ]);
    expect(t.asks.listAll()).toEqual([]);
    takePolicyEvents();
  });

  // S1 of the design: the opener's decision stays where agent_limited was,
  // before the body is read. MUTANT: one decision at the member site (a
  // limited agent with a bad body gets the body's 400).
  it("a limited agent with a bad body is still refused as limited first", async () => {
    const t = setup();
    const results = [
      await t.requests.open("a4", { reason: REASON }),
      await t.requests.open("a4", { command: COMMAND }),
      await t.requests.open("a4", {
        command: COMMAND,
        reason: REASON,
        member: "Zed",
      }),
    ];
    expect(results.map(failure)).toEqual([
      "403 agent_limited",
      "403 agent_limited",
      "403 agent_limited",
    ]);
    expect(t.asks.listAll()).toEqual([]);
  });
});
