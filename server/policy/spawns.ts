// The limits on an agent that a limited agent spawns (row 14 of
// internal-docs/policy-core-design.md, task 00d83732 slice 21; the rule of
// task eb98cff1): spawn.limit, in three uses, asked in this order.
//
// - "reach": the spawner has full reach (the spawn route's `limited`, the
//   models list gate).
// - "mode", only below full reach: the child's mode and sandbox are within
//   the spawner's (spawnRefusal).
// - "folder", only below full reach (and in a spawn, after "mode"
//   allowed): the child's folder is inside the spawner's (spawnRefusal, the
//   models list gate).
//
// The loaders classify the engine, the mode and the sandbox into finite
// classes; the orders of the modes and the unknown rule are in
// rules/spawn.cedar. folderInsideFor (cron-agent-limits.ts, the path
// geometry on the member's host) is a fact, read only where the rule needs
// it. The TS rule these replace is frozen in
// server/test-support/spawns-frozen.ts. A failure of the policy core is
// returned as a PolicyFailure, and each caller answers 500.

import { CODEX_DEFAULT_SANDBOX, type AgentInfo } from "../../shared/types.ts";
import { folderInsideFor } from "../cron-agent-limits.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyFailure,
  type PolicyRequest,
  type SpawnAgentFacts,
} from "./core.ts";

export type SpawnLimitRequest = Extract<
  PolicyRequest,
  { action: "spawn.limit" }
>;

export type SpawnUse = "reach" | "mode" | "folder";

export type SpawnLimitAgent = Pick<
  AgentInfo,
  "agentType" | "permissionMode" | "codexSandbox" | "cwd"
>;

type Mode = Pick<AgentInfo, "agentType" | "permissionMode" | "codexSandbox">;

export const SPAWN_MODE_REFUSAL =
  "An agent you spawn cannot have more permissions than you. Use your engine with your mode or a stricter one, or another engine in its strictest mode: permissionMode default for Claude and OpenCode, untrusted with codexSandbox read-only for Codex.";
export const SPAWN_FOLDER_REFUSAL =
  "An agent you spawn must work in your working folder or a folder inside it.";

const ENGINES = new Set(["claude", "codex", "opencode"]);
const MODES = new Set([
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "untrusted",
  "on-request",
  "never",
]);
const SANDBOXES = new Set([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);

function engineClass(agentType: string | undefined): string {
  return agentType !== undefined && ENGINES.has(agentType)
    ? agentType
    : "other";
}

function modeClass(mode: string | undefined | null): string {
  return typeof mode === "string" && MODES.has(mode) ? mode : "other";
}

// Only a codex agent has a sandbox: its own, else the default.
function sandboxClass(agent: Mode): string {
  if (engineClass(agent.agentType) !== "codex") return "";
  const sandbox = agent.codexSandbox ?? CODEX_DEFAULT_SANDBOX;
  return SANDBOXES.has(sandbox) ? sandbox : "other";
}

function agentFacts(agent: Mode): SpawnAgentFacts {
  return {
    engine: engineClass(agent.agentType),
    mode: modeClass(agent.permissionMode),
    sandbox: sandboxClass(agent),
  };
}

const NO_CHILD = {
  engine: "",
  mode: "",
  sandbox: "",
  sameEngine: false,
  folderInside: false,
};

// "reach": the spawner's facts only.
export function loadSpawnReachFacts(spawner: Mode): SpawnLimitRequest {
  return {
    action: "spawn.limit",
    principal: agentFacts(spawner),
    resource: { use: "reach", ...NO_CHILD },
    context: {},
  };
}

// "mode": the child's classes and sameEngine, the raw equality of the two
// engines that the rule compares (the child's agentType as the caller
// resolved it, the spawner's as stored).
export function loadSpawnModeFacts(
  child: Mode,
  spawner: Mode,
): SpawnLimitRequest {
  const facts = agentFacts(child);
  return {
    action: "spawn.limit",
    principal: agentFacts(spawner),
    resource: {
      use: "mode",
      engine: facts.engine,
      mode: facts.mode,
      sandbox: facts.sandbox,
      sameEngine: child.agentType === spawner.agentType,
      folderInside: false,
    },
    context: {},
  };
}

// "folder": the folder answer only.
export function loadSpawnFolderFacts(
  spawner: Mode,
  folderInside: boolean,
): SpawnLimitRequest {
  return {
    action: "spawn.limit",
    principal: agentFacts(spawner),
    resource: { use: "folder", ...NO_CHILD, folderInside },
    context: {},
  };
}

// spawn.limit's answer: true, false or a failure of the policy core.
export function spawnLimitAllowed(req: SpawnLimitRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

function failureOf(answer: DecisionAnswer): PolicyFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

// Whether the spawner has full reach (use "reach"), or a failure.
export function spawnerFullReach(spawner: Mode): boolean | PolicyFailure {
  const answer = spawnLimitAllowed(loadSpawnReachFacts(spawner));
  return failureOf(answer) ?? answer === true;
}

// The refusal of a child that reaches more than its spawner, on the host of
// the spawner's manager `userId` (the child's too): the mode refusal, the
// folder refusal, null, or a failure. "reach", then "mode", then the
// folder (read only when "mode" allowed) and "folder".
export async function spawnLimitRefusal(
  child: SpawnLimitAgent,
  spawner: SpawnLimitAgent,
  userId: string | null,
): Promise<string | null | PolicyFailure> {
  const full = spawnerFullReach(spawner);
  if (full !== false) return full === true ? null : full;
  const mode = spawnLimitAllowed(loadSpawnModeFacts(child, spawner));
  const modeFailure = failureOf(mode);
  if (modeFailure) return modeFailure;
  if (mode !== true) return SPAWN_MODE_REFUSAL;
  const inside = await folderInsideFor(child.cwd, spawner.cwd, userId);
  const folder = spawnLimitAllowed(loadSpawnFolderFacts(spawner, inside));
  const folderFailure = failureOf(folder);
  if (folderFailure) return folderFailure;
  return folder === true ? null : SPAWN_FOLDER_REFUSAL;
}

// The models list gate of an agent without agent:manage: refused (true)
// below full reach when `cwd` is not inside its folder, or a failure. The
// folder is read only below full reach.
export async function modelsListRefused(
  agent: SpawnLimitAgent,
  cwd: string,
  userId: string | null,
  inside: (
    cwd: string,
    agentCwd: string,
    userId: string | null,
  ) => Promise<boolean> = folderInsideFor,
): Promise<boolean | PolicyFailure> {
  const full = spawnerFullReach(agent);
  if (full !== false) return full === true ? false : full;
  const folder = spawnLimitAllowed(
    loadSpawnFolderFacts(agent, await inside(cwd, agent.cwd, userId)),
  );
  return failureOf(folder) ?? folder !== true;
}
