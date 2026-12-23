// Phase 2.1 - Identity & capabilities: the token store + capability sets.
//
// TDD red-green for NEW code (not characterization). Asserts the contract from
// the API spec (generic-runtime-refactor.md → "Identities and capabilities"):
// three capability scopes, an in-memory token store that mints/rotates/revokes
// and resolves a raw bearer to an Identity, and the stateless auth helpers
// (readBearerToken, identityFromSession). Zero LLM, no server, no FS.
//
// Rotation and revocation through the agent lifecycle are owned by
// identity-lifecycle.test.ts, and run tokens by
// cronjob-manager-resume.di.test.ts.

import { describe, it, expect, afterEach } from "bun:test";
import {
  identityHasCapability,
  readBearerToken,
  type Capability,
} from "../identity/index.ts";
import {
  mintAgentToken,
  mintRunToken,
  revokeAgentToken,
  revokeRunToken,
  revokedTokenHolder,
  resolveToken,
  redactTokens,
  _testResetTokens,
} from "../identity/tokens.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";

afterEach(() => _testResetTokens());

function req(headers: Record<string, string>): Request {
  return new Request("http://localhost/x", { headers });
}

// Every capability set, pinned exactly. A capability added to or removed from
// any set fails here; this is the only test that sees, for example, app:message
// given to agents (appScope would still refuse it on the route).
const AGENT_EXACT: Capability[] = [
  "agent:send-as-self",
  "agent:send-to-api-token",
  "self:affordance",
  "task:read",
  "task:write",
  "memory:read",
  "memory:write",
  // Conversation-log reads (GET /api/agents/:id/logs). Its own capability
  // rather than office:read, which an agent token does not carry.
  "log:read",
  // The app registry. BASELINE, not a privileged extra: an ordinary agent
  // registering the app it just built is the whole feature. Who may touch
  // WHICH app is the appOwnerOrOfficeOwner guard's job.
  "app:read",
  "app:write",
  // The pager: an agent raises pages to its manager and acts on pages in
  // rooms its manager can access.
  "pager:raise",
  "pager:read",
  "pager:write",
  // The webhook registry, baseline like apps; the webhookOwnerOrOfficeOwner
  // guard scopes it.
  "webhook:read",
  "webhook:write",
  // Voice through OpenAI; each call spends the manager's voice key.
  "voice:use",
  // Schedules the agent made itself, within its own mode and folder (task
  // c4233bfd). The cronjobOwnerOrOfficeOwner guard scopes it to the maker
  // agent; cron:manage stays privileged.
  "cron:own",
  // Spawn agents, and kill the ones this agent spawned (task eb98cff1). The
  // child limits live in the spawn handler; members spawn through agent:manage.
  "agent:spawn",
  // Lock the office and start an owner export from inside it (task cdd7883d).
  // The officeOwnerOrOwnersAgent guard admits only an owner's agent.
  "office:rescue",
  // The room chats (task 5b055cf3): every agent stop; the handler narrows an
  // agent that is not privileged to its live room.
  "chat:room",
  // The manager's own browsers and computers (task 1901f7af): download the
  // extension and the companion, pair, list, reload and unpair.
  "device:manage",
];
const EXACT_SETS: Array<[string, readonly Capability[], Capability[]]> = [
  ["AGENT", agentCapabilities(false), AGENT_EXACT],
  [
    // The AGENT base plus the curated operator delta (Nil-locked, task
    // 98d63ef7). The escalation caps (invite:manage, secret:show, user:env,
    // session:manage, user:self, user:admin, office:admin, view:manage,
    // terminal:use, agent:privilege) never reach a privileged agent.
    "PRIVILEGED_AGENT",
    agentCapabilities(true),
    [
      ...AGENT_EXACT,
      "audit:read",
      "agent:converse",
      "office:read",
      "chat:members",
      "agent:manage",
      "room:manage",
      "editor:use",
      "file:upload",
      "cron:read",
      "cron:manage",
      "user:create",
      "user:prompt",
      "user:rename",
      // Any member's sidebar Pinned list, under an owner's reach (task
      // 35596be5).
      "user:pins",
      "integration:manage",
      "office:settings",
    ],
  ],
  [
    // A run has no room, no chat and no history: self-affordances, cron
    // messaging, and the office-global task board its prompt hands it.
    "RUN",
    runCapabilities(),
    ["self:affordance", "agent:send-as-cron", "task:read", "task:write"],
  ],
  [
    // The narrowest set: the app-self message route, the app ask routes and
    // the app pager routes.
    // An app manages nothing, INCLUDING itself.
    "APP",
    appCapabilities(null),
    ["app:message", "app:ask", "pager:raise"],
  ],
  [
    // A human is not an agent or a cron run and has no own-chat; only a user
    // can clear stage 1 of agents.setPrivileged (agent:privilege).
    "USER",
    userCapabilities(),
    [
      "audit:read",
      "office:read",
      "chat:members",
      "chat:room",
      "agent:manage",
      "agent:converse",
      "agent:privilege",
      "room:manage",
      "view:manage",
      "user:self",
      "user:env",
      "integration:manage",
      "user:admin",
      "user:pins",
      "office:admin",
      "office:settings",
      "office:rescue",
      "invite:manage",
      "secret:show",
      "session:manage",
      "cron:read",
      "cron:manage",
      "editor:use",
      "file:upload",
      "terminal:use",
      "task:read",
      "task:write",
      "memory:read",
      "memory:write",
      "log:read",
      "app:read",
      "app:write",
      "pager:read",
      "pager:write",
      "webhook:read",
      "webhook:write",
      "voice:use",
      "device:manage",
    ],
  ],
  [
    // The explicit remote-member operational capabilities.
    "API",
    apiCapabilities(),
    [
      "audit:read",
      "user:env",
      "integration:manage",
      "office:settings",
      "user:prompt",
      "user:pins",
      "secret:show",
      "api:discover-agents",
      "api:send-message",
      "api:drain-inbox",
      "office:read",
      "chat:members",
      "chat:room",
      "agent:manage",
      "agent:converse",
      "room:manage",
      "editor:use",
      "file:upload",
      "cron:read",
      "cron:manage",
      "user:create",
      "task:read",
      "task:write",
      "memory:read",
      "memory:write",
      "log:read",
      "app:read",
      "app:write",
      "pager:read",
      "pager:write",
      "webhook:read",
      "webhook:write",
      "voice:use",
    ],
  ],
];

describe("identity: capability sets", () => {
  for (const [label, actual, expected] of EXACT_SETS) {
    it(`${label} scope holds exactly its capabilities`, () => {
      // toStrictEqual on sorted copies: order is free, duplicates are not.
      expect([...actual].sort()).toStrictEqual([...expected].sort());
    });
  }
});

describe("identity: readBearerToken (Phase 2.1)", () => {
  it("parses Authorization: Bearer <token> case-insensitively and trims", () => {
    expect(readBearerToken(req({ Authorization: "Bearer abc123" }))).toBe(
      "abc123",
    );
    expect(readBearerToken(req({ Authorization: "bearer   abc123  " }))).toBe(
      "abc123",
    );
    expect(readBearerToken(req({ authorization: "BEARER tok" }))).toBe("tok");
  });

  it("returns null for missing / empty / non-bearer / scheme-only headers", () => {
    expect(readBearerToken(req({}))).toBeNull();
    expect(readBearerToken(req({ Authorization: "" }))).toBeNull();
    expect(readBearerToken(req({ Authorization: "Basic xyz" }))).toBeNull();
    expect(readBearerToken(req({ Authorization: "Bearer" }))).toBeNull();
    expect(readBearerToken(req({ Authorization: "Bearer    " }))).toBeNull();
  });
});

describe("identity: agent tokens", () => {
  it("two agents get distinct tokens that resolve to their own ids", () => {
    const a = mintAgentToken("agent-a", "user-1");
    const b = mintAgentToken("agent-b", "user-2");
    expect(a).not.toBe(b);
    expect(resolveToken(a)?.agentId).toBe("agent-a");
    expect(resolveToken(b)?.agentId).toBe("agent-b");
    // revoking one leaves the other intact
    revokeAgentToken("agent-a");
    expect(resolveToken(a)).toBeNull();
    expect(resolveToken(b)?.agentId).toBe("agent-b");
  });
});

// The auth log names who held a refused bearer (task 9a0d4985): a token that
// was valid and is no longer is a different report from one that never was.
describe("identity: revoked token holder (task 9a0d4985)", () => {
  it("names the agent or run of a revoked or rotated token, and never revives it", () => {
    const killed = mintAgentToken("agent-k", "user-1");
    const rotatedOut = mintAgentToken("agent-r", "user-1");
    const current = mintAgentToken("agent-r", "user-1"); // rotation
    const run = mintRunToken("job-1", "run-1", "user-1");
    expect(revokedTokenHolder(killed)).toBeNull(); // live: not revoked
    revokeAgentToken("agent-k");
    revokeRunToken("job-1", "run-1");
    expect(revokedTokenHolder(killed)).toBe("agent-k");
    expect(revokedTokenHolder(rotatedOut)).toBe("agent-r");
    expect(revokedTokenHolder(run)).toBe("run-1");
    expect(revokedTokenHolder(current)).toBeNull();
    expect(revokedTokenHolder("never-minted")).toBeNull();
    // Remembering a revoked token never makes it resolve again.
    expect(resolveToken(killed)).toBeNull();
    expect(resolveToken(rotatedOut)).toBeNull();
    expect(resolveToken(current)?.agentId).toBe("agent-r");
    _testResetTokens();
    expect(revokedTokenHolder(killed)).toBeNull();
  });

  it("is bounded: the 1025th revocation forgets only the oldest", () => {
    // Run tokens revoke once per run, so an unbounded memory grows forever.
    const raws: string[] = [];
    for (let i = 0; i < 1025; i++) {
      raws.push(mintRunToken("job-cap", `run-${i}`, null));
      revokeRunToken("job-cap", `run-${i}`);
    }
    expect(revokedTokenHolder(raws[0])).toBeNull();
    expect(revokedTokenHolder(raws[1])).toBe("run-1");
    expect(revokedTokenHolder(raws[1024])).toBe("run-1024");
  });
});

describe("identity: privileged agent tokens (task 98d63ef7)", () => {
  it("a privileged-minted token resolves to an AGENT identity with the PRIVILEGED set (scope STILL agent)", () => {
    const raw = mintAgentToken("agent-p", "user-1", true);
    const id = resolveToken(raw)!;
    expect(id.scope).toBe("agent"); // privilege never changes scope (no impersonation)
    expect(id.agentId).toBe("agent-p");
    expect([...id.capabilities].sort()).toEqual(
      [...agentCapabilities(true)].sort(),
    );
    // Operator caps present; the toggle cap + escalation caps absent.
    expect(identityHasCapability(id, "agent:manage")).toBe(true);
    expect(identityHasCapability(id, "cron:manage")).toBe(true);
    expect(identityHasCapability(id, "agent:privilege")).toBe(false);
    expect(identityHasCapability(id, "invite:manage")).toBe(false);
    expect(identityHasCapability(id, "session:manage")).toBe(false);
  });

  it("the default (and explicit false) mint is the narrow AGENT set", () => {
    const a = resolveToken(mintAgentToken("agent-a", "user-1"))!; // default
    const b = resolveToken(mintAgentToken("agent-b", "user-1", false))!;
    expect(a.scope).toBe("agent");
    expect(a.userId).toBe("user-1");
    expect(a.role).toBe("member"); // inert filler for non-user scope
    expect([...a.capabilities].sort()).toEqual(
      [...agentCapabilities(false)].sort(),
    );
    expect([...b.capabilities].sort()).toEqual(
      [...agentCapabilities(false)].sort(),
    );
  });
});

describe("identity: redactTokens (Phase 2.1)", () => {
  it("replaces any active raw token embedded in text; leaves token-free text untouched", () => {
    const raw = mintAgentToken("agent-1", "user-1");
    const dirty = `prefix ${raw} suffix`;
    const clean = redactTokens(dirty);
    expect(clean).not.toContain(raw);
    expect(clean).toContain("prefix ");
    expect(clean).toContain(" suffix");
    expect(redactTokens("nothing secret here")).toBe("nothing secret here");
  });
});
