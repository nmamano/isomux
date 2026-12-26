// The answer to a permission request of OpenCode, and the tool calls of a
// turn that end with it.
import type { NormalizedEvent } from "../types.ts";
import { SAFETY_WARNING } from "../codex/safety-hook.ts";
import {
  evaluateOpenCodePermission,
  type OpenCodeEvaluate,
  type OpenCodePermissionEnvelope,
} from "./safety-adapter.ts";
import type { EventSink } from "./transport-types.ts";

export async function handleOpenCodePermission(
  event: OpenCodePermissionEnvelope,
  options: {
    cwd: string;
    autoApprove: boolean;
    warningState: { shown: boolean };
    reply: (reply: "once" | "reject", message?: string) => Promise<void>;
    sink: EventSink;
    evaluate?: OpenCodeEvaluate;
    // A refusal of a call the chat shows: its refused card replaces the
    // system line (task fcfffe51).
    onRefusal?: (reason: string) => void;
  },
): Promise<"answered" | "prompt"> {
  const result = await evaluateOpenCodePermission(
    event,
    options.cwd,
    options.evaluate,
  );
  if (result.kind === "fail_open") {
    if (!options.warningState.shown) {
      options.warningState.shown = true;
      options.sink({
        kind: "system_text",
        text: SAFETY_WARNING,
      });
    }
    if (!options.autoApprove) return "prompt";
    await options.reply("once");
    return "answered";
  }
  if (result.decision.decision === "deny") {
    // With a message, 2.1.4 fails only this tool with the reason, and the
    // turn goes on (2026-10-25).
    if (options.onRefusal) {
      options.onRefusal(result.decision.reason);
      await options.reply("reject", result.decision.reason);
      return "answered";
    }
    await options.reply("reject", result.decision.reason);
    options.sink({
      kind: "system_text",
      text: result.decision.reason,
    });
    return "answered";
  }
  if (options.autoApprove) {
    await options.reply("once");
    return "answered";
  }
  return "prompt";
}

export interface TrackedTool {
  callId: string;
  name: string;
  input: Record<string, unknown>;
  callEmitted: boolean;
  terminal: boolean;
  calledAt?: number;
  // The shell command a shell tool runs, from its progress frame.
  shellId?: string;
}

export function toolCall(tool: TrackedTool): NormalizedEvent {
  return {
    kind: "tool_call",
    toolUseId: tool.callId,
    name: tool.name,
    input: tool.input,
  };
}

export function interruptedToolResults(
  tools: Iterable<TrackedTool>,
): NormalizedEvent[] {
  const results: NormalizedEvent[] = [];
  for (const tool of tools) {
    if (!tool.terminal) {
      tool.terminal = true;
      if (!tool.callEmitted) {
        tool.callEmitted = true;
        results.push(toolCall(tool));
      }
      results.push({
        kind: "tool_result",
        toolUseId: tool.callId,
        content: "Tool interrupted.",
        isError: true,
      });
    }
  }
  return results;
}
