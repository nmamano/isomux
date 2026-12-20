/** Claude adapter for the provider-neutral isomux safety policy. */

import type {
  HookCallback,
  HookCallbackMatcher,
  HookEvent,
  HookJSONOutput,
  PreToolUseHookInput,
} from "@anthropic-ai/claude-agent-sdk";
import {
  CHECK_FAILED,
  type FolderConfinement,
  type PolicyDecision,
  type ProposedAction,
} from "./safety-policy.ts";
import { hostForEnv } from "./member-hosts.ts";
import {
  createRepeatRefusalGuard,
  REPEAT_REFUSAL_STOP,
  repeatRefusalKey,
} from "./repeat-refusal.ts";
import { isOfficeApiCall } from "./office-api-call.ts";
import { checkOffThread, type SafetyCheck } from "./safety-check-pool.ts";

// The port agents reach the office API on, as server/system-prompt.ts names it.
const OFFICE_PORT = process.env.PORT || "4000";

const OFFICE_CALL_ALLOW: HookJSONOutput = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "allow",
    permissionDecisionReason: "A call to this office's own API.",
  },
};

// GitHub #82: auto mode refused office calls such as GET /agents as
// "Undermining Oversight", and other modes prompt for them. A hook allow
// skips both; a deny rule in the member's own settings still wins. In plan
// mode only a read. Never for an agent confined to a folder.
function officeCallAllowed(
  input: PreToolUseHookInput,
  confine: FolderConfinement | undefined,
): boolean {
  if (confine) return false;
  const command = (input.tool_input as { command?: unknown })?.command;
  return (
    typeof command === "string" &&
    isOfficeApiCall(command, OFFICE_PORT, {
      readOnly: input.permission_mode === "plan",
    })
  );
}

function toClaudeDecision(decision: PolicyDecision): HookJSONOutput {
  if (decision.decision === "allow") return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  };
}

type ToAction = (input: PreToolUseHookInput) => ProposedAction;

// Claude Code stops no model that repeats a refused call (task bf05ce14):
// the third refusal of the same call by one agent of the session (the
// session itself, or a subagent by its agent_id), with no call of that agent
// passing in between, stops that agent. One per session, shared by all its
// hooks. A call can run two hooks (below Standard, its tool's and the one
// for every tool): it counts once, and it passed only when no hook refused
// it, which is known once a later call of the agent comes.
// What the hooks of one call decided so far: every hook allowed, a hook
// refused, or a hook refused and that refusal stopped the agent.
type CallOutcome = "allowed" | "refused" | "stopped";

class RepeatRefusals {
  private guard = createRepeatRefusalGuard();
  // Each agent's calls since its last settle, by tool_use_id.
  private calls = new Map<string, Map<string, CallOutcome>>();

  private scope(input: PreToolUseHookInput): string {
    const agent = (input as { agent_id?: unknown }).agent_id;
    return typeof agent === "string" && agent
      ? `agent:${agent}`
      : `session:${input.session_id}`;
  }

  // The agent's calls before this one are settled: one that no hook refused
  // passed. Returns the agent's calls.
  private settle(scope: string, id: string): Map<string, CallOutcome> {
    let calls = this.calls.get(scope);
    if (!calls) this.calls.set(scope, (calls = new Map<string, CallOutcome>()));
    let passed = false;
    for (const [other, outcome] of calls) {
      if (other === id) continue;
      calls.delete(other);
      if (outcome === "allowed") passed = true;
    }
    if (passed) this.guard.passed(scope);
    return calls;
  }

  allow(input: PreToolUseHookInput): void {
    const id = input.tool_use_id;
    const calls = this.settle(this.scope(input), id);
    if (!calls.has(id)) calls.set(id, "allowed");
  }

  // True when this refusal stops the agent; every refusal of that call
  // then says so. Never throws.
  deny(input: PreToolUseHookInput): boolean {
    try {
      const scope = this.scope(input);
      const id = input.tool_use_id;
      const calls = this.settle(scope, id);
      const outcome = calls.get(id);
      if (outcome === "refused" || outcome === "stopped")
        return outcome === "stopped";
      const stop = this.guard.refused(
        scope,
        repeatRefusalKey(input.tool_name, input.tool_input),
      );
      calls.set(id, stop ? "stopped" : "refused");
      return stop;
    } catch {
      return false;
    }
  }
}

interface HookSettings {
  codexHome: string | null | undefined;
  confine?: FolderConfinement;
  onDeny?: (denial: SafetyDenial) => void;
  shellHome?: string;
  repeats: RepeatRefusals;
  check: SafetyCheck;
  // The end of the session's last call: each call's outcome waits for the
  // one before it.
  order: { tail: Promise<unknown> };
}

function callbackFor(
  toAction: ToAction,
  settings: HookSettings,
  officeCalls = false,
): HookCallback {
  const { codexHome, confine, onDeny, shellHome, repeats, check, order } =
    settings;

  // The outcome of a checked call. Never throws.
  const settle = (
    hookInput: PreToolUseHookInput,
    checked: PolicyDecision,
  ): HookJSONOutput => {
    let decision = checked;
    try {
      if (decision.decision === "allow") {
        repeats.allow(hookInput);
        if (officeCalls && officeCallAllowed(hookInput, confine))
          return OFFICE_CALL_ALLOW;
        return {};
      }
    } catch {
      decision = { decision: "deny", reason: CHECK_FAILED };
    }
    const stop = repeats.deny(hookInput);
    const reason = stop
      ? `${decision.reason} ${REPEAT_REFUSAL_STOP}`
      : decision.reason;
    try {
      onDeny?.({
        toolUseId: hookInput.tool_use_id,
        toolName: hookInput.tool_name,
        reason,
      });
    } catch {
      // The card is lost; the refusal stands.
    }
    const denied = toClaudeDecision({ decision: "deny", reason });
    return stop
      ? { ...denied, continue: false, stopReason: REPEAT_REFUSAL_STOP }
      : denied;
  };

  // Never rejects: a check that throws or rejects refuses the call. The
  // checks of a session run at once, off the office thread; their outcomes
  // are settled in the order the calls came, as the repeat count reads them.
  return (input) => {
    const hookInput = input as PreToolUseHookInput;
    const failed: PolicyDecision = { decision: "deny", reason: CHECK_FAILED };
    let decided: Promise<PolicyDecision>;
    try {
      decided = check(toAction(hookInput), {
        cwd: hookInput.cwd,
        codexHome,
        ...(shellHome ? { shellHome } : {}),
        ...(confine ? { confine } : {}),
      }).catch(() => failed);
    } catch {
      decided = Promise.resolve(failed);
    }
    const outcome = order.tail.then(() =>
      decided.then((decision) => settle(hookInput, decision)),
    );
    order.tail = outcome;
    return outcome;
  };
}

const uncoveredAction: ToAction = (input) => ({
  kind: "uncovered-tool",
  toolName: input.tool_name,
  input: input.tool_input,
});

const shellAction: ToAction = (input) => ({
  kind: "shell",
  command: (input.tool_input as { command?: unknown })?.command,
});

function fileAction(
  kind: "read-files" | "write-files" | "read-and-write-files",
): ToAction {
  return (input) => ({
    kind,
    toolName: input.tool_name,
    input: input.tool_input,
  });
}

// A refusal of the hooks (task 0faacc4e): the backend shows it as a refused
// card, as it does the SDK's own permission_denied.
export interface SafetyDenial {
  toolUseId: string;
  toolName: string;
  reason: string;
}

// codexHome is the session's CODEX_HOME (safety-policy.ts PolicyContext).
// confine: an agent below standard (safety-policy.ts FolderConfinement). Its
// Glob calls are checked too, since Glob takes a path. onDeny hears each
// refusal.
// shellHome: where `~` starts for the agent's tools; absent, the server's
// own home. check: runs the policy (a test seam; default off the office
// thread).
export function createSafetyHooks(
  codexHome?: string | null,
  confine?: FolderConfinement,
  onDeny?: (denial: SafetyDenial) => void,
  shellHome?: string,
  check: SafetyCheck = checkOffThread,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const repeats = new RepeatRefusals();
  const settings: HookSettings = {
    codexHome,
    confine,
    onDeny,
    shellHome,
    repeats,
    check,
    order: { tail: Promise.resolve() },
  };
  const shell = callbackFor(shellAction, settings, true);
  const readFiles = callbackFor(fileAction("read-files"), settings);
  const writeFiles = callbackFor(fileAction("write-files"), settings);
  const readAndWriteFiles = callbackFor(
    fileAction("read-and-write-files"),
    settings,
  );
  return {
    // One entry per Claude tool name. The adapter maps provider names to core
    // action kinds; the core owns which checks each action kind runs.
    PreToolUse: [
      { matcher: "Bash", hooks: [shell] },
      { matcher: "Read", hooks: [readFiles] },
      { matcher: "NotebookRead", hooks: [readFiles] },
      { matcher: "Grep", hooks: [readFiles] },
      ...(confine
        ? [
            { matcher: "Glob", hooks: [readFiles] },
            // Every other tool: the confinement denies a tool off the stop's
            // list, whatever lets it through.
            {
              hooks: [callbackFor(uncoveredAction, settings)],
            },
          ]
        : []),
      { matcher: "Write", hooks: [writeFiles] },
      { matcher: "Edit", hooks: [writeFiles] },
      { matcher: "MultiEdit", hooks: [writeFiles] },
      { matcher: "NotebookEdit", hooks: [readAndWriteFiles] },
    ],
  };
}

// The hooks of a session started with `env`: its CODEX_HOME, and for an
// isolated member's agent their home, so `~` in a tool call is theirs
// (internal-docs/member-os-user-design.md, slice 2d-i). An office agent's
// `~` stays the server's home.
export function createSafetyHooksForEnv(
  env: Record<string, string | undefined>,
  confine?: FolderConfinement,
  onDeny?: (denial: SafetyDenial) => void,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const host = hostForEnv(env);
  return createSafetyHooks(
    env.CODEX_HOME,
    confine,
    onDeny,
    host.member !== undefined ? host.home() : undefined,
  );
}
