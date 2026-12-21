// Per-session observers of the Claude SDK message stream: usage-limit stops,
// the background task level, and the background task breadcrumbs.
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ReportedBackgroundTask } from "../../../shared/types.ts";
import type { NormalizedEvent } from "../types.ts";
import { claudeStopFamily } from "../../provider-fallback.ts";
import { sanitizeTaskLabel } from "../task-label.ts";

// The SDK emits system/task_started, task_updated, and task_notification for
// EVERY task-shaped thing - including ordinary foreground Bash calls and
// foreground subagents, which already render as their own tool calls.
// Breadcrumbing all of them would double-render every shell command, so this
// tracker only surfaces genuinely-background work:
//
//   any tool_use launched with input.run_in_background === true - the ONLY
//                                 signal that a Bash call or an Agent-tool
//                                 subagent was born background; their
//                                 task_started is otherwise identical to a
//                                 foreground one's
//   task_type "local_workflow"  - Workflow tool runs (return immediately,
//                                 settle via task_notification). No
//                                 run_in_background input to correlate
//                                 against, and there is no foreground
//                                 counterpart, so the task_type alone is safe.
//   task_updated is_backgrounded - a foreground task backgrounded mid-run
//                                 (Ctrl+B / auto-background on timeout)
//
// task_type "local_bash" is NOT a background signal: the SDK stamps it on every
// local shell task, foreground included. Trusting it made
// ordinary Bash calls emit "Background task started" - measured at 217 of 227
// breadcrumbs on one agent and 78 of 78 on another, which in turn made the
// earlyoom incidents in the ad86462c diagnosis look like mid-run backgrounding.
//
// An agent task's settle summary is the subagent's whole final report, so its
// settle line names the task by its description and carries the summary as
// `report`, for the UI to show when the member opens the line (task 62a7fe97).
//
// Settle breadcrumbs (task_notification) are emitted only for tasks tracked
// at start, which both filters foreground-subagent noise and dedupes repeated
// notifications for the same task. skip_transcript (ambient/housekeeping
// tasks) mutes both ends. State is per-ClaudeSession, so it dies with the
// session - no cross-session staleness (see feedSDKMessages wiring).
//
// A background-task settle wakes an idle agent with a fresh turn, but the
// triggering notification was invisible in
// the isomux transcript - the agent appeared to start talking spontaneously.
// These breadcrumbs give the member the visible trigger.

const TRACKED_TASKS_MAX = 200;
const BG_TOOL_IDS_MAX = 500;

interface TrackedTask {
  desc: string;
  // skip_transcript on task_started mutes the settle breadcrumb too - the
  // task is still tracked so its notification stays filtered/deduped.
  silent: boolean;
  agent: boolean;
}

// Usage-limit stops, for the resume after the reset (server/limit-resume.ts).
// The CLI's limit message ("You've hit your limit · resets 5:20pm
// (America/Los_Angeles)") is a synthetic assistant message with error
// "rate_limit". Its text names no year and changes per window, so the reset
// time comes from the rate_limit_event instead: the CLI's quota tracker
// (extractQuotaStatusFromError in the CLI bundled with SDK 0.3.293) reads the
// anthropic-ratelimit-unified-* headers of a 429 and emits a rate_limit_event
// when the info changed, status "rejected" and resetsAt in epoch seconds. It
// emits nothing when the info is unchanged, so the latest info of the session
// is kept. error "rate_limit" alone is not a usage limit: the CLI also sets it
// on a plain 429 and when a model needs usage credits, and those leave the
// unified status alone. The decision is made at the turn's result, so the
// order of the event and the synthetic message does not matter. A subagent's
// stop is ignored: the main thread then makes its own call and gets its own
// message.
export class ClaudeUsageLimitTracker {
  private latest: {
    status?: unknown;
    resetsAt?: unknown;
    rateLimitType?: unknown;
  } | null = null;
  private stoppedThisTurn = false;

  // The main thread's synthetic limit message.
  static isLimitMessage(msg: SDKMessage): boolean {
    return (
      msg.type === "assistant" &&
      msg.error === "rate_limit" &&
      msg.message?.model === "<synthetic>" &&
      !msg.parent_tool_use_id
    );
  }

  observe(msg: SDKMessage): NormalizedEvent[] {
    if (msg.type === "rate_limit_event") {
      this.latest = msg.rate_limit_info ?? null;
      return [];
    }
    if (msg.type === "assistant") {
      if (ClaudeUsageLimitTracker.isLimitMessage(msg))
        this.stoppedThisTurn = true;
      return [];
    }
    if (msg.type !== "result") return [];
    const stopped = this.stoppedThisTurn;
    this.stoppedThisTurn = false;
    if (!stopped || this.latest?.status !== "rejected") return [];
    const resetsAt = this.latest.resetsAt;
    if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return [];
    if (resetsAt <= 0) return [];
    const type = this.latest.rateLimitType;
    const family = claudeStopFamily(
      typeof type === "string" ? type : undefined,
    );
    return [
      {
        kind: "usage_limit_stop",
        resetsAtMs: resetsAt * 1000,
        ...(family ? { family } : {}),
      },
    ];
  }
}

// The live background work of one CLI process, from the SDK's
// system/background_tasks_changed level signal (REPLACE semantics). One
// instance per session: the level is per process and nothing is sent at
// startup, so a new process starts empty.
export class ClaudeBackgroundTaskLevel {
  private sent = "[]";

  observe(msg: SDKMessage): NormalizedEvent[] {
    if (msg.type !== "system" || msg.subtype !== "background_tasks_changed")
      return [];
    const tasks: ReportedBackgroundTask[] = msg.tasks
      .filter((t) => t.ambient !== true)
      .map((t) => ({
        id: t.task_id,
        kind: backgroundTaskKind(t.task_type),
        label: sanitizeTaskLabel(t.description || t.task_id),
      }));
    const key = JSON.stringify(tasks);
    if (key === this.sent) return [];
    this.sent = key;
    return [{ kind: "background_tasks", tasks }];
  }
}

// Task types of the bundled CLI: local_agent, remote_agent,
// in_process_teammate, local_workflow, local_bash, monitor_*, mcp_task,
// dream. An unknown type reads as a command.
function backgroundTaskKind(taskType: string): ReportedBackgroundTask["kind"] {
  switch (taskType) {
    case "local_agent":
    case "remote_agent":
    case "in_process_teammate":
      return "agent";
    case "local_workflow":
      return "workflow";
    default:
      return "command";
  }
}

export class TaskBreadcrumbTracker {
  private tracked = new Map<string, TrackedTask>();
  private bgToolUseIds = new Set<string>();
  // Foreground agent tasks, by task id: task_updated names no task type, so
  // an agent moved to the background is known from its task_started.
  private fgAgentTaskIds = new Set<string>();

  observe(msg: SDKMessage): NormalizedEvent[] {
    if (msg.type === "assistant") {
      // Record tool_use ids launched with run_in_background: true (Bash and
      // Agent alike) so their task_started can be recognized as background.
      const content = msg.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (
            block.type === "tool_use" &&
            (block.input as { run_in_background?: unknown } | null)
              ?.run_in_background === true
          ) {
            this.bgToolUseIds.add(block.id);
            trimInsertionOrdered(this.bgToolUseIds, BG_TOOL_IDS_MAX);
          }
        }
      }
      return [];
    }
    if (msg.type !== "system") return [];

    if (msg.subtype === "task_started") {
      const isBackground =
        msg.task_type === "local_workflow" ||
        (msg.tool_use_id !== undefined &&
          this.bgToolUseIds.has(msg.tool_use_id));
      const agent =
        msg.task_type !== undefined &&
        backgroundTaskKind(msg.task_type) === "agent";
      if (!isBackground && agent) {
        this.fgAgentTaskIds.add(msg.task_id);
        trimInsertionOrdered(this.fgAgentTaskIds, TRACKED_TASKS_MAX);
      }
      if (!isBackground || this.tracked.has(msg.task_id)) return [];
      // The correlated tool_use id is consumed - drop it so the bounded set
      // holds only ids still awaiting their task_started.
      if (msg.tool_use_id !== undefined)
        this.bgToolUseIds.delete(msg.tool_use_id);
      const desc = sanitizeTaskLabel(msg.description || msg.task_id);
      const silent = msg.skip_transcript === true;
      this.tracked.set(msg.task_id, { desc, silent, agent });
      trimInsertionOrdered(this.tracked, TRACKED_TASKS_MAX);
      if (silent) return [];
      const kindWord =
        msg.task_type === "local_workflow"
          ? "Workflow"
          : agent
            ? "Background agent"
            : "Background task";
      return [
        {
          kind: "task_lifecycle",
          phase: "started",
          taskId: msg.task_id,
          // Re-sanitize the assembled label: desc alone fits the cap, but the
          // prefix can push the total past TASK_LABEL_MAX.
          label: sanitizeTaskLabel(`${kindWord} started: ${desc}`),
        },
      ];
    }

    if (msg.subtype === "task_updated") {
      // Only the foreground→background transition is breadcrumb-worthy here;
      // completion/failure arrives via task_notification.
      if (msg.patch?.is_backgrounded !== true || this.tracked.has(msg.task_id))
        return [];
      const desc = sanitizeTaskLabel(msg.patch.description || msg.task_id);
      const agent = this.fgAgentTaskIds.delete(msg.task_id);
      this.tracked.set(msg.task_id, { desc, silent: false, agent });
      trimInsertionOrdered(this.tracked, TRACKED_TASKS_MAX);
      return [
        {
          kind: "task_lifecycle",
          phase: "started",
          taskId: msg.task_id,
          label: sanitizeTaskLabel(`Task moved to background: ${desc}`),
        },
      ];
    }

    if (msg.subtype === "task_notification") {
      this.fgAgentTaskIds.delete(msg.task_id);
      const rec = this.tracked.get(msg.task_id);
      if (!rec) return []; // foreground noise or duplicate notification
      this.tracked.delete(msg.task_id);
      if (rec.silent || msg.skip_transcript === true) return [];
      if (rec.agent) {
        const report = msg.summary?.trim();
        return [
          {
            kind: "task_lifecycle",
            phase: msg.status,
            taskId: msg.task_id,
            label: sanitizeTaskLabel(
              `Background agent ${msg.status}: ${rec.desc}`,
            ),
            ...(report ? { report } : {}),
          },
        ];
      }
      // The SDK summary is already a good one-liner ('Background command
      // "…" completed (exit code 0)'); fall back to a constructed label.
      // Sanitize the final string either way so event.label never exceeds
      // TASK_LABEL_MAX.
      const label = sanitizeTaskLabel(
        msg.summary || `Background task ${msg.status}: ${rec.desc}`,
      );
      return [
        {
          kind: "task_lifecycle",
          phase: msg.status,
          taskId: msg.task_id,
          label,
        },
      ];
    }

    return [];
  }
}

// Drop oldest entries past `max`. Map and Set iterate in insertion order, so
// deleting the first key evicts the oldest - a cheap bound against unbounded
// growth in very long sessions (leaked ids just age out).
function trimInsertionOrdered(
  coll: Map<string, unknown> | Set<string>,
  max: number,
) {
  while (coll.size > max) {
    const oldest = coll.keys().next().value;
    if (oldest === undefined) break;
    coll.delete(oldest);
  }
}
