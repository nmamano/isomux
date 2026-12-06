// Row 14, the schedule limits (task 00d83732 slice 14b): a schedule an
// ordinary agent made runs only while it reaches no more than its maker
// (schedule.limit: scheduleLimitBreach, scheduleLimitBreachFor), and an agent
// below Standard makes none, and an agent makes one only in its own room
// (schedule.maker: scheduleAccessRefusal and the room arm of cron.ts
// ownScheduleMaker). Cedar decides (rules/schedule.cedar) on finite facts:
// the two reaches as Longs (one TS function each, D1), the host, and the
// folder geometry, called as it is. No shadow (Isomux PM's ruling on 14), so
// this grid is the check.
//
// The oracle is the TS as it decided before the switch, frozen in
// server/test-support/schedules-frozen.ts. The modes are the product of
// every engine, permission mode and sandbox (D2: a new one fails the type
// check below), for the maker and for the job; the folders run on a real
// temp tree with symlinks; the host check runs with a member registry that
// puts two members on other hosts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  AgentBackendType,
  ClaudePermissionMode,
  CodexApprovalPolicy,
  CodexSandboxMode,
  CronjobTarget,
} from "../../shared/types.ts";
import {
  folderInsideFor,
  SCHEDULE_ROOM_REFUSAL,
  scheduleAccessRefusal,
  scheduleAccessText,
  scheduleExceedsAgent,
  scheduleLimitBreach,
  scheduleLimitBreachFor,
  scheduleMakerAnswer,
  type ScheduleLimitAgent,
  type ScheduleLimitJob,
} from "../cron-agent-limits.ts";
import {
  memberOsUsersPath,
  reloadMemberOsUsers,
  sameAgentHost,
} from "../member-os-users.ts";
import {
  frozenOwnScheduleMakerRefusal,
  frozenScheduleAccessRefusal,
  frozenScheduleExceedsAgent,
  frozenScheduleLimitBreach,
  frozenScheduleLimitBreachFor,
} from "../test-support/schedules-frozen.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import { isPolicyFailure } from "./schedules.ts";

type ScheduleReq = Extract<
  PolicyRequest,
  { action: "schedule.limit" | "schedule.maker" }
>;

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

let planted = false;
afterEach(() => {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
});

// ------------------------------------------------------------ the modes

// D2: every value of each mode type. A new value fails the type check here,
// so the grid grows with it.
const ENGINES = ["claude", "codex", "opencode"] as const;
const CLAUDE_MODES = [
  "default",
  "acceptEdits",
  "bypassPermissions",
  "auto",
] as const;
const CODEX_MODES = ["untrusted", "on-request", "on-failure", "never"] as const;
const SANDBOXES = [
  "read-only",
  "workspace-write",
  "danger-full-access",
] as const;
type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _engines: Exactly<(typeof ENGINES)[number], AgentBackendType> = true;
const _claude: Exactly<(typeof CLAUDE_MODES)[number], ClaudePermissionMode> =
  true;
const _codex: Exactly<(typeof CODEX_MODES)[number], CodexApprovalPolicy> = true;
const _sandboxes: Exactly<(typeof SANDBOXES)[number], CodexSandboxMode> = true;
void [_engines, _claude, _codex, _sandboxes];

const PERMISSION_MODES = [...CLAUDE_MODES, ...CODEX_MODES];
// No stored sandbox runs as the default one.
const SANDBOX_CHOICES: (CodexSandboxMode | undefined)[] = [
  undefined,
  ...SANDBOXES,
];
// The stops that decide: none stored, below Standard, Standard, Privileged.
const MAKER_STOPS: (AgentAccess | undefined)[] = [
  undefined,
  "office",
  "standard",
  "privileged",
];

// ------------------------------------------------------------ the tree

const T = realpathSync(mkdtempSync(join(tmpdir(), "schedules-grid-")));
afterAll(() => rmSync(T, { recursive: true, force: true }));
const AGENT_DIR = join(T, "agent");
const OTHER = join(T, "other");
const AGENT_LINK = join(T, "agent-link"); // -> AGENT_DIR
mkdirSync(join(AGENT_DIR, "sub"), { recursive: true });
mkdirSync(OTHER, { recursive: true });
symlinkSync(OTHER, join(AGENT_DIR, "link-out"));
symlinkSync(AGENT_DIR, AGENT_LINK);

// [job folder, agent folder]: inside, the same, outside, a symlink inside
// that points out, a folder that does not exist, and an agent folder named
// by a symlink.
const FOLDER_PAIRS: [string, string, string][] = [
  ["inside", join(AGENT_DIR, "sub"), AGENT_DIR],
  ["same", AGENT_DIR, AGENT_DIR],
  ["outside", OTHER, AGENT_DIR],
  ["symlink out", join(AGENT_DIR, "link-out"), AGENT_DIR],
  ["missing", join(AGENT_DIR, "missing"), AGENT_DIR],
  ["agent by symlink", join(AGENT_DIR, "sub"), AGENT_LINK],
];

const TARGET: CronjobTarget = { kind: "agent", agentId: "target" };
// What a job runs: a session in its folder; a command; a message to an
// agent (no folder); a command with a target (still its folder).
const JOB_KINDS: { name: string; target?: CronjobTarget; command?: string }[] =
  [
    { name: "session" },
    { name: "command", command: "echo hi" },
    { name: "message", target: TARGET },
    { name: "command+target", target: TARGET, command: "echo hi" },
  ];

function makers(cwd = AGENT_DIR): ScheduleLimitAgent[] {
  const out: ScheduleLimitAgent[] = [];
  for (const access of MAKER_STOPS)
    for (const agentType of ENGINES)
      for (const permissionMode of PERMISSION_MODES)
        for (const codexSandbox of SANDBOX_CHOICES)
          out.push({
            agentType,
            permissionMode,
            cwd,
            ...(access === undefined ? {} : { access }),
            ...(codexSandbox === undefined ? {} : { codexSandbox }),
          } as ScheduleLimitAgent);
  return out;
}

function jobs(
  cwd = join(AGENT_DIR, "sub"),
): (ScheduleLimitJob & { kind: string })[] {
  const out: (ScheduleLimitJob & { kind: string })[] = [];
  for (const kind of JOB_KINDS)
    for (const agentType of ENGINES)
      for (const codexSandbox of SANDBOX_CHOICES)
        out.push({
          kind: kind.name,
          agentType,
          cwd,
          ...(kind.target ? { target: kind.target } : {}),
          ...(kind.command !== undefined ? { command: kind.command } : {}),
          ...(codexSandbox === undefined ? {} : { codexSandbox }),
        } as ScheduleLimitJob & { kind: string });
  return out;
}

const label = (a: ScheduleLimitAgent, j: ScheduleLimitJob & { kind: string }) =>
  `maker ${a.access ?? "-"} ${a.agentType} ${a.permissionMode} ${a.codexSandbox ?? "-"} / job ${j.kind} ${j.agentType} ${j.codexSandbox ?? "-"}`;

const show = (v: unknown) =>
  isPolicyFailure(v) ? `failure ${v.failure}` : String(v);

// The requests Cedar sees during `fn`.
function seen<T>(fn: () => T): { value: T; requests: ScheduleReq[] } {
  const requests: ScheduleReq[] = [];
  const off = onDecision((req) => {
    if (req.action === "schedule.limit" || req.action === "schedule.maker")
      requests.push(req as ScheduleReq);
  });
  try {
    return { value: fn(), requests };
  } finally {
    off();
  }
}

function reach(req: ScheduleReq, reached: Set<string>) {
  for (const [k, v] of Object.entries(req.principal))
    reached.add(`principal.${k}=${String(v)}`);
  for (const [k, v] of Object.entries(req.resource))
    reached.add(`resource.${k}=${String(v)}`);
}

// ------------------------------------------------------------ schedule.limit

describe("schedule.limit: the Cedar rules", () => {
  // MUTANT: in the rules, drop the stop, mode, host or folder condition, or
  // compare the reaches the wrong way; in the loader, compute a reach of its
  // own; in the map, reorder access, mode and folder (each dies on the list).
  test("answer as the frozen scheduleLimitBreach on every mode of maker and job, text included", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const answers = new Set<string>();
    for (const agent of makers())
      for (const job of jobs()) {
        const ts = frozenScheduleLimitBreach(job, agent);
        const { value: live, requests } = seen(() =>
          scheduleLimitBreach(job, agent),
        );
        for (const r of requests) reach(r, reached);
        answers.add(String(ts));
        if (live !== ts)
          wrong.push(
            `${label(agent, job)}: frozen ${String(ts)}, live ${show(live)}`,
          );
      }
    // The texts, on one maker per breach (they read only the breach and the
    // job's engine).
    for (const agent of makers().filter(
      (a) => a.agentType === "codex" && a.permissionMode === "never",
    ))
      for (const job of jobs()) {
        const ts = frozenScheduleExceedsAgent(job, agent);
        const live = scheduleExceedsAgent(job, agent);
        if (live !== ts)
          wrong.push(
            `text ${label(agent, job)}: frozen ${String(ts)}, live ${show(live)}`,
          );
      }
    expect([...answers].sort()).toEqual(["access", "mode", "null"]);
    // Each reach, and each boolean both ways (the folder and host ones that
    // need a folder outside are in the folder grid).
    expect(
      [...reached]
        .filter((k) =>
          /Reach=|belowStandard|runsInFolder|isCommand|roomGiven|sameRoom/.test(
            k,
          ),
        )
        .sort(),
    ).toEqual(
      [
        "principal.agentReach=0",
        "principal.agentReach=1",
        "principal.agentReach=2",
        "principal.agentReach=3",
        "principal.belowStandard=false",
        "principal.belowStandard=true",
        "resource.isCommand=false",
        "resource.isCommand=true",
        "resource.jobReach=1",
        "resource.jobReach=2",
        "resource.jobReach=3",
        "resource.roomGiven=false",
        "resource.runsInFolder=false",
        "resource.runsInFolder=true",
        "resource.sameRoom=false",
      ].sort(),
    );
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  }, 20_000);

  // MUTANT: a loader that reads the folder with the job's path as written,
  // or that skips the folder check (dies on the list).
  test("answer as the frozen breach on every folder, sync and on the host", async () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    // A maker at each reach, and jobs at each reach under it.
    const modes: Pick<
      ScheduleLimitAgent,
      "agentType" | "permissionMode" | "codexSandbox"
    >[] = [
      { agentType: "claude", permissionMode: "bypassPermissions" },
      {
        agentType: "codex",
        permissionMode: "never",
        codexSandbox: "workspace-write",
      },
      {
        agentType: "codex",
        permissionMode: "never",
        codexSandbox: "read-only",
      },
    ];
    for (const [name, jobCwd, agentCwd] of FOLDER_PAIRS)
      for (const mode of modes)
        for (const job of jobs(jobCwd)) {
          const agent = { ...mode, cwd: agentCwd } as ScheduleLimitAgent;
          const ts = frozenScheduleLimitBreach(job, agent);
          const { value: live, requests } = seen(() =>
            scheduleLimitBreach(job, agent),
          );
          for (const r of requests) reach(r, reached);
          const tsFor = await frozenScheduleLimitBreachFor(
            job,
            agent,
            null,
            null,
            sameAgentHost,
            folderInsideFor,
          );
          const liveFor = await scheduleLimitBreachFor(job, agent, null, null);
          if (live !== ts || liveFor !== tsFor)
            wrong.push(
              `${name} / ${label(agent, job)}: frozen ${String(ts)} ${String(tsFor)}, live ${show(live)} ${show(liveFor)}`,
            );
        }
    expect(
      [...reached].filter((k) => /sameHost|folderInside/.test(k)).sort(),
    ).toEqual([
      "resource.folderInside=false",
      "resource.folderInside=true",
      "resource.sameHost=false",
      "resource.sameHost=true",
    ]);
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // A job of a member on another host than its maker: "folder", and the
  // folder is not read. The registry is broken, so every member id is its
  // own host (member-os-users.ts). MUTANT: the host check dropped (dies:
  // the folder inside allows it).
  test("a job on another host than its maker is refused, as the frozen breach", async () => {
    const path = memberOsUsersPath();
    expect(existsSync(path)).toBe(false);
    writeFileSync(path, "{ not json");
    reloadMemberOsUsers();
    try {
      expect(sameAgentHost("alice", "bob")).toBe(false);
      const agent = {
        agentType: "claude",
        permissionMode: "bypassPermissions",
        cwd: AGENT_DIR,
      } as ScheduleLimitAgent;
      const job = jobs()[0];
      const tsFor = await frozenScheduleLimitBreachFor(
        job,
        agent,
        "alice",
        "bob",
        sameAgentHost,
        folderInsideFor,
      );
      const requests: ScheduleReq[] = [];
      const off = onDecision((req) => {
        if (req.action === "schedule.limit") requests.push(req as ScheduleReq);
      });
      let liveFor: unknown;
      try {
        liveFor = await scheduleLimitBreachFor(job, agent, "alice", "bob");
      } finally {
        off();
      }
      expect([tsFor, liveFor]).toEqual(["folder", "folder"]);
      expect(
        requests.map((r) => [r.resource.sameHost, r.resource.folderInside]),
      ).toEqual([[false, false]]);
      // Enabling condition: on one host the same job is within.
      expect(await scheduleLimitBreachFor(job, agent, null, null)).toBeNull();
    } finally {
      rmSync(path, { force: true });
      reloadMemberOsUsers();
    }
    takePolicyEvents();
  });

  // The reaches are the TS functions' (D1): the facts match the frozen
  // copy's reach for every mode. MUTANT: a loader that maps a mode on its
  // own (dies on the list).
  test("the reach facts are the TS reaches", () => {
    const wrong: string[] = [];
    for (const agent of makers().filter((a) => a.access === "standard"))
      for (const job of jobs()) {
        const { requests } = seen(() => scheduleLimitBreach(job, agent));
        for (const r of requests) {
          // The frozen breach says "mode" exactly when the job reaches more.
          const frozenMode = frozenScheduleLimitBreach(job, agent) === "mode";
          const factMode =
            r.resource.runsInFolder &&
            r.resource.jobReach > r.principal.agentReach;
          if (frozenMode !== factMode)
            wrong.push(
              `${label(agent, job)}: frozen mode ${frozenMode}, facts ${r.principal.agentReach} < ${r.resource.jobReach}`,
            );
        }
        if (requests.length !== 1)
          wrong.push(`${label(agent, job)}: ${requests.length} decisions`);
      }
    expect(wrong).toEqual([]);
  }, 20_000);

  // The loader reads no host or folder for a maker below Standard or a job
  // that reaches more than its maker (lookup economy), so the grids never
  // send Cedar such a job with the host and folder true. The access and
  // reach terms decide those cells: called directly. MUTANT: drop the reach
  // comparison from schedule-limit, or keep the access term only for a job
  // in no folder (each dies here; the grids stay green).
  test("a job of a maker below Standard, or that reaches more than its maker, is denied on its host and inside its folder", () => {
    const req = (
      below: boolean,
      agentReach: number,
      jobReach: number,
    ): ScheduleReq => ({
      action: "schedule.limit",
      principal: { belowStandard: below, agentReach },
      resource: {
        runsInFolder: true,
        isCommand: false,
        jobReach,
        sameHost: true,
        folderInside: true,
        roomGiven: false,
        sameRoom: false,
      },
      context: {},
    });
    // Within its maker's reach the same job runs (the enabling condition);
    // above it, a refusal ("forbidden"), never a facts failure.
    const live: string[] = [];
    const expected: string[] = [];
    for (const below of [false, true])
      for (let a = 0; a <= 3; a++)
        for (let j = 0; j <= 3; j++) {
          const d = decide(req(below, a, j));
          const cell = `${below ? "below " : ""}${a}/${j}`;
          live.push(`${cell}: ${d.allow ? "allow" : d.code}`);
          expected.push(`${cell}: ${!below && j <= a ? "allow" : "forbidden"}`);
        }
    expect(live).toEqual(expected);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ schedule.maker

describe("schedule.maker: the Cedar rules", () => {
  // MUTANT: in the rules, drop the stop or the room condition; in the map,
  // give the access text before the room text (each dies on the list).
  test("answer as the frozen ownScheduleMaker arms and scheduleAccessRefusal", () => {
    const wrong: string[] = [];
    const reached = new Set<string>();
    const text = (a: ReturnType<typeof scheduleMakerAnswer>) =>
      a === "room"
        ? SCHEDULE_ROOM_REFUSAL
        : a === "access"
          ? scheduleAccessText()
          : a;
    for (const access of [
      undefined,
      "chat",
      "office",
      "folder",
      "web",
      "standard",
      "privileged",
    ] as const)
      for (const roomId of [undefined, "", "r1", "r2"]) {
        const limits = {
          roomId: "r1",
          ...(access === undefined ? {} : { access }),
        };
        const ts = frozenOwnScheduleMakerRefusal(limits, roomId);
        const { value: live, requests } = seen(() =>
          scheduleMakerAnswer(limits, roomId),
        );
        for (const r of requests) reach(r, reached);
        if (text(live) !== ts)
          wrong.push(
            `${access ?? "-"} / ${String(roomId)}: frozen ${String(ts)}, live ${show(live)}`,
          );
        const tsAccess = frozenScheduleAccessRefusal(limits);
        const liveAccess = scheduleAccessRefusal(limits);
        if (liveAccess !== tsAccess)
          wrong.push(
            `access ${access ?? "-"}: frozen ${String(tsAccess)}, live ${show(liveAccess)}`,
          );
      }
    expect(
      [...reached]
        .filter((k) => /belowStandard|roomGiven|sameRoom/.test(k))
        .sort(),
    ).toEqual([
      "principal.belowStandard=false",
      "principal.belowStandard=true",
      "resource.roomGiven=false",
      "resource.roomGiven=true",
      "resource.sameRoom=false",
      "resource.sameRoom=true",
    ]);
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------------------ facts-invalid

describe("schedule.*: the facts no schedule or maker has", () => {
  const limit = (): ScheduleReq => ({
    action: "schedule.limit",
    principal: { belowStandard: false, agentReach: 3 },
    resource: {
      runsInFolder: true,
      isCommand: false,
      jobReach: 2,
      sameHost: true,
      folderInside: true,
      roomGiven: false,
      sameRoom: false,
    },
    context: {},
  });
  const maker = (): ScheduleReq => ({
    action: "schedule.maker",
    principal: { belowStandard: false, agentReach: 0 },
    resource: {
      runsInFolder: false,
      isCommand: false,
      jobReach: 0,
      sameHost: false,
      folderInside: false,
      roomGiven: true,
      sameRoom: true,
    },
    context: {},
  });
  // Each row spoils one condition only: the request before it is valid.
  const ROWS: [string, () => ScheduleReq, (r: ScheduleReq) => void][] = [
    ["an agent reach below 0", limit, (r) => (r.principal.agentReach = -1)],
    ["an agent reach above 3", limit, (r) => (r.principal.agentReach = 4)],
    ["a job reach below 0", limit, (r) => (r.resource.jobReach = -1)],
    ["a job reach above 3", limit, (r) => (r.resource.jobReach = 4)],
    [
      "a command that reaches less than 3",
      limit,
      (r) => (r.resource.isCommand = true),
    ],
    [
      "a command in no folder",
      limit,
      (r) => {
        r.resource.isCommand = true;
        r.resource.jobReach = 3;
        r.resource.runsInFolder = false;
        r.resource.sameHost = false;
        r.resource.folderInside = false;
      },
    ],
    [
      "a host read for a job in no folder",
      limit,
      (r) => {
        r.resource.runsInFolder = false;
        r.resource.folderInside = false;
      },
    ],
    [
      "a folder read for a job in no folder",
      limit,
      (r) => {
        r.resource.runsInFolder = false;
        r.resource.sameHost = false;
      },
    ],
    [
      "a folder read on another host",
      limit,
      (r) => (r.resource.sameHost = false),
    ],
    ["a room on schedule.limit", limit, (r) => (r.resource.roomGiven = true)],
    [
      "the same room with no room given",
      maker,
      (r) => (r.resource.roomGiven = false),
    ],
    ["a reach on schedule.maker", maker, (r) => (r.principal.agentReach = 1)],
    [
      "a folder on schedule.maker",
      maker,
      (r) => (r.resource.runsInFolder = true),
    ],
    [
      "a command on schedule.maker",
      maker,
      (r) => {
        r.resource.isCommand = true;
        r.resource.jobReach = 3;
        r.resource.runsInFolder = true;
      },
    ],
    ["a job reach on schedule.maker", maker, (r) => (r.resource.jobReach = 1)],
  ];
  // MUTANT: drop one condition of schedule-facts-invalid (dies on its row).
  test.each(ROWS)(
    "%s: a deny with policy_facts_invalid, recorded as its own kind",
    (_name, make, spoil) => {
      const req = make();
      const before = decide(req);
      expect(before.allow || before.code !== POLICY_FACTS_INVALID).toBe(true);
      takePolicyEvents();
      const spoiled = structuredClone(req);
      spoil(spoiled);
      const d = decide(spoiled);
      expect([d.allow, d.allow ? null : d.code]).toEqual([
        false,
        POLICY_FACTS_INVALID,
      ]);
      expect(takePolicyEvents().map((e) => [String(e.kind), e.action])).toEqual(
        [["facts-invalid", req.action]],
      );
    },
  );
});

// ------------------------------------------------------------ the proofs

describe("schedule.*: the proofs", () => {
  test("every schedule action has a property that must hold, and its file exists", () => {
    const missing: string[] = [];
    for (const action of ["schedule.limit", "schedule.maker"] as const) {
      const checks = PROPERTY_CHECKS.filter(
        (c) => c.action === action && c.expect === "holds",
      );
      if (checks.length === 0) missing.push(`${action}: no property`);
      for (const c of checks)
        if (!existsSync(join(import.meta.dir, "properties", c.property)))
          missing.push(`${action}: ${c.property} missing`);
    }
    expect(missing).toEqual([]);
  });
});

// ------------------------------------------------------------ the map

const SCHEDULE_RULES_ID = '@id("schedule-facts-invalid")';
const within = {
  agentType: "claude",
  permissionMode: "bypassPermissions",
  cwd: AGENT_DIR,
} as ScheduleLimitAgent;
const below = { ...within, access: "office" } as ScheduleLimitAgent;
const sessionJob = {
  agentType: "claude",
  cwd: join(AGENT_DIR, "sub"),
} as ScheduleLimitJob;

describe("schedule.*: the map only names a deny", () => {
  // MUTANT: a map that refuses on a fact after Cedar allowed.
  test("Cedar's allow is the answer, whatever the facts", () => {
    expect([
      scheduleLimitBreach(sessionJob, below),
      scheduleMakerAnswer(below, "r2"),
    ]).toEqual(["access", "room"]);
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("test-schedule-allow-all")\npermit (principal, action in [Action::"schedule.limit", Action::"schedule.maker"], resource);\n`,
    );
    // The shipped rules have no forbid but facts-invalid, so a permit-all
    // allows every valid request.
    expect([
      scheduleLimitBreach(sessionJob, below),
      scheduleMakerAnswer(below, "r2"),
    ]).toEqual([null, null]);
    takePolicyEvents();
  });

  // MUTANT: a map that answers null when no fact names the deny.
  test("a deny no fact names is a refusal", () => {
    expect([
      scheduleLimitBreach(sessionJob, within),
      scheduleMakerAnswer(within),
    ]).toEqual([null, null]);
    planted = true;
    setCedarPoliciesForTest(
      `${shippedPolicyText()}\n@id("test-schedule-deny-all")\nforbid (principal, action in [Action::"schedule.limit", Action::"schedule.maker"], resource);\n`,
    );
    const answers = [
      scheduleLimitBreach(sessionJob, within),
      scheduleMakerAnswer(within),
    ];
    expect(answers.map((a) => typeof a === "string")).toEqual([true, true]);
    takePolicyEvents();
  });
});

// ------------------------------------------------------------ failures

describe("schedule.*: a failure of the policy core", () => {
  const answers = async () => [
    scheduleLimitBreach(sessionJob, within),
    scheduleLimitBreach(sessionJob, below),
    await scheduleLimitBreachFor(sessionJob, within, null, null),
    scheduleExceedsAgent(sessionJob, below),
    scheduleMakerAnswer({ ...within, roomId: "r1" }, "r1"),
    scheduleMakerAnswer(below),
    scheduleAccessRefusal(within),
    scheduleAccessRefusal(below),
  ];
  const kinds = (xs: unknown[]) =>
    xs.map((x) =>
      isPolicyFailure(x) ? x.failure : x === null ? "allow" : "refuse",
    );

  // MUTANT: an answer that reads a failed decision as an allow or as a
  // breach (dies on the list).
  test("no rules loaded: every decision is a failure", async () => {
    expect(kinds(await answers())).toEqual([
      "allow",
      "refuse",
      "allow",
      "refuse",
      "allow",
      "refuse",
      "allow",
      "refuse",
    ]);
    unloadCedarPoliciesForTest();
    planted = true;
    expect(kinds(await answers())).toEqual(Array(8).fill(POLICY_ENGINE_ERROR));
    takePolicyEvents();
  });

  test("facts-invalid: every decision is a failure with its code", async () => {
    const text = shippedPolicyText();
    const at = text.indexOf(SCHEDULE_RULES_ID);
    const unless = text.indexOf("unless {", at);
    expect([at > 0, unless > at]).toEqual([true, true]);
    planted = true;
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    expect(kinds(await answers())).toEqual(Array(8).fill(POLICY_FACTS_INVALID));
    expect(
      takePolicyEvents().filter((e) => String(e.kind) !== "facts-invalid"),
    ).toEqual([]);
  });
});
