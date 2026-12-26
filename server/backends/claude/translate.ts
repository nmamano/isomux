// The Claude SDKMessage -> NormalizedEvent translator.
import type {
  SDKMessage,
  SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import type { LogMessage } from "../../../shared/i18n/log-message.ts";
import type { Attachment } from "../../../shared/types.ts";
import type { NormalizedEvent, SubagentOrigin, TokenUsage } from "../types.ts";
import {
  inertMarkdown,
  providerRefusal,
  providerText,
} from "../provider-text.ts";
import { sanitizeTaskLabel } from "../task-label.ts";
import { claudeAuthSignal } from "./auth-error.ts";

// Callback for persisting inline image blocks extracted from tool_result
// content. Bound to a specific agentId at the call site; injected so the
// translator stays pure-modulo-the-sink (testable without filesystem state).
export type ImageSink = (args: {
  data: Buffer;
  mediaType: string;
  suggestedName: string;
}) => Attachment | null;

// Which loop produced an assistant/user message. The SDK sets
// `parent_tool_use_id` to the Agent/Task tool_use id when the message comes
// from a subagent, and null when it comes from the agent's own loop. Subagent
// tool calls ride the SAME message stream as the parent's (the SDK forwards
// tool_use/tool_result blocks from subagents unconditionally, and the text of
// a background subagent too, even with `forwardSubagentText` off), so without
// this the transcript reads as one flat run of tool calls with no way to tell
// who made them.
//
// `subagent_type` and `task_description` are model-authored free text, so they
// go through the same one-line cap as the task breadcrumbs. Older SDKs omit
// both; the parent id alone is still enough to mark the call.
function subagentOriginOf(msg: {
  parent_tool_use_id?: string | null;
  subagent_type?: string;
  task_description?: string;
}): SubagentOrigin | undefined {
  const parentToolUseId = msg.parent_tool_use_id;
  if (!parentToolUseId) return undefined;
  const type = msg.subagent_type ? sanitizeTaskLabel(msg.subagent_type) : "";
  const description = msg.task_description
    ? sanitizeTaskLabel(msg.task_description)
    : "";
  return {
    parentToolUseId,
    ...(type ? { type } : {}),
    ...(description ? { description } : {}),
  };
}

// Claude Code turns every 401 and 403 from the API into a synthetic
// authentication_failed message (Claude Code 2.1.293 with SDK 0.3.293, read
// from the bundled binary 2026-10-19): "Failed to authenticate. API Error:
// 403 <body>" in SDK mode, "Please run /login · API Error: 403 <body>"
// otherwise. A 403 is the provider refusing the request, not a sign-in
// failure (task 2bd836d5): the member reads the provider's words, and the
// line raises no auth_needed. A 401 stays on the sign-in path.
const CLAUDE_REFUSAL = /\bAPI Error: (403\b.*)$/s;

function claudeProviderRefusal(
  text: string,
  options: TranslateOptions,
): LogMessage | null {
  const quoted = CLAUDE_REFUSAL.exec(text)?.[1];
  const message = providerText(quoted);
  if (message === null) return null;
  return providerRefusal(
    options.provider ?? "anthropic",
    inertMarkdown(message),
  );
}

export interface TranslateOptions {
  // The provider a refusal line names (claudeProviderId).
  provider?: string;
}

export function* translateSDKMessage(
  msg: SDKMessage,
  imageSink: ImageSink,
  options: TranslateOptions = {},
): Generator<NormalizedEvent, void> {
  switch (msg.type) {
    case "system": {
      const subtype = msg.subtype;
      if (subtype === "init") {
        // session_id is always present in practice; we still emit system_init
        // (with sessionId undefined) if it's missing so the orchestrator can
        // pick up slash_commands/skills on the same event. The orchestrator
        // guards session-side effects on the sessionId presence.
        const sessionId = msg.session_id as string | undefined;
        yield {
          kind: "system_init",
          sessionId: sessionId || undefined,
          slashCommands: msg.slash_commands ?? [],
          model: msg.model,
          ...(Array.isArray(msg.mcp_servers)
            ? {
                mcpServers: msg.mcp_servers.map((server) => ({
                  name: server.name,
                  status: server.status,
                  ...(server.source ? { source: server.source } : {}),
                })),
              }
            : {}),
          ...(msg.apiKeySource ? { apiKeySource: msg.apiKeySource } : {}),
          ...(Array.isArray(msg.plugins)
            ? {
                plugins: msg.plugins.map((plugin) => {
                  // Typed without it, sent with it (SDK 0.3.293).
                  const { source } = plugin as { source?: unknown };
                  return {
                    name: plugin.name,
                    path: plugin.path,
                    ...(typeof source === "string" ? { source } : {}),
                  };
                }),
              }
            : {}),
        };
      } else if (subtype === "compact_boundary") {
        // The engine compacted the context, on its own or by /compact.
        yield { kind: "compacted" };
      } else if (subtype === "local_command_output") {
        const { content } = msg;
        if (content)
          yield* claudeAuthSignal(
            { kind: "system_text", text: content },
            options.provider,
          );
      } else if (subtype === "permission_denied") {
        // Auto-denied tool call (SDK >= 0.3.x): the deny short-circuit in
        // canUseTool - auto-mode classifier, deny rule, dontAsk - emits this
        // alongside the is_error tool_result the model sees. Surface it so
        // the transcript shows the denial natively; older SDKs simply never
        // emit the subtype. Free-text fields are sanitized to one line here
        // (message is rule/classifier-authored prose of arbitrary shape).
        yield {
          kind: "permission_denied",
          toolUseId: msg.tool_use_id,
          toolName: msg.tool_name,
          message: sanitizeTaskLabel(msg.message ?? ""),
          ...(msg.decision_reason
            ? { decisionReason: sanitizeTaskLabel(msg.decision_reason) }
            : {}),
          // Subagent origin, preserved for the transcript even though the
          // card doesn't display it yet - dropped here, it's unrecoverable.
          ...(msg.agent_id ? { agentId: msg.agent_id } : {}),
        };
      }
      break;
    }

    case "assistant": {
      const message = msg.message;
      const content = message?.content;
      if (!Array.isArray(content)) break;
      // SDK injects synthetic assistant turns (model === "<synthetic>") for
      // things like usage-limit hits and queue-flush gaps. Map their text to
      // system breadcrumbs so they don't render as Claude-voice.
      const isSynthetic = message?.model === "<synthetic>";
      // The CLI's typed error code, not its text: the text blames "your
      // organization", which is wrong for a personal account whose
      // subscription expired.
      const claudeAccessDenied =
        isSynthetic && msg.error === "oauth_org_not_allowed";
      const refusalPossible =
        isSynthetic && msg.error === "authentication_failed";
      const subagent = subagentOriginOf(msg);
      // Known divergence from the original message-level deriveState: when
      // text precedes tool_use in the same assistant message, state will
      // flip thinking → tool_executing rather than going straight to
      // tool_executing. Events arrive synchronously inside one consumer-loop
      // turn so the transient is effectively invisible in the UI; we accept
      // it rather than peek-ahead-and-reorder for parity. (Reverse direction,
      // tool_use then text, is handled by the sticky guard in
      // processNormalizedEvent.)
      for (const block of content) {
        if (block.type === "text" && block.text) {
          const refusal = refusalPossible
            ? claudeProviderRefusal(block.text, options)
            : null;
          if (refusal !== null) {
            yield { kind: "system_text", text: refusal };
            continue;
          }
          // A subagent's own words are input for the agent, which relays
          // what matters in its reply; the SDK forwards them only for a
          // background subagent. Its synthetic notices stay (task 62a7fe97).
          if (!isSynthetic) {
            if (!subagent) yield { kind: "assistant_text", text: block.text };
          } else if (claudeAccessDenied)
            yield {
              kind: "system_text",
              text: block.text,
              claudeAccessDenied: true,
            };
          else
            yield* claudeAuthSignal(
              { kind: "system_text", text: block.text },
              options.provider,
            );
        } else if (block.type === "tool_use") {
          yield {
            kind: "tool_call",
            toolUseId: block.id,
            name: block.name,
            input: (block.input ?? {}) as Record<string, unknown>,
            ...(subagent ? { subagent } : {}),
          };
        } else if (block.type === "thinking" && block.thinking && !subagent) {
          yield { kind: "thinking", text: block.thinking };
        }
      }
      // This model call, for the usage split. The CLI sends one message per
      // block, each with the call's id and the usage of the call's start: its
      // input is whole, its output is not (Claude Code 2.1, probed 2026-12-16).
      const usage = message?.usage;
      if (usage && !subagent && !isSynthetic)
        yield {
          kind: "model_call",
          ...(message.id ? { callId: message.id } : {}),
          inputTokens:
            (usage.input_tokens ?? 0) +
            (usage.cache_read_input_tokens ?? 0) +
            (usage.cache_creation_input_tokens ?? 0),
        };
      break;
    }

    case "user": {
      const content = msg.message?.content;
      if (!Array.isArray(content)) break;
      const subagent = subagentOriginOf(msg);
      for (const block of content) {
        if (block.type !== "tool_result") continue;
        const resultText =
          typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content)
              ? block.content
                  .filter(
                    (c: {
                      type?: string;
                    }): c is { type: "text"; text: string } =>
                      c.type === "text",
                  )
                  .map((c) => c.text)
                  .join("\n")
              : JSON.stringify(block.content);
        // Extract image blocks → save to disk → emit as attachments. Side-
        // effecting, but persistence is a backend-level concern (not
        // orchestration) and the SDK's wire shape is the only place we
        // have the base64 bytes.
        //
        // An image here is one the agent opened for itself, not one it shows
        // the member: the UI draws it inside the step, once the member opens
        // it. To show a file, agents use POST /api/agents/:id/read-file (or
        // /api/cronjobs/:id/runs/:runId/read-file in a schedule run). Codex
        // sends its imageView the same way (codex/items.ts).
        let attachments: Attachment[] | undefined;
        if (Array.isArray(block.content)) {
          const atts: Attachment[] = [];
          type ImageBlock = {
            type: "image";
            source: { type: "base64"; data: string; media_type: string };
          };
          const isImageBlock = (c: unknown): c is ImageBlock => {
            if (!c || typeof c !== "object") return false;
            const o = c as { type?: unknown; source?: { type?: unknown } };
            return o.type === "image" && o.source?.type === "base64";
          };
          for (const c of block.content) {
            if (isImageBlock(c)) {
              const decoded = Buffer.from(c.source.data, "base64");
              const ext = c.source.media_type.split("/")[1] ?? "png";
              const att = imageSink({
                data: decoded,
                mediaType: c.source.media_type,
                suggestedName: `image.${ext}`,
              });
              if (att) atts.push(att);
            }
          }
          if (atts.length > 0) attachments = atts;
        }
        yield {
          kind: "tool_result",
          toolUseId: block.tool_use_id,
          content: resultText,
          attachments,
          isError: block.is_error === true,
          ...(subagent ? { subagent } : {}),
        };
      }
      break;
    }

    case "result": {
      const subtype = msg.subtype;
      const usageField = msg.usage;
      // Only trust usage from success results. Error-subtype results may omit
      // `usage`; coercing to zeros would overwrite the accurate cumulative.
      const usage: TokenUsage | undefined =
        usageField && subtype === "success"
          ? {
              inputTokens: usageField.input_tokens ?? 0,
              outputTokens: usageField.output_tokens ?? 0,
              cacheReadInputTokens: usageField.cache_read_input_tokens ?? 0,
              cacheCreationInputTokens:
                usageField.cache_creation_input_tokens ?? 0,
            }
          : undefined;
      const cost = msg.total_cost_usd as number | undefined;
      if (subtype === "success") {
        yield {
          kind: "turn_completed",
          status: "completed",
          usage,
          cost,
          ...(answersOwnInput(msg) ? { engineInput: true } : {}),
        };
      } else {
        const { errors } = msg;
        const errorText = `Agent stopped: ${subtype}. ${errors?.join(", ") || ""}`;
        const sessionNotFound = claudeSessionNotFound(errors);
        yield* claudeAuthSignal(
          {
            kind: "turn_completed",
            status: "failed",
            usage,
            cost,
            error: errorText,
            ...(sessionNotFound ? { sessionNotFound } : {}),
          },
          options.provider,
        );
      }
      break;
    }

    // tool_progress and other SDK message types: no orchestrator-visible
    // counterpart at v1. State stays at tool_executing from the prior
    // tool_call event.
    default:
      break;
  }
}

// The CLI ran on a notice about background work and answered no message sent
// to it. Two cases: a turn it starts when background work ends, and the empty
// result a resumed process sends when the last one ended with background work
// in a cut turn (CLI checked 2026-12-26). A sent message that the CLI takes
// into such a turn is named by its uuid, and so is a local command (/context),
// whose result has no model call either.
function answersOwnInput(msg: SDKResultSuccess): boolean {
  return (
    msg.origin?.kind === "task-notification" &&
    !msg.user_message_uuid &&
    !msg.user_message_uuids?.length
  );
}

// The CLI's error result for a --resume whose transcript is gone or holds no
// conversation entry (CLI checked 2026-11-15): the id it names.
const CLAUDE_SESSION_NOT_FOUND =
  /^No conversation found with session ID: (\S+)$/;
function claudeSessionNotFound(
  errors: readonly string[] | undefined,
): string | undefined {
  for (const line of errors ?? []) {
    const match = CLAUDE_SESSION_NOT_FOUND.exec(line.trim());
    if (match) return match[1];
  }
  return undefined;
}
