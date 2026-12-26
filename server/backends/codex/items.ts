// Codex thread items as tool cards.

import { readFileSync, statSync } from "fs";
import { basename } from "path";
import type { AgentHost } from "../../agent-host.ts";
import { MAX_READ_FILE_BYTES } from "../../affordance-checks.ts";
import { saveFile } from "../../persistence.ts";
import { mimeTypeForFilename } from "../../mime-types.ts";
import { authSignal } from "../auth-signal.ts";
import type { SubagentOrigin } from "../../../shared/types.ts";
import type { AttachmentSpec, NormalizedEvent } from "../types.ts";
import type { CodexRefusal } from "./safety-hook.ts";
import { safetyDenialEvent } from "../safety-denial.ts";
import { hostForEnv } from "../../member-hosts.ts";
import { REPEAT_REFUSAL_STOP } from "../../repeat-refusal.ts";
import { detectCodexAuthError } from "./provider-errors.ts";

function formatWebSearchAction(action: unknown): string {
  if (!action || typeof action !== "object") return "";
  const a = action as Record<string, unknown>;
  switch (a.type) {
    case "search": {
      const queries = Array.isArray(a.queries)
        ? a.queries.filter((q): q is string => typeof q === "string")
        : [];
      const query = queries.length
        ? queries.join(" | ")
        : typeof a.query === "string"
          ? a.query
          : "";
      return query ? `search: ${query}` : "search";
    }
    case "openPage": {
      const url = typeof a.url === "string" ? a.url : "";
      return url ? `openPage: ${url}` : "openPage";
    }
    case "findInPage": {
      const pattern = typeof a.pattern === "string" ? a.pattern : "";
      const url = typeof a.url === "string" ? a.url : "";
      if (pattern && url) return `findInPage: ${pattern} @ ${url}`;
      return pattern || url ? `findInPage: ${pattern || url}` : "findInPage";
    }
    case "other":
      return "other";
    default:
      return "";
  }
}

// Which child-thread items surface in the parent's transcript. Tool activity
// only, matching Claude subagents: a child's agentMessage/reasoning stays
// internal, and parent-scoped markers (contextCompaction -> `compacted`)
// must never fire from a child.
const SUBAGENT_VISIBLE_ITEMS = new Set([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "webSearch",
]);

export const LATE_TOOL_RESULT_NOTICE =
  "Turn ended before this tool result arrived.";

export function isToolActivityItem(rawItem: unknown): boolean {
  const type = (rawItem as { type?: unknown } | null)?.type;
  return typeof type === "string" && SUBAGENT_VISIBLE_ITEMS.has(type);
}

// Tool items whose card shows at item/started, so a long command has its card
// while it runs. Their started items already carry the card's input. A
// webSearch is not here: its query is empty until item/completed.
const CARD_AT_START_ITEMS = new Set([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "collabAgentToolCall",
]);

// Items that are a tool call. One that starts is a call the Isomux hook let
// through: a refused call starts no item.
export const TOOL_CALL_ITEMS = new Set([
  "collabAgentToolCall",
  "commandExecution",
  "dynamicToolCall",
  "fileChange",
  "imageGeneration",
  "imageView",
  "mcpToolCall",
  "sleep",
  "webSearch",
]);

// The card of a tool item, the same from its started and its completed item.
// Null for an item that is not a tool call.
function toolCallFor(
  item: Record<string, unknown>,
  subagent?: SubagentOrigin,
): Extract<NormalizedEvent, { kind: "tool_call" }> | null {
  const toolUseId = item.id as string;
  const origin = subagent ? { subagent } : {};
  switch (item.type) {
    case "commandExecution": {
      const command = item.command as string | undefined;
      const cwd = item.cwd as string | undefined;
      return {
        kind: "tool_call",
        toolUseId,
        name: "Bash",
        input: cwd ? { command, cwd } : { command },
        ...origin,
      };
    }
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      return {
        kind: "tool_call",
        toolUseId,
        name: "Edit",
        input: { changes },
        ...origin,
      };
    }
    case "mcpToolCall":
      return {
        kind: "tool_call",
        toolUseId,
        name: `mcp__${item.server as string}__${item.tool as string}`,
        input: (item.arguments ?? {}) as Record<string, unknown>,
        ...origin,
      };
    case "webSearch": {
      const query = item.query as string | undefined;
      return {
        kind: "tool_call",
        toolUseId,
        name: "WebSearch",
        input: query ? { query } : {},
        ...origin,
      };
    }
    case "imageView":
      return {
        kind: "tool_call",
        toolUseId,
        name: "Read",
        input: { file_path: item.path },
        ...origin,
      };
    case "collabAgentToolCall": {
      const prompt = typeof item.prompt === "string" ? item.prompt : null;
      const model = typeof item.model === "string" ? item.model : null;
      const receivers = collabReceivers(item);
      return {
        kind: "tool_call",
        toolUseId,
        name: typeof item.tool === "string" ? item.tool : "collabAgent",
        input: {
          ...(prompt ? { prompt } : {}),
          ...(model ? { model } : {}),
          ...(receivers.length ? { threadIds: receivers } : {}),
        },
      };
    }
    default:
      return null;
  }
}

function collabReceivers(item: Record<string, unknown>): string[] {
  return Array.isArray(item.receiverThreadIds)
    ? (item.receiverThreadIds as string[])
    : [];
}

// One bounded line for SubagentOrigin labels (same 200-char cap as
// sanitizeTaskLabel in ../task-label.ts - the UI pill ellipsizes, but the
// metadata is persisted per entry).
function subagentLabel(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

function formatPatchChangeKind(kind: unknown): string {
  if (typeof kind === "string") return kind;
  if (!kind || typeof kind !== "object") return "modified";
  const type = (kind as { type?: unknown }).type;
  if (typeof type !== "string") return "modified";
  if (type !== "update") return type;
  const movePath = (kind as { move_path?: unknown }).move_path;
  return typeof movePath === "string" && movePath.length > 0
    ? `update -> ${movePath}`
    : "update";
}

// The longest wait for an image that an isolated member's host reads.
const CODEX_HOST_IMAGE_MS = 30_000;

// What the items read of their session and send through it.
type CodexItemsSession = {
  // Takes an event in order; enqueueLater keeps the place of one whose
  // content is read first.
  enqueue(ev: NormalizedEvent): void;
  enqueueLater(read: Promise<NormalizedEvent[]>): void;
  // A refused card claims the stderr record with its reason.
  claimRefusalRecord(hookReason: string): void;
  // The folder the thread runs in.
  threadCwd(): string;
};

// The items of one session as chat events, and the child threads they name.
export class CodexItems {
  // Ids of tool items whose card was shown at item/started. Their completed
  // item adds only the result. Not cleared at turn end: codex can complete an
  // item after turn/completed.
  private readonly shownToolCalls = new Set<string>();
  // Child (subagent / review-mode) threads spawned by this thread, keyed by
  // child thread id. Registered from thread/started (parentThreadId === ours),
  // collabAgentToolCall spawns (richest info,
  // overwrites), and subAgentActivity items (set-if-absent). Consulted by
  // the notification filter so a known child's item/completed can surface
  // as subagent tool activity; the value is the SubagentOrigin stamped on
  // those entries. Lives and dies with this session instance, like the
  // thread itself.
  private childThreads = new Map<string, SubagentOrigin>();

  constructor(
    private readonly opts: {
      agentId: string;
      env?: { [key: string]: string | undefined };
    },
    private readonly session: CodexItemsSession,
  ) {}

  // The origin of a known child thread's items.
  child(threadId: string): SubagentOrigin | undefined {
    return this.childThreads.get(threadId);
  }

  // A thread/started that names our thread as its parent.
  addChild(thread: {
    id: string;
    agentNickname?: string | null;
    agentRole?: string | null;
    preview?: string;
  }): void {
    if (this.childThreads.has(thread.id)) return;
    const type = thread.agentNickname ?? thread.agentRole ?? undefined;
    const preview =
      typeof thread.preview === "string" && thread.preview.trim()
        ? subagentLabel(thread.preview)
        : undefined;
    this.childThreads.set(thread.id, {
      parentToolUseId: thread.id,
      ...(type ? { type } : {}),
      ...(preview ? { description: preview } : {}),
    });
  }

  // The cards of a call the Isomux hook refused: its call (unless shown),
  // its refused card, and its result with the reason the model got.
  showRefusal(
    refusal: CodexRefusal,
    entries: Array<{ kind?: unknown; text?: unknown }>,
    subagent?: SubagentOrigin,
    stopped = false,
  ): void {
    const reason = entries
      .filter((entry) => entry.kind === "feedback")
      .map((entry) => (typeof entry.text === "string" ? entry.text : ""))
      .join("\n");
    const { toolUseId, toolName } = refusal;
    const origin = subagent ? { subagent } : {};
    this.session.claimRefusalRecord(reason);
    if (!this.shownToolCalls.delete(toolUseId)) {
      // Run runs in the terminal's folder: a call in another folder names
      // it, and gets no Run (permission-denial.ts).
      const threadCwd = this.session.threadCwd();
      const elsewhere = !!refusal.cwd && refusal.cwd !== threadCwd;
      this.session.enqueue({
        kind: "tool_call",
        toolUseId,
        name: toolName,
        input: elsewhere
          ? { ...refusal.toolInput, workdir: refusal.cwd }
          : refusal.toolInput,
        ...origin,
      });
    }
    // The model gets the hook's reason only; the card also says why the
    // thread stopped.
    this.session.enqueue(
      safetyDenialEvent(
        {
          toolUseId,
          toolName,
          reason: stopped ? `${reason} ${REPEAT_REFUSAL_STOP}` : reason,
        },
        subagent?.parentToolUseId,
      ),
    );
    this.session.enqueue({
      kind: "tool_result",
      toolUseId,
      content: reason,
      isError: true,
      ...origin,
    });
  }

  // Shows the card of a tool item at item/started (CARD_AT_START_ITEMS).
  // True when it emitted a card.
  translateStartedItem(rawItem: unknown, subagent?: SubagentOrigin): boolean {
    const item = rawItem as Record<string, unknown>;
    const type = item?.type as string;
    if (!CARD_AT_START_ITEMS.has(type)) return false;
    if (subagent && !SUBAGENT_VISIBLE_ITEMS.has(type)) return false;
    const toolUseId = item.id as string;
    if (this.shownToolCalls.has(toolUseId)) return false;
    const call = toolCallFor(item, subagent);
    if (!call) return false;
    this.shownToolCalls.add(toolUseId);
    this.session.enqueue(call);
    return true;
  }

  // The card of a completed tool item, unless item/started showed it.
  // Returns the item id, which the result carries.
  private showToolCall(
    item: Record<string, unknown>,
    subagent?: SubagentOrigin,
  ): string {
    const toolUseId = item.id as string;
    if (!this.shownToolCalls.delete(toolUseId)) {
      const call = toolCallFor(item, subagent);
      if (call) this.session.enqueue(call);
    }
    return toolUseId;
  }

  translateCompletedItem(rawItem: unknown, subagent?: SubagentOrigin): void {
    // ThreadItem union is too broad (~20 variants) to model exactly here.
    // Cast to a loose Record so per-branch field reads stay typed without
    // committing to the generated schema.
    const item = rawItem as Record<string, unknown>;
    // `subagent` set = this item came from a child thread.
    // Only tool activity surfaces from there - see SUBAGENT_VISIBLE_ITEMS.
    if (subagent && !SUBAGENT_VISIBLE_ITEMS.has(item?.type as string)) return;
    switch (item?.type) {
      case "agentMessage": {
        // Codex 0.170 adds `moderation` (show, hide or block) from the
        // provider's ChatGPT moderation metadata, for how ChatGPT presents a
        // recovered answer. Codex's own TUI ignores it and shows the text, and
        // Isomux does the same.
        const text = item.text as string | undefined;
        if (text) this.session.enqueue({ kind: "assistant_text", text });
        break;
      }
      case "reasoning": {
        const summary = Array.isArray(item.summary)
          ? item.summary.join("\n")
          : "";
        const content = Array.isArray(item.content)
          ? item.content.join("\n")
          : "";
        const joined = [summary, content].filter(Boolean).join("\n\n");
        if (joined) this.session.enqueue({ kind: "thinking", text: joined });
        break;
      }
      case "commandExecution": {
        const aggregatedOutput = item.aggregatedOutput as string | undefined;
        const exitCode = item.exitCode as number | undefined;
        const durationMs = item.durationMs as number | undefined;
        const toolUseId = this.showToolCall(item, subagent);
        const content =
          (aggregatedOutput ?? "") +
          (exitCode != null ? `\n(exit code ${exitCode})` : "");
        this.session.enqueue({
          kind: "tool_result",
          toolUseId,
          content,
          durationMs: durationMs ?? undefined,
          isError: exitCode != null && exitCode !== 0,
          ...(subagent ? { subagent } : {}),
        });
        break;
      }
      case "fileChange": {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const summary = (changes as { path?: string; kind?: unknown }[])
          .map((c) => `${c.path ?? "?"} (${formatPatchChangeKind(c.kind)})`)
          .join("\n");
        const status = item.status as string | undefined;
        const toolUseId = this.showToolCall(item, subagent);
        this.session.enqueue({
          kind: "tool_result",
          toolUseId,
          content: `${summary}\n\nstatus: ${status ?? "unknown"}`,
          isError:
            status != null && status !== "completed" && status !== "applied",
          ...(subagent ? { subagent } : {}),
        });
        break;
      }
      case "mcpToolCall": {
        const durationMs = item.durationMs as number | undefined;
        const toolUseId = this.showToolCall(item, subagent);
        const result = item.result;
        const error = item.error;
        const content = error
          ? `Error: ${JSON.stringify(error)}`
          : JSON.stringify(result ?? {});
        this.session.enqueue({
          kind: "tool_result",
          toolUseId,
          content,
          durationMs: durationMs ?? undefined,
          isError: !!error,
          ...(subagent ? { subagent } : {}),
        });
        break;
      }
      case "webSearch": {
        const actionSummary = formatWebSearchAction(item.action);
        const toolUseId = this.showToolCall(item, subagent);
        this.session.enqueue({
          kind: "tool_result",
          toolUseId,
          content: actionSummary,
          isError: false,
          ...(subagent ? { subagent } : {}),
        });
        break;
      }
      // The proposed plan of plan mode. It is the answer of the turn, so it
      // shows as an agent message.
      case "plan": {
        const text = item.text as string | undefined;
        if (text) this.session.enqueue({ kind: "assistant_text", text });
        break;
      }
      case "imageView": {
        // The agent opened the picture for itself, so it is a step.
        const toolUseId = this.showToolCall(item, subagent);
        const viewed = (att: AttachmentSpec | null): NormalizedEvent => ({
          kind: "tool_result",
          toolUseId,
          content: att
            ? ""
            : `Codex viewed an image, but Isomux could not display it.`,
          ...(att ? { attachments: [att] } : {}),
          isError: false,
        });
        const host = hostForEnv(this.opts.env);
        if (host.kind !== "local") {
          this.session.enqueueLater(
            this.attachmentFromHost(host, item.path).then((att) => [
              viewed(att),
            ]),
          );
          break;
        }
        this.session.enqueue(viewed(this.attachmentFromPath(item.path)));
        break;
      }
      case "imageGeneration": {
        const generated = (att: AttachmentSpec | null): NormalizedEvent[] => {
          if (att) {
            const title =
              typeof item.revisedPrompt === "string" &&
              item.revisedPrompt.trim()
                ? item.revisedPrompt
                : att.originalName;
            return [{ kind: "file_view", title, attachments: [att] }];
          }
          if (item.status === "failed") {
            const result = typeof item.result === "string" ? item.result : "";
            return authSignal(
              {
                kind: "system_text",
                text: result
                  ? `Codex image generation failed: ${result}`
                  : `Codex image generation failed.`,
              },
              detectCodexAuthError,
            );
          }
          return [
            {
              kind: "system_text",
              text: `Codex generated an image, but Isomux could not display it.`,
            },
          ];
        };
        const host = hostForEnv(this.opts.env);
        if (host.kind !== "local") {
          this.session.enqueueLater(
            this.attachmentFromHost(host, item.savedPath).then(generated),
          );
          break;
        }
        for (const ev of generated(this.attachmentFromPath(item.savedPath)))
          this.session.enqueue(ev);
        break;
      }
      case "contextCompaction":
        this.session.enqueue({ kind: "compacted" });
        break;
      // The parent's collab tool call (spawnAgent / sendInput / resumeAgent /
      // wait / closeAgent) - the codex counterpart of Claude's Task card.
      // Rendered as a normal tool card under the codex tool
      // name, and a spawn's receiver threads are registered as children so
      // their own tool items surface. The card can show at item/started; the
      // registration waits for completion, where the receiver ids exist.
      case "collabAgentToolCall": {
        const toolUseId = item.id as string;
        const status = item.status as string | undefined;
        const prompt = typeof item.prompt === "string" ? item.prompt : null;
        const model = typeof item.model === "string" ? item.model : null;
        const receivers = collabReceivers(item);
        if (item.tool === "spawnAgent") {
          for (const childId of receivers) {
            if (typeof childId !== "string" || !childId) continue;
            // Merge with any earlier thread/started registration: keep its
            // nickname/role as the type (beats a model slug as the pill
            // label), take the spawn's prompt as the description.
            const prev = this.childThreads.get(childId);
            const type = prev?.type ?? model ?? undefined;
            const description = prompt
              ? subagentLabel(prompt)
              : prev?.description;
            this.childThreads.set(childId, {
              parentToolUseId: toolUseId,
              ...(type ? { type } : {}),
              ...(description ? { description } : {}),
            });
          }
        }
        this.showToolCall(item);
        const states = item.agentsStates as
          | Record<
              string,
              { status?: string; message?: string | null } | undefined
            >
          | null
          | undefined;
        const stateLines = states
          ? Object.entries(states).map(
              ([tid, st]) =>
                `${tid}: ${st?.status ?? "?"}${st?.message ? ` - ${st.message}` : ""}`,
            )
          : [];
        this.session.enqueue({
          kind: "tool_result",
          toolUseId,
          content: [`status: ${status ?? "unknown"}`, ...stateLines].join("\n"),
          isError: status === "failed",
        });
        break;
      }
      // Subagent lifecycle markers on the parent thread. No card of their
      // own (the collab card + the child's surfaced tool items carry the
      // visibility), but they name the child thread id - so they double as
      // a registration path for spawns with no collab call (e.g. agent-file
      // thread spawns). Set-if-absent: never clobber richer labels.
      case "subAgentActivity": {
        const childId =
          typeof item.agentThreadId === "string" ? item.agentThreadId : null;
        if (childId && !this.childThreads.has(childId)) {
          const path = typeof item.agentPath === "string" ? item.agentPath : "";
          const name = path ? basename(path).replace(/\.[^.]*$/, "") : "";
          this.childThreads.set(childId, {
            parentToolUseId: (item.id as string) || childId,
            ...(name ? { type: name } : {}),
          });
        }
        break;
      }
      // userMessage, hookPrompt, dynamicToolCall, sleep, enteredReviewMode,
      // exitedReviewMode: ignored at v1.
      default:
        break;
    }
  }

  // imageView and imageGeneration of an isolated member's session: the
  // image is read through their host, at most MAX_READ_FILE_BYTES and within
  // CODEX_HOST_IMAGE_MS, so the kernel refuses what the member cannot read.
  private async attachmentFromHost(
    host: AgentHost,
    rawPath: unknown,
  ): Promise<AttachmentSpec | null> {
    if (typeof rawPath !== "string" || !rawPath.startsWith("/")) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const read = (async () => {
        const st = await host.fs.stat(rawPath);
        if (st.type !== "file" || st.size > MAX_READ_FILE_BYTES) return null;
        return host.fs.readBytes(rawPath, MAX_READ_FILE_BYTES);
      })();
      read.catch(() => {});
      const data = await Promise.race([
        read,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CODEX_HOST_IMAGE_MS);
        }),
      ]);
      if (!data) return null;
      return saveFile(
        this.opts.agentId,
        data,
        mimeTypeForFilename(rawPath),
        basename(rawPath),
      );
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private attachmentFromPath(rawPath: unknown): AttachmentSpec | null {
    if (typeof rawPath !== "string" || rawPath.length === 0) return null;
    try {
      const st = statSync(rawPath);
      if (!st.isFile()) return null;
      return saveFile(
        this.opts.agentId,
        readFileSync(rawPath),
        mimeTypeForFilename(rawPath),
        basename(rawPath),
      );
    } catch {
      return null;
    }
  }
}
