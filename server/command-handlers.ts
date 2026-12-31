import type {
  Attachment,
  AgentInfo,
  AgentChoiceInteractionKind,
  AgentState,
  AgentBackendType,
  LogEntry,
  LogEntryMetadata,
  OfficeSettings,
  QueuedMessage,
  RoomWire,
  SessionInfo,
  UserRecord,
} from "../shared/types.ts";
import { memberFolderHost } from "./agent-folder.ts";
import { fetchProjectSkillPrompt } from "./member-project-skills.ts";
import {
  fetchUserSkillPrompt,
  type UserSkillScanInput,
} from "./member-user-skills.ts";
import { SKILL_NAME } from "./project-skill-scan.ts";
import { hostFor } from "./member-hosts.ts";
import { agentDiff } from "./agent-diff.ts";
import type { AgentHostWork } from "./agent-host-work.ts";
import type { ApiTokenLimits } from "../shared/api-token-limits.ts";
import { ENGINE_NAMES, ordinaryRooms } from "../shared/types.ts";
import { isTopicSource, sessionResumeLabel } from "../shared/session-label.ts";
import { isBackSeat } from "../shared/desks.ts";
import { english } from "./i18n.ts";
import { errorText } from "./localized-error.ts";
import { getUserByName, listUsers } from "./users.ts";
import { roomsForMember } from "./room-order.ts";
import { allHandsRoomIds } from "./all-hands-rooms.ts";
import {
  joinLogText,
  logParts,
  msg,
  renderLogText,
  type ChoiceInput,
  type LogMessage,
  type LogPart,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { COMMAND_DESCRIPTION_KEYS } from "../shared/i18n/command-keys.ts";
import { keyFrom } from "../shared/i18n/translate.ts";
import type { OfficeEvent } from "../shared/office-state.ts";
import {
  effortLevelsFor,
  familyDisplayLabel,
  effortLabelParam,
  knownModelFamiliesFor,
} from "../shared/types.ts";
import { formatPrefix } from "../shared/identity.ts";
import { listAgentSessions, loadAgentHistory } from "./persistence.ts";
import { tildifyCwd } from "./cwd-utils.ts";
import {
  commands,
  runsOnEngine,
  unsupportedMessage,
  type CommandConfig,
} from "./commands.ts";
import { listCronjobs } from "./cronjob-manager.ts";
import {
  cronjobFactsFor,
  cronjobVisibleTo,
  type CronjobViewer,
} from "./cronjob-visibility.ts";
import type { VisibilityMemo } from "./policy/visibility.ts";
import {
  resolveSkillPrompt,
  type MemberSkillPrompts,
  type UserSkillRoot,
} from "./skills.ts";
import { rewriteOpenCodeOfficeCommands } from "./system-prompt.ts";
import { recordSkillUse } from "./skill-usage.ts";
import { renderUsageReport, usageAudienceForUser } from "./usage-report.ts";
import { aggregateOnly, type StorageUsage } from "./storage-usage.ts";
import { renderStorageReport, type AgentLabel } from "./storage-report.ts";
import {
  resolveEditorPath,
  openFile as openEditorFile,
} from "./file-editor.ts";
import {
  SessionSwappedError,
  awaitsMemberAnswer,
  inMultiStepFlow,
  type ManagedAgent,
  type ManualHandoffRequest,
  type AgentEvent,
  type EnqueueResult,
} from "./internal-types.ts";
import { runAgentTurn } from "./agent-turn.ts";
import { handlerRoute } from "./command-areas.ts";
import { officeAnsweredMeta } from "./command-echo.ts";
import type { DirectSend } from "./message-queue.ts";
import { sentTimeStamp } from "./sent-time.ts";
import {
  endAttempt,
  waitOn,
  type DeliveryAttempt,
} from "./delivery-attempt.ts";
import { openSend, queueGoesFirst, type UntakenSend } from "./untaken-send.ts";
import type { SessionPluginReload } from "./backends/types.ts";
import { directInputCapped } from "./member-usage-cap.ts";
import { modelListingLabel } from "./model-listing-label.ts";

export const DOCS_URL = "https://isomux.com/docs";
// The Skills page route (ui/routes.ts). Relative, so it opens on the office
// the reader is on.
export const SKILLS_PAGE_PATH = "/skills";
const EDIT_USAGE = "`/isomux-edit <path>`";
const RENAME_USAGE = "`/rename <topic>`";
type HandlerFn = (
  agentId: string,
  managed: ManagedAgent,
  args: string[],
  rawText: string,
  username?: string,
  device?: string,
  // The clientMessageId of the send.
  attemptId?: string,
  // The files sent with the command. Only a command whose CommandConfig has
  // `attachments: true` gets any.
  attachments?: Attachment[],
  // The sender's limits (a member pack or a limited API token); undefined =
  // full access.
  limits?: ApiTokenLimits,
) => Promise<boolean>;

// The leading newline is layout, so it stays in code; only the sentence is
// a message.
function choiceInstruction(kind: AgentChoiceInteractionKind): LogPart[] {
  if (kind === "resume") return ["\n", msg("choices.resume.instruction")];
  if (kind === "cronjob") return ["\n", msg("choices.cronjob.instruction")];
  return ["\n", msg("choices.model.instruction")];
}

// One numbered row of a picker's typed-reply fallback.
function choiceLine(choice: ChoiceInput, index: number): LogPart[] {
  return joinLogText([
    `  ${index + 1}. `,
    choice.label,
    choice.current ? [" ", msg("common.current")] : "",
  ]);
}

// A session's label in a /resume list: its topic or first message, else the
// catalog's word for a conversation with neither.
function resumeLabel(
  session: Pick<SessionInfo, "topic" | "firstUserMessage">,
): LogText {
  return sessionResumeLabel(session, "") || msg("common.untitledConversation");
}

function buildMeta(
  username?: string,
  device?: string,
): Record<string, unknown> | undefined {
  if (!username && !device) return undefined;
  const meta: Record<string, unknown> = {};
  if (username) meta.username = username;
  if (device) meta.device = device;
  return meta;
}

// Collapse alias entries into their canonical for display. Each output
// group carries the full name list (canonical + aliases) and a shared
// description. Used by /help to render e.g. `/diff (or /isomux-diff)`
// instead of two separate lines for the same handler.
type AliasItem = { name: string; description?: LogText; aliasFor?: string };
type AliasGroup = { names: string[]; description?: LogText };
function groupByAlias(items: AliasItem[]): AliasGroup[] {
  const canonicalIndex = new Map<string, AliasGroup>();
  for (const it of items) {
    if (it.aliasFor) continue;
    canonicalIndex.set(it.name, {
      names: [it.name],
      description: it.description,
    });
  }
  // An alias pointing at an unknown canonical falls back to standing alone
  // rather than disappearing silently.
  for (const it of items) {
    if (!it.aliasFor) continue;
    const target = canonicalIndex.get(it.aliasFor);
    if (target) {
      target.names.push(it.name);
    } else {
      canonicalIndex.set(it.name, {
        names: [it.name],
        description: it.description,
      });
    }
  }
  return Array.from(canonicalIndex.values());
}

// Render one alias group as a single bullet line. Shortest name leads
// (friendlier shorthand reads first); the rest go in parens.
function formatAliasGroup(names: string[], description?: LogText): LogPart[] {
  const sorted = [...names].sort((a, b) => a.length - b.length);
  const primary = `\`/${sorted[0]}\``;
  const others = sorted.slice(1).map((n) => `\`/${n}\``);
  const head =
    others.length > 0
      ? msg("commands.help.aliasGroup", { primary, others: others.join(", ") })
      : primary;
  return joinLogText([
    "  ",
    head,
    description ? [" - ", ...logParts(description)] : "",
  ]);
}

// What a slash command became. true: handled here, nothing goes to the
// engine. false: not handled; sendMessage sends the text as a normal message.
// "native": the engine runs it (CommandConfig.native, or a command the engine
// reports); sendMessage sends the text exactly as typed, or queues it as a
// native item while the agent is busy.
export type SlashCommandResult = boolean | "native";

// Who runs a command: a member (or a member's API token) or an agent. A
// handler only ever runs for a member; an agent sender reaches only a skill or
// an engine command (POST /api/agents/:id/command).
export type CommandSender = Extract<
  QueuedMessage["sender"],
  { kind: "user" } | { kind: "agent" }
>;

// What `/<cmd>` is on one agent, with no side effects. handleSlashCommand
// dispatches on it for a member's typed command; runCommand for the route.
export type SlashResolution =
  // An Isomux command that Isomux runs itself (CommandConfig.handler).
  | { kind: "handler"; handler: string }
  // A skill, expanded to the prompt the engine reads.
  | { kind: "skill"; prompt: string }
  // A command the engine runs itself (CommandConfig.native on this engine,
  // or a command the engine reports).
  | { kind: "native" }
  // A native command that this agent's engine does not run.
  | { kind: "engine_unsupported"; engines: AgentBackendType[] }
  // A command Isomux knows and does not support.
  | { kind: "unsupported" }
  | { kind: "unknown" }
  // An isolated member's skill files could not be read.
  | { kind: "unreadable" };

// What runCommandTurn did with a command: ran it now, or queued it behind
// the running turn, or could not queue it (the line is in the chat).
type CommandTurnOutcome =
  | { kind: "ran" }
  | { kind: "queued"; messageId: string }
  | { kind: "queue_failed"; status: number; error: string };

// The outcome of POST /api/agents/:id/command.
export type RunCommandResult =
  | { ok: true; ran: true }
  | { ok: true; queued: true; messageId: string }
  | {
      ok: false;
      status: 404 | 409 | 422 | 429 | 500;
      code: string;
      message: string;
      detail?: Record<string, unknown>;
    };

interface HandlerDeps {
  // State accessors are live references, read at call time.
  agents: Map<string, ManagedAgent>;
  // What runs for an agent on its host (agent-host-work.ts).
  hostWork?: Pick<AgentHostWork, "run">;
  getRooms: () => RoomWire[];
  // roomId is the room authority; this gives the room object.
  roomById: (roomId: string) => RoomWire | undefined;
  // The office's room access rule (isomux-office.ts canAccess) and lobby test.
  canAccessRoom: (user: UserRecord, roomId: string) => boolean;
  isLobbyRoom: (roomId: string) => boolean;
  getOfficeConfig: () => OfficeSettings;
  logCache: Map<string, LogEntry[]>;

  emit: (event: AgentEvent) => void;
  addLogEntry: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
    extra?: Partial<Pick<LogEntry, "diff" | "file" | "terminal">>,
  ) => void;
  emitEphemeralLog: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    extra?: Partial<Pick<LogEntry, "diff" | "file">>,
  ) => void;
  updateState: (agentId: string, state: AgentState) => void;
  // The office answered a command: the agent waits for the member, unless it
  // is in a turn. A command never makes a working agent look at rest.
  commandAnswered: (agentId: string) => void;
  updateAgent: (agentId: string, changes: Partial<AgentInfo>) => OfficeEvent[];
  beginTurn: (
    agentId: string,
    opts: { memberIds: string[]; callFrom: string | null },
  ) => void;
  openChoiceInteraction: (
    agentId: string,
    kind: AgentChoiceInteractionKind,
    title: LogText,
    instruction: LogText,
    choices: readonly ChoiceInput[],
  ) => void;

  // Login-instructions helper. Wraps agentLoginInstructions + per-backend
  // dispatch in agent-manager so the /login handler can render the same
  // explanatory text + [Copy to terminal] cards an auth-error path would.
  emitLoginInstructionsFor: (
    agentId: string,
    managed: ManagedAgent,
    // The person who typed /login: their role decides whether they get the
    // office sign-in.
    username?: string,
  ) => void;
  emitLogoutAffordanceFor: (
    agentId: string,
    managed: ManagedAgent,
    username?: string,
  ) => Promise<void>;

  // POST new-conversation's reset, which the typed /clear (also /reset, /new)
  // runs too. The empty chat is the confirmation (Nil, 2026-09-13).
  newConversation: (agentId: string) => Promise<void>;
  // The typed /handoff: echoes `rawText`, then arms the server's handoff (one
  // brief turn, then a fresh session with the brief), or writes the line that
  // says why not. agent-manager requestHandoff.
  requestHandoff: (
    agentId: string,
    rawText: string,
    request: ManualHandoffRequest,
    attemptId?: string,
  ) => void;
  persistAll: () => void;
  // A skill turn whose session ended or changed before the backend took it
  // goes back in the queue for the next session (message-queue
  // requeueSwappedSend). Returns whether `err` was that case.
  requeueSwappedSend: (
    agentId: string,
    err: unknown,
    direct: DirectSend,
    send: UntakenSend,
  ) => boolean;
  // Puts back a skill turn the engine refused before it took it
  // (message-queue requeueDirectSend).
  requeueDirectSend: (
    agentId: string,
    direct: DirectSend,
    send: UntakenSend,
    resend: { echoed: boolean },
  ) => void;
  // The delivery attempt of a command (message-queue openDirectAttempt).
  openDirectAttempt: (
    agentId: string,
    managed: ManagedAgent,
    direct: DirectSend,
    echoed: () => boolean,
  ) => DeliveryAttempt;
  // The end of a command's send (message-queue closeSend).
  closeSend: (
    agentId: string,
    managed: ManagedAgent,
    send: UntakenSend,
  ) => void;
  // The chat metadata of an agent sender (message-queue senderMeta).
  senderMeta: (
    sender: QueuedMessage["sender"],
  ) => Record<string, unknown> | undefined;
  // The text the model reads for a command an agent sent: the same bytes
  // the queue delivers for it after a turn (message-queue queuedItemText).
  commandItemText: (
    agentId: string,
    sender: CommandSender,
    rawText: string,
    sdkText: string,
    sentAt: number,
  ) => string;
  // MessageQueueDeps.timeZoneOf.
  timeZoneOf: (agentId: string) => string;
  // Wake a DORMANT agent so a skill's turn has a live session to send on (lazy
  // restore). Returns true if a session is ready; false if starting one failed
  // (an error was already logged and the agent moved to "error"), in which case
  // the caller must stop. Caller must gate on `managed.info.dormant` - a
  // genuinely-broken (non-dormant) session is left to surface its own error.
  // An OpenCode agent with no model gets the default before a wake. False:
  // none could be set, an error line is written and the agent is in "error".
  fillUnsetModel: (agentId: string, managed: ManagedAgent) => Promise<boolean>;
  // Whether fillUnsetModel has work: the caller awaits only then.
  modelUnset: (managed: ManagedAgent) => boolean;
  wakeDormantSession: (
    agentId: string,
    managed: ManagedAgent,
    rawText: string,
    username?: string,
    device?: string,
    // The echo's metadata when it is not the member's (an agent sender).
    meta?: Record<string, unknown>,
  ) => boolean;
  // The account check at a turn start (server/provider-fallback.ts): moves
  // the agent to the sign-in its member's fallback wants before the turn
  // takes the session.
  // null when there is nothing to check.
  alignAccount: (
    agentId: string,
    managed: ManagedAgent,
    attempt: DeliveryAttempt,
  ) => Promise<unknown> | null;
  // What the agent's next session start waits for, or null
  // (server/agent-affordances.ts).
  mcpWaitOf: (managed: ManagedAgent) => Promise<void> | null;
  // A rejected turn, after the caller handled its session swaps: the same
  // lines and end state as a member's send (agent-manager ownedTurnFailure).
  // `frame` words an error it cannot classify.
  turnFailure: (
    agentId: string,
    managed: ManagedAgent,
    err: unknown,
    opts: {
      username?: string;
      label: string;
      frame: (error: LogMessage | string) => LogText;
      requeue?: () => void;
    },
  ) => void;
  // The office's disk-usage measurement, FULL (per-agent detail included) -
  // the same call GET /api/storage/usage makes, memoized for 30s. Injected
  // rather than imported so the /isomux-storage access-control branches can be
  // pinned without walking a real state root, and so the refusal path can be
  // proven not to measure at all.
  getStorageUsage: () => StorageUsage;
  userSkillRootsFor: (managed: ManagedAgent) => UserSkillRoot[];
  claudeConfigDirFor: (managed: ManagedAgent) => string;
  // The Claude families limited in the agent owner's env (env-loader
  // limitedClaudeFamiliesForUserId).
  limitedClaudeFamiliesFor: (managed: ManagedAgent) => string[];
  // Whether the agent's engine has a native plan mode.
  planModeAvailable: (managed: ManagedAgent) => boolean;
  // Turns the engine's plan mode on or off: the live session now, and every
  // later session through ManagedAgent.planMode. Rejects when the engine
  // refuses, leaving the flag as it was.
  setPlanMode: (managed: ManagedAgent, on: boolean) => Promise<void>;
  // A typed topic for the agent's session (agentManager.setTopic).
  setTopic: (agentId: string, topic: string) => void;
  // Labels the conversation again, as the header's refresh button does.
  regenerateTopic: (agentId: string) => void;
  // The agent's Skill menu, discovered again now and sent to clients.
  refreshSkillMenu: (agentId: string) => void;
  // What an isolated member's runner reads for the agent's user, plugin and
  // synced skills (agent-skills.ts); null for any other agent.
  memberUserSkillInput: (managed: ManagedAgent) => UserSkillScanInput | null;
  // Asks the agent's engine to load its plugins and config again. Throws
  // when the engine has no reload.
  reloadEnginePlugins: (
    managed: ManagedAgent,
  ) => Promise<"reloaded" | "pending">;
  // A turn of the command's own starts: what continues an earlier turn goes.
  dropQueuedContinues: (agentId: string, managed: ManagedAgent) => void;
  // Defer-to-queue path for slash commands that arrive while the agent is busy.
  enqueueMessage: (
    agentId: string,
    msg: {
      sender: QueuedMessage["sender"];
      text: string;
      sdkText?: string;
      native?: boolean;
      attachments?: Attachment[];
      memberAttemptId?: string;
    },
  ) => EnqueueResult;
}

// The agent runs a turn, or is about to. An armed automatic handoff counts
// as busy, as in sendMessage.
function turnRunning(managed: ManagedAgent): boolean {
  const state = managed.info.state;
  return (
    state === "thinking" ||
    state === "tool_executing" ||
    managed.sessionManager.pendingTurn !== null ||
    managed.autoHandoffPhase !== null
  );
}

export function createCommandHandling(deps: HandlerDeps) {
  const commandHandlers: Record<string, HandlerFn> = {
    async clear(
      agentId,
      _managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      // The same reset as POST new-conversation: the agent goes dormant until
      // the next message, and the queue goes to the fresh session.
      try {
        await deps.newConversation(agentId);
      } catch (err) {
        deps.emitEphemeralLog(
          agentId,
          "error",
          msg("commands.clear.failed", { error: errorText(err) }),
        );
        deps.updateState(agentId, "error");
      }
      return true;
    },

    async handoff(
      agentId,
      _managed,
      args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const note = args.join(" ");
      deps.requestHandoff(
        agentId,
        rawText,
        {
          ...(username ? { username } : {}),
          ...(device ? { device } : {}),
          ...(note ? { note } : {}),
          sentAt: Date.now(),
        },
        attemptId,
      );
      return true;
    },

    async context(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);
      const headerLines = (u: {
        model: string;
        totalTokens: number;
        maxTokens: number;
        percentage: number;
      }): LogText[] => {
        const pct = Math.round(u.percentage);
        const barLen = 30;
        // Clamped into [0, barLen]: a reading outside 0-100% (a backend
        // reporting a stale window) otherwise hands String.repeat a negative
        // count and throws, taking /context down
        // entirely. The percentage itself stays unclamped -- it sits next to
        // the raw token counts, so capping it at 100% would contradict them.
        const filled = Math.max(
          0,
          Math.min(barLen, Math.round((barLen * u.percentage) / 100)),
        );
        const bar = "█".repeat(filled) + "░".repeat(barLen - filled);
        return [
          msg("commands.context.header", {
            model: u.model,
            used: { number: u.totalTokens },
            max: { number: u.maxTokens },
            percent: pct,
          }),
          `\`${bar}\``,
        ];
      };
      // No live session (released while idle, or never started), or the live
      // read fails: fall back to the last committed snapshot - the same
      // reading the battery pill shows. Reading the snapshot
      // does NOT wake a dormant session.
      const snapshotFallback = (
        note?: (age: LogMessage) => LogMessage,
      ): boolean => {
        const snap = managed.contextUsage;
        if (!snap) return false;
        const lines: LogText[] = [...headerLines(snap)];
        if (note) {
          const ageMs = Date.now() - snap.sampledAtMs;
          const ageMin = Math.round(ageMs / 60_000);
          const age =
            ageMin < 1
              ? msg("commands.context.ageUnderMinute")
              : ageMin < 60
                ? msg("commands.context.ageMinutes", { minutes: ageMin })
                : msg("commands.context.ageHoursMinutes", {
                    hours: Math.floor(ageMin / 60),
                    minutes: ageMin % 60,
                  });
          lines.push("", note(age));
        }
        deps.addLogEntry(agentId, "system", joinLogText(lines, "\n"));
        return true;
      };
      if (!managed.sessionManager.session) {
        // Released-while-idle renders IDENTICALLY to the live case (no
        // lifecycle note - remaining context doesn't change when the session
        // process is released).
        if (snapshotFallback()) return true;
        deps.addLogEntry(agentId, "system", msg("commands.context.noSession"));
        return true;
      }
      try {
        const ctx = await managed.sessionManager.session.getContextUsage();
        if (!ctx) {
          if (
            snapshotFallback((age) =>
              msg("commands.context.staleUnavailable", { age }),
            )
          )
            return true;
          deps.addLogEntry(
            agentId,
            "system",
            msg("commands.context.unavailable"),
          );
          return true;
        }
        const lines: LogText[] = [...headerLines(ctx)];

        if ((ctx.categories?.length ?? 0) > 0 && ctx.categories) {
          lines.push("");
          for (const cat of ctx.categories) {
            if (cat.tokens > 0) {
              const catPct = (cat.tokens / ctx.maxTokens) * 100;
              lines.push([
                "  ",
                msg("commands.context.category", {
                  name: cat.name,
                  tokens: { number: cat.tokens },
                  percent: { number: catPct, digits: 1 },
                }),
              ]);
            }
          }
        }

        if ((ctx.memoryFiles?.length ?? 0) > 0 && ctx.memoryFiles) {
          lines.push(["\n", msg("commands.context.memoryFiles")]);
          for (const f of ctx.memoryFiles) {
            lines.push([
              "  ",
              msg("commands.context.memoryFile", {
                path: f.path,
                tokens: { number: f.tokens },
              }),
            ]);
          }
        }

        if (
          (ctx.systemPromptSections?.length ?? 0) > 0 &&
          ctx.systemPromptSections
        ) {
          lines.push(["\n", msg("commands.context.systemPrompt")]);
          for (const s of ctx.systemPromptSections) {
            lines.push([
              "  ",
              msg("commands.context.systemPromptSection", {
                name: s.name,
                tokens: { number: s.tokens },
              }),
            ]);
          }
        }

        if (ctx.isAutoCompactEnabled && ctx.autoCompactThreshold) {
          const compactPct = Math.round(
            (ctx.autoCompactThreshold / ctx.maxTokens) * 100,
          );
          lines.push([
            "\n",
            msg("commands.context.autoCompact", {
              percent: compactPct,
              tokens: { number: ctx.autoCompactThreshold },
            }),
          ]);
        }

        deps.addLogEntry(agentId, "system", joinLogText(lines, "\n"));
      } catch (err) {
        if (
          snapshotFallback((age) =>
            msg("commands.context.staleFailed", { age }),
          )
        )
          return true;
        deps.addLogEntry(
          agentId,
          "system",
          msg("commands.context.failed", { error: errorText(err) }),
        );
      }
      return true;
    },

    async help(agentId, managed, _args, rawText, username, device, attemptId) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);

      // The Receptionist pointer and the docs link lead: anything conceptual is
      // a question for the Receptionist, so a reader meets that before the
      // reference material they came for.
      const lines: LogText[] = [
        msg("commands.help.receptionist"),
        msg("commands.help.docs", { url: DOCS_URL }),
        // Skills are listed on the Skills page, not here (Nil, 2026-10-12).
        msg("commands.help.skills", { url: SKILLS_PAGE_PATH }),
      ];

      // Collapse aliased entries (e.g. `/diff` aliasFor `/isomux-diff`) into a
      // single line. The friendlier shorthand leads.
      // A config command's words come from the catalog, keyed by its name; the
      // wire carries no description for one (server/commands.ts). A name the
      // catalog does not know is a backend-reported command, which keeps
      // whatever description it arrived with.
      const cmdGroups = groupByAlias(
        managed.slashCommands.map((c) => {
          const key = keyFrom(COMMAND_DESCRIPTION_KEYS, c.name);
          return {
            name: c.name,
            description: key ? msg(key) : c.description,
            aliasFor: c.aliasFor,
          };
        }),
      );
      const cmdList = joinLogText(
        cmdGroups.map((g) => formatAliasGroup(g.names, g.description)),
        "\n",
      );
      lines.push(joinLogText([msg("commands.help.commands"), "\n", cmdList]));

      // The body is English for agents and older clients, and its parts are
      // worded by each reader's UI (helpContentMessage, task c37a7365).
      const body = joinLogText(lines, "\n");
      deps.addLogEntry(agentId, "system", msg("commands.help.header"), {
        helpContent: renderLogText(english, body),
        helpContentMessage: body,
      });
      deps.commandAnswered(agentId);
      return true;
    },

    async resume(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      const sessions = listAgentSessions(agentId);
      if (sessions.length === 0) {
        deps.emitEphemeralLog(agentId, "system", msg("commands.resume.none"));
        deps.commandAnswered(agentId);
        return true;
      }
      const lines: LogText[] = [[msg("commands.resume.header"), "\n"]];
      const pickable: typeof sessions = [];
      for (const s of sessions.slice(0, 20)) {
        const date = msg("common.date", {
          date: { time: s.lastModified, shape: "monthDayTime" },
        });
        const label = joinLogText([s.forked ? "↳ " : "", resumeLabel(s)]);
        // cwd is a property of the session - surface it so the user sees which
        // directory each session will resume into (it can differ per session).
        // Abbreviate the home prefix to `~` to save horizontal space.
        const cwdStr = s.cwd ? `  ${tildifyCwd(s.cwd)}` : "";
        if (s.sessionId === managed.sessionManager.sessionId) {
          lines.push(
            joinLogText([
              "  ● ",
              label,
              "  ",
              date,
              `${cwdStr}  `,
              msg("common.current"),
            ]),
          );
        } else {
          lines.push(
            joinLogText([
              `  ${pickable.length + 1}. `,
              label,
              "  ",
              date,
              cwdStr,
              s.branched ? ["  ", msg("commands.resume.branched")] : "",
            ]),
          );
          pickable.push(s);
        }
      }
      if (pickable.length === 0) {
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.resume.noOthers"),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      const instruction = choiceInstruction("resume");
      lines.push(instruction);
      managed.pendingResumeSessions = pickable;
      deps.emitEphemeralLog(agentId, "system", joinLogText(lines, "\n"), {
        interactionFallback: true,
      });
      deps.openChoiceInteraction(
        agentId,
        "resume",
        msg("choices.resume.title"),
        instruction,
        pickable.map((session) => {
          const cwd = session.cwd ? ` · ${tildifyCwd(session.cwd)}` : "";
          return {
            value: session.sessionId,
            label: joinLogText([
              session.forked ? "↳ " : "",
              resumeLabel(session),
            ]),
            description: joinLogText([
              msg("common.date", {
                date: { time: session.lastModified, shape: "monthDayTime" },
              }),
              cwd,
              session.branched ? [" · ", msg("choices.resume.branched")] : "",
            ]),
          };
        }),
      );
      deps.commandAnswered(agentId);
      return true;
    },

    async model(agentId, managed, _args, rawText, username, device, attemptId) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      if (managed.info.agentType === "opencode") {
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.model.openCodeUnsupported"),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      const models = managed.info.claudeFamilyModels;
      const currentLabel = familyDisplayLabel(managed.info.modelFamily, models);
      const lines: LogText[] = [
        [msg("commands.model.header", { current: currentLabel }), "\n"],
      ];
      const families = knownModelFamiliesFor(managed.info.agentType) ?? [];
      const choices = families.map((modelFamily) => ({
        value: modelFamily,
        label: familyDisplayLabel(modelFamily, models),
        current: modelFamily === managed.info.modelFamily,
      }));
      lines.push(...choices.map(choiceLine));
      const instruction = choiceInstruction("model");
      lines.push(instruction);
      deps.emitEphemeralLog(agentId, "system", joinLogText(lines, "\n"), {
        interactionFallback: true,
      });
      deps.openChoiceInteraction(
        agentId,
        "model",
        msg("choices.model.title"),
        instruction,
        choices,
      );
      deps.commandAnswered(agentId);
      return true;
    },

    async effort(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      if (managed.info.agentType === "opencode") {
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.effort.openCodeSettings"),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      // Backend/model-filtered list. The structured interaction carries each
      // level id, so a typed number and a card click resolve to the same value.
      const limited = deps.limitedClaudeFamiliesFor(managed);
      const levels = effortLevelsFor(
        managed.info.agentType,
        managed.info.modelFamily,
        limited,
      );
      if (levels.length === 0) {
        const model = familyDisplayLabel(
          managed.info.modelFamily,
          managed.info.claudeFamilyModels,
        );
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.effort.unsupported", { model }),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      const lines: LogText[] = [
        [
          msg("commands.effort.header", {
            current: effortLabelParam(managed.info.effort),
          }),
          "\n",
        ],
      ];
      const choices = levels.map((effort) => ({
        value: effort.level,
        label: effortLabelParam(effort.level),
        current: effort.level === managed.info.effort,
      }));
      lines.push(...choices.map(choiceLine));
      const instruction = choiceInstruction("effort");
      lines.push(instruction);
      deps.emitEphemeralLog(agentId, "system", joinLogText(lines, "\n"), {
        interactionFallback: true,
      });
      deps.openChoiceInteraction(
        agentId,
        "effort",
        msg("choices.effort.title"),
        instruction,
        choices,
      );
      deps.commandAnswered(agentId);
      return true;
    },

    // A live Claude session reloads its plugins in place and keeps the
    // conversation; its answer becomes the agent's plugin and command lists.
    // Without one, the next Claude process loads plugins fresh, so only the
    // menu is rebuilt. OpenCode loads plugins and config once per server, so
    // a member who edits one asks for a new server.
    async reloadPlugins(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      deps.emitEphemeralLog(
        agentId,
        "user_message",
        rawText,
        officeAnsweredMeta(username, device, attemptId),
      );
      const engine = managed.info.agentType;
      const session = managed.sessionManager.session;
      if (engine === "claude" && session?.reloadPlugins) {
        if (turnRunning(managed)) {
          deps.emitEphemeralLog(
            agentId,
            "system",
            msg("commands.reloadPlugins.busy"),
          );
          return true;
        }
        // A /clear, /resume or engine switch during the reload: the answer
        // describes a process that is gone, and the next one loads plugins
        // fresh.
        const replaced = () => {
          if (managed.sessionManager.session === session) return false;
          deps.emitEphemeralLog(
            agentId,
            "system",
            msg("commands.reloadPlugins.nextMessage"),
          );
          return true;
        };
        let reload: SessionPluginReload;
        try {
          reload = await session.reloadPlugins();
        } catch (err) {
          if (replaced()) return true;
          deps.emitEphemeralLog(
            agentId,
            "error",
            msg("commands.reloadPlugins.failed", { error: errorText(err) }),
          );
          return true;
        }
        if (replaced()) return true;
        managed.reportedPlugins = reload.plugins;
        managed.reportedSkills = reload.commands;
        managed.sdkReportedCommands = reload.commands
          .map((command) => command.name)
          .filter((name) => !name.startsWith("mcp__"));
        deps.refreshSkillMenu(agentId);
        const lines: LogText[] = [
          msg(
            reload.toolsChanged
              ? "commands.reloadPlugins.reloadedToolsChanged"
              : "commands.reloadPlugins.reloaded",
          ),
        ];
        if (reload.errorCount > 0)
          lines.push(
            msg("commands.reloadPlugins.errors", { count: reload.errorCount }),
          );
        deps.emitEphemeralLog(agentId, "system", joinLogText(lines, "\n"));
        return true;
      }
      deps.refreshSkillMenu(agentId);
      if (engine !== "opencode") {
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg(
            engine === "claude"
              ? "commands.reloadPlugins.nextMessage"
              : "commands.reloadPlugins.menuRefreshed",
          ),
        );
        return true;
      }
      try {
        const outcome = await deps.reloadEnginePlugins(managed);
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg(
            outcome === "reloaded"
              ? "commands.reloadPlugins.done"
              : "commands.reloadPlugins.pending",
          ),
        );
      } catch (err) {
        deps.emitEphemeralLog(
          agentId,
          "error",
          msg("commands.reloadPlugins.failed", { error: errorText(err) }),
        );
      }
      return true;
    },

    // Toggles the engine's own plan mode. `/plan <text>` turns it on and sends
    // the text, as in Claude Code; files sent with /plan do the same.
    async plan(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
      attachments,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      const text = rawText.replace(/^\s*\/\S+/, "").trim();
      const files = attachments?.length ? attachments : undefined;
      // Files are input as text is: they turn plan mode on and go in a turn.
      const hasInput = text !== "" || files !== undefined;
      if (!deps.planModeAvailable(managed)) {
        deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.plan.unavailable", {
            engine: ENGINE_NAMES[managed.info.agentType],
          }),
        );
        return true;
      }
      const on = hasInput ? true : !managed.planMode;
      if (!hasInput)
        deps.addLogEntry(agentId, "user_message", rawText, userMeta);
      // `/plan <text>` while plan mode is on only sends the text.
      if (on !== (managed.planMode ?? false)) {
        try {
          await deps.setPlanMode(managed, on);
        } catch (err) {
          if (hasInput)
            deps.addLogEntry(agentId, "user_message", rawText, userMeta, files);
          deps.addLogEntry(
            agentId,
            "error",
            msg("systemEntries.genericError", { error: errorText(err) }),
          );
          return true;
        }
        deps.addLogEntry(
          agentId,
          "system",
          msg(on ? "commands.plan.on" : "commands.plan.off"),
        );
      }
      if (!hasInput) return true;
      await runCommandTurn(
        agentId,
        managed,
        text,
        rawText,
        "systemEntries.genericError",
        { kind: "user", username, device },
        { attachments: files, attemptId },
      );
      return true;
    },

    // `/rename <text>` sets the topic. Bare, it labels the conversation
    // again, as Claude Code's /rename does.
    async rename(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const text = rawText.replace(/^\s*\/\S+/, "").trim();
      // Read before the echo below, which does not count.
      const hasSource = (deps.logCache.get(agentId) ?? []).some(isTopicSource);
      deps.emitEphemeralLog(
        agentId,
        "user_message",
        rawText,
        officeAnsweredMeta(username, device, attemptId),
      );
      if (text) {
        deps.setTopic(agentId, text);
        // The topic as stored: setTopic makes it one line.
        const topic = managed.info.topic ?? text;
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.rename.done", { topic }),
        );
      } else if (hasSource) {
        deps.regenerateTopic(agentId);
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.rename.generating"),
        );
      } else {
        deps.emitEphemeralLog(
          agentId,
          "system",
          msg("commands.rename.noContext", { usage: RENAME_USAGE }),
        );
      }
      return true;
    },

    async isomuxAllHands(
      agentId,
      _managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
      _attachments,
      limits,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);

      // The answer stays in this chat: only rooms the sender and every reader
      // of this room may open.
      const sender = username ? getUserByName(username) : undefined;
      const rooms = roomsForMember(deps.getRooms(), sender);
      const shown = allHandsRoomIds({
        targetRoomId: deps.agents.get(agentId)!.info.roomId,
        roomIds: rooms.map((r) => r.id),
        sender,
        senderRooms: limits?.rooms,
        users: listUsers(),
        canAccess: deps.canAccessRoom,
        isLobby: deps.isLobbyRoom,
      });
      const allAgents = [...deps.agents.values()];
      const leftOut = allAgents.some((a) => !shown.has(a.info.roomId));

      const lines: LogText[] = [];
      // One section per room with agents, in the sender's room order.
      for (const room of rooms) {
        if (!shown.has(room.id)) continue;
        const inRoom = allAgents.filter((a) => a.info.roomId === room.id);
        if (inRoom.length === 0) continue;
        // A back room shows as one line, not one per agent: it can hold 100.
        const backCount = inRoom.filter((a) => isBackSeat(a.info.desk)).length;
        const roomAgents = inRoom
          .filter((a) => !isBackSeat(a.info.desk))
          .sort((a, b) => a.info.desk - b.info.desk);
        lines.push(
          msg("commands.isomuxAllHands.room", {
            room: room.type === "lobby" ? msg("common.lobby") : room.name,
          }),
        );
        lines.push("");

        for (const a of roomAgents) {
          const selfTag: LogText =
            a.info.id === agentId
              ? ["  ", msg("commands.isomuxAllHands.me")]
              : "";
          const modelLabel = modelListingLabel(
            a.info.agentType,
            a.info.modelFamily,
            a.info.claudeFamilyModels,
          );
          const topic = a.info.topic;
          const desk = msg("commands.isomuxAllHands.desk", {
            number: a.info.desk + 1,
          });
          const header = joinLogText([
            `**${a.info.name}** (`,
            desk,
            ")",
            selfTag,
            ` - ${modelLabel} - \`${a.info.cwd}\``,
          ]);
          if (topic) {
            lines.push(header);
            lines.push(["  ", msg("commands.isomuxAllHands.topic", { topic })]);
          } else {
            lines.push(
              joinLogText([
                '<span style="color: var(--text-dim)">',
                header,
                "</span>",
              ]),
            );
          }
          lines.push("");
        }
        if (backCount > 0) {
          lines.push(
            msg("commands.isomuxAllHands.backRoom", { count: backCount }),
          );
          lines.push("");
        }
      }

      if (leftOut) {
        lines.push(msg("commands.isomuxAllHands.hidden"));
        lines.push("");
      }
      lines.push(msg("commands.isomuxAllHands.footer"));

      deps.addLogEntry(agentId, "system", joinLogText(lines, "\n"));
      deps.commandAnswered(agentId);
      return true;
    },

    async isomuxSystemPrompt(
      agentId,
      _managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);
      deps.addLogEntry(
        agentId,
        "system",
        msg("commands.isomuxSystemPrompt.header"),
        { systemPrompt: true },
      );
      deps.commandAnswered(agentId);
      return true;
    },

    async isomuxCronjobSystemPrompt(
      agentId,
      managed,
      args,
      rawText,
      username,
      device,
      attemptId,
      _attachments,
      limits,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);

      const query = args.join(" ").trim();
      // Only jobs that run a session (a job that messages an agent has no
      // system prompt) and that the typing user, within the rooms of their
      // token, and every reader of this room may see: the chat carries the
      // job's name. Each reader's prompt button fetches the prompt with that
      // reader's own authority.
      const typer = username ? getUserByName(username) : undefined;
      const senderRooms = limits?.rooms;
      const viewerOf = (
        user: UserRecord,
        rooms?: readonly string[],
      ): CronjobViewer => ({
        userId: user.id,
        // A token limited to rooms is never the office owner's arm, as
        // cronjobViewerForIdentity does for a token limited to rooms.
        isOfficeOwner: !rooms && user.role === "owner",
        canRead: true,
        canManage: true,
        hasRoomAccess: (roomId) =>
          deps.canAccessRoom(user, roomId) &&
          (!rooms || rooms.includes(roomId)),
        ...(rooms ? { ownNeedsRoom: true } : {}),
      });
      const roomId = managed.info.roomId;
      const viewers = typer
        ? [
            viewerOf(typer, senderRooms),
            ...listUsers()
              .filter((u) => deps.canAccessRoom(u, roomId))
              .map((u) => viewerOf(u)),
          ]
        : [];
      // One pass (viewers x jobs): one memo (server/policy/visibility.ts).
      const memo: VisibilityMemo = new Map();
      const all = listCronjobs().filter((cronjob) => {
        if (cronjob.target || viewers.length === 0) return false;
        const facts = cronjobFactsFor(cronjob, (id) =>
          ordinaryRooms(deps.getRooms()).some((r) => r.id === id),
        );
        return viewers.every((viewer) => cronjobVisibleTo(facts, viewer, memo));
      });

      if (!query) {
        if (all.length === 0) {
          deps.addLogEntry(
            agentId,
            "system",
            msg("commands.isomuxCronjobSystemPrompt.noSchedules"),
          );
          deps.commandAnswered(agentId);
          return true;
        }
        const instruction = choiceInstruction("cronjob");
        const lines: LogText[] = [
          msg("commands.isomuxCronjobSystemPrompt.pick"),
          "",
        ];
        for (const [index, cronjob] of all.entries()) {
          lines.push(`  ${index + 1}. ${cronjob.name}`);
        }
        lines.push(instruction);
        deps.emitEphemeralLog(agentId, "system", joinLogText(lines, "\n"), {
          interactionFallback: true,
        });
        deps.openChoiceInteraction(
          agentId,
          "cronjob",
          msg("choices.cronjob.title"),
          instruction,
          all.map((cronjob) => ({
            value: cronjob.id,
            label: cronjob.name,
          })),
        );
        deps.commandAnswered(agentId);
        return true;
      }

      const byId = all.find((c) => c.id === query);
      const byNameMatches = byId ? [] : all.filter((c) => c.name === query);
      const target =
        byId ?? (byNameMatches.length === 1 ? byNameMatches[0] : null);

      if (!target) {
        if (byNameMatches.length > 1) {
          const lines: LogText[] = [
            msg("commands.isomuxCronjobSystemPrompt.ambiguous", { query }),
          ];
          for (const c of byNameMatches) lines.push(`  \`${c.id}\``);
          deps.addLogEntry(agentId, "system", joinLogText(lines, "\n"));
        } else {
          deps.addLogEntry(
            agentId,
            "system",
            msg("commands.isomuxCronjobSystemPrompt.noMatch", { query }),
          );
        }
        deps.commandAnswered(agentId);
        return true;
      }

      const header = msg("commands.isomuxCronjobSystemPrompt.header", {
        name: target.name,
      });
      deps.addLogEntry(agentId, "system", header, {
        systemPrompt: true,
        cronjobId: target.id,
      });
      deps.commandAnswered(agentId);
      return true;
    },

    async isomuxEdit(
      agentId,
      managed,
      args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);

      const rawPath = args[0];
      if (!rawPath) {
        deps.addLogEntry(
          agentId,
          "system",
          msg("commands.isomuxEdit.usage", {
            usage: EDIT_USAGE,
            cwd: managed.info.cwd,
          }),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      // As the host of the agent's manager (member-os-user-design 1.4).
      const host = hostFor(managed.info.userId);
      const resolved = resolveEditorPath(
        rawPath,
        managed.info.cwd,
        host.home(),
      );
      if (resolved.kind === "bad_path") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("commands.isomuxEdit.emptyPath"),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      const probe = await openEditorFile(resolved.path, host);
      if (probe.kind === "not_found") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("systemEntries.pathRefusal.notFound", { path: resolved.path }),
        );
      } else if (probe.kind === "not_file") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("systemEntries.pathRefusal.notFile", { path: resolved.path }),
        );
      } else if (probe.kind === "binary") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("systemEntries.pathRefusal.binary", { path: resolved.path }),
        );
      } else if (probe.kind === "too_large") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("systemEntries.pathRefusal.tooLarge", {
            path: resolved.path,
            size: { bytes: probe.size },
          }),
        );
      } else if (probe.kind === "io_error") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("systemEntries.fileOpenFailed", {
            path: resolved.path,
            message: probe.message,
          }),
        );
      } else if (probe.kind === "credential") {
        deps.addLogEntry(
          agentId,
          "system",
          msg("systemEntries.pathRefusal.credential", { path: resolved.path }),
        );
      } else {
        deps.addLogEntry(
          agentId,
          "edit-request",
          resolved.path,
          undefined,
          undefined,
          {
            file: { cwd: managed.info.cwd, path: resolved.path },
          },
        );
      }
      deps.commandAnswered(agentId);
      return true;
    },

    async isomuxDiff(
      agentId,
      managed,
      args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);

      // git runs the repo's config hooks: the diff runs as the manager's
      // OS user (an isolated member's own host).
      const result = await agentDiff(deps.hostWork, managed.info, {
        dir: args[0],
      });
      switch (result.kind) {
        case "bad_dir":
          deps.addLogEntry(
            agentId,
            "system",
            msg("commands.isomuxDiff.notDirectory", { path: result.attempted }),
          );
          break;
        case "not_repo":
          deps.addLogEntry(
            agentId,
            "system",
            msg("systemEntries.diffNotRepo", { path: result.cwd }),
          );
          break;
        case "git_error":
          deps.addLogEntry(agentId, "system", [
            msg("systemEntries.diffFailed", { path: result.cwd }),
            `\n\n\`\`\`\n${result.message}\n\`\`\``,
          ]);
          break;
        case "clean":
          deps.addLogEntry(
            agentId,
            "system",
            msg("systemEntries.diffClean", { path: result.cwd }),
          );
          break;
        case "ok":
          deps.addLogEntry(
            agentId,
            "diff",
            result.summary,
            undefined,
            undefined,
            { diff: result.payload },
          );
          break;
      }
      deps.commandAnswered(agentId);
      return true;
    },

    async login(agentId, managed, _args, rawText, username, device, attemptId) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      // Reuses the same backend-dispatched text + cards an auth-error
      // would surface - single source of truth for "how does this agent
      // authenticate." Codex emits its login card or the auto-clear short
      // text when already authed; Claude emits its
      // /login walkthrough with a `claude` terminal card.
      deps.emitLoginInstructionsFor(agentId, managed, username);
      deps.commandAnswered(agentId);
      return true;
    },

    async logout(
      agentId,
      managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      await deps.emitLogoutAffordanceFor(agentId, managed, username);
      deps.commandAnswered(agentId);
      return true;
    },

    async usage(agentId, managed, _args, rawText, username, device, attemptId) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);
      deps.addLogEntry(
        agentId,
        "system",
        joinLogText(
          [
            msg(
              managed.info.agentType === "opencode"
                ? "commands.usage.unavailable"
                : "commands.usage.meter",
            ),
            "",
            msg("commands.usage.office"),
          ],
          "\n",
        ),
      );
      deps.commandAnswered(agentId);
      return true;
    },

    async isomuxUsage(
      agentId,
      _managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);
      const user = getUserByName(username);
      deps.addLogEntry(
        agentId,
        "system",
        renderUsageReport(
          deps.agents,
          // Rooms with equal spend follow the caller's room order.
          roomsForMember(deps.getRooms(), user),
          // Spend is room-scoped: the report shows the caller only what their
          // room access already lets them see (owners: the whole office).
          usageAudienceForUser(user),
        ),
      );
      deps.commandAnswered(agentId);
      return true;
    },

    async isomuxStorage(
      agentId,
      _managed,
      _args,
      rawText,
      username,
      device,
      attemptId,
    ) {
      const userMeta = officeAnsweredMeta(username, device, attemptId);
      deps.addLogEntry(agentId, "user_message", rawText, userMeta);
      // Same gate as GET /api/storage/usage: office:read, which every human
      // has and a plain agent token does not. An invocation that did not come
      // from a signed-in person gets nothing rather than office-wide disk
      // totals - the command's equivalent of the route's 403.
      const user = username ? getUserByName(username) : undefined;
      if (!user) {
        deps.addLogEntry(
          agentId,
          "system",
          msg("commands.isomuxStorage.forbidden"),
        );
        deps.commandAnswered(agentId);
        return true;
      }
      // Shares the route's memoized measurement (30s), so running the command
      // right after loading the settings page re-walks nothing. Reached only
      // AFTER the user check above, so an unauthenticated invocation never
      // triggers a disk walk either.
      const usage = deps.getStorageUsage();
      // Stored history outlives the agents that wrote it, so a name comes from
      // the live agent when there is one and from agent history when the agent
      // has been killed. The raw directory name is the last resort - a row with
      // no label would hide real bytes. The "killed" flag follows agent
      // history's own killedAt rather than mere absence from the live map, so a
      // name is never annotated on a guess. Names go out RAW; the renderer
      // escapes them.
      const history = loadAgentHistory();
      const agentLabel = (id: string): AgentLabel => {
        const live = deps.agents.get(id);
        if (live) return { name: live.info.name };
        const past = history[id];
        if (!past) return { name: id };
        return { name: past.name, killed: Boolean(past.killedAt) };
      };
      deps.addLogEntry(
        agentId,
        "system",
        renderStorageReport(
          // Per-agent detail and filesystem paths are owner-only, exactly as
          // on the route.
          user.role === "owner" ? usage : aggregateOnly(usage),
          { agentLabel },
        ),
      );
      deps.commandAnswered(agentId);
      return true;
    },
  };

  for (const [name, cfg] of Object.entries(commands)) {
    if (cfg.supported && cfg.handler && !commandHandlers[cfg.handler]) {
      throw new Error(
        `Command /${name} is marked supported with handler "${cfg.handler}" but no handler exists`,
      );
    }
  }

  async function executeSkill(
    agentId: string,
    managed: ManagedAgent,
    skillPrompt: string,
    args: string[],
    rawText: string,
    sender: CommandSender,
    opts?: { attachments?: Attachment[]; attemptId?: string },
  ): Promise<CommandTurnOutcome> {
    const userArgs = args.join(" ");
    // An OpenCode agent has no bearer token: the skill's office calls go out
    // in its own form, as in its system prompt.
    const body =
      managed.info.agentType === "opencode"
        ? rewriteOpenCodeOfficeCommands(skillPrompt)
        : skillPrompt;
    const fullPrompt = userArgs ? `${body}\n\nUser context: ${userArgs}` : body;
    return runCommandTurn(
      agentId,
      managed,
      fullPrompt,
      rawText,
      "commands.skill.error",
      sender,
      opts,
    );
  }

  // The chat metadata of a command's echo: the member who typed it, or the
  // agent that ran it.
  function senderLogMeta(
    sender: CommandSender,
  ): Record<string, unknown> | undefined {
    return sender.kind === "user"
      ? buildMeta(sender.username, sender.device)
      : deps.senderMeta(sender);
  }

  // Runs `fullPrompt` as a turn on behalf of a command, logged as the
  // command `sender` typed or sent. `native`: the engine expands `rawText`
  // itself, so it goes alone, as typed. `attemptId`: the clientMessageId of the
  // member's send.
  async function runCommandTurn(
    agentId: string,
    managed: ManagedAgent,
    fullPrompt: string,
    rawText: string,
    errorKey: "commands.skill.error" | "systemEntries.genericError",
    sender: CommandSender,
    {
      attachments,
      native = false,
      attemptId,
    }: {
      attachments?: Attachment[];
      native?: boolean;
      attemptId?: string;
    } = {},
  ): Promise<CommandTurnOutcome> {
    const username = sender.kind === "user" ? sender.username : undefined;
    const device = sender.kind === "user" ? sender.device : undefined;
    const sentAt = Date.now();
    // Files go with the command only when there are any, so a command
    // without files queues and logs as before.
    const files = attachments?.length ? attachments : undefined;
    // If the agent is mid-turn, defer the skill via the queue instead of
    // calling session.send now. Otherwise createTurnDeferred below would
    // supersede the in-flight turn and reject it with "Superseded by a new
    // turn". sendMessage's own queueing gate (`!isSlash`) lets all slash
    // commands skip the queue - which is right for immediate handlers like
    // /clear or /isomux-diff, but wrong for skills that actually run the
    // model. Multi-step pending flows still take the immediate path: the
    // user's reply during /resume etc. is a pick, not a skill.
    // Also while older messages are on their way (queueGoesFirst), and when
    // the session waits for an MCP server (mcpWaitOf).
    if (
      (queueGoesFirst(managed) || deps.mcpWaitOf(managed)) &&
      !inMultiStepFlow(managed)
    ) {
      const result = deps.enqueueMessage(agentId, {
        sender,
        text: rawText,
        ...(native ? { native: true } : { sdkText: fullPrompt }),
        ...(files ? { attachments: files } : {}),
        ...(attemptId ? { memberAttemptId: attemptId } : {}),
      });
      if (!result.ok) {
        deps.addLogEntry(
          agentId,
          "system",
          msg("commands.skill.queueFailed", {
            command: rawText,
            error: result.error,
          }),
        );
        return {
          kind: "queue_failed",
          status: result.status,
          error: result.error,
        };
      }
      return { kind: "queued", messageId: result.messageId ?? "" };
    }

    const echoMeta: LogEntryMetadata = {
      ...senderLogMeta(sender),
      ...(attemptId ? { clientMessageId: attemptId } : {}),
    };
    // The command as it goes back in the queue.
    const direct: DirectSend = {
      text: rawText,
      ...(native ? { native: true } : { sdkText: fullPrompt }),
      ...(files ? { attachments: files } : {}),
      ...(attemptId ? { memberAttemptId: attemptId } : {}),
      sender,
      sentAt,
    };
    let echoed = false;
    const attempt = deps.openDirectAttempt(
      agentId,
      managed,
      direct,
      () => echoed,
    );
    // The watchdog put the command back in the queue: nothing more to do here.
    const letGo = () => attempt.state === "let_go";
    try {
      const accountCheck = deps.alignAccount(agentId, managed, attempt);
      if (accountCheck) await accountCheck;
      if (letGo()) return { kind: "ran" };
      // The model before the wake below. With none, the command is kept in the
      // chat beside the error line, as a failed wake keeps it.
      waitOn(attempt, "model");
      if (
        !managed.sessionManager.session &&
        managed.info.dormant &&
        deps.modelUnset(managed) &&
        !(await deps.fillUnsetModel(agentId, managed))
      ) {
        deps.addLogEntry(
          agentId,
          "user_message",
          rawText,
          { ...echoMeta, starts: "nothing" },
          files,
        );
        return { kind: "ran" };
      }
      // A swap holds the slot (a /resume pick, an edit): the skill runs on what
      // it installs. No await between this wait and the check below.
      waitOn(attempt, "swap");
      while (managed.sessionManager.swapping)
        await managed.sessionManager.swapSettled();
      if (letGo()) return { kind: "ran" };
      // A dormant agent (lazy-spawned, idle-evicted, or released by /clear) holds
      // no live session, so the runAgentTurn below would throw "agent has no
      // session". Wake it first - this is the skill-dispatch site, reached only
      // for an actual skill (control commands like /clear never get here), so the
      // no-auto-wake escape hatch on broken sessions stays intact. A genuinely-
      // broken (non-dormant) session is left to surface its own error.
      if (!managed.sessionManager.session && managed.info.dormant) {
        if (
          !deps.wakeDormantSession(
            agentId,
            managed,
            rawText,
            username,
            device,
            echoMeta,
          )
        ) {
          return { kind: "ran" }; // wake failed; error already logged + state set to "error"
        }
      }

      // sdkText captures the expanded prompt the SDK actually receives so editMessage
      // can match this log entry against the SDK session (content alone is the slash
      // command and won't match).
      const userMeta: LogEntryMetadata = native
        ? { ...echoMeta, starts: "engineCommand" }
        : { ...echoMeta, sdkText: fullPrompt };
      deps.addLogEntry(agentId, "user_message", rawText, userMeta, files);
      echoed = true;
      // A native command goes as typed: the engine expands it only at the start
      // of the message. An agent's command reads as the queue would deliver it
      // (message-queue queuedItemText), so it is the same now or after a turn.
      const sdkText = native
        ? rawText
        : sender.kind === "agent"
          ? deps.commandItemText(agentId, sender, rawText, fullPrompt, sentAt)
          : `${formatPrefix({ username, device, sentStamp: sentTimeStamp(sentAt, deps.timeZoneOf(agentId)) })}${fullPrompt}`;
      const send = openSend(managed);
      attempt.send = send;
      deps.dropQueuedContinues(agentId, managed);
      try {
        const typerId = getUserByName(username)?.id;
        await runAgentTurn({
          managed,
          send,
          attempt,
          sdkText,
          attachments: files,
          memberIds: typerId ? [typerId] : [],
          starter: sender.kind === "agent" ? "agent" : "member",
          usageCapped: sender.kind === "user" && directInputCapped(username),
          usageCapUsername: username,
          ...(native ? { nativeCommand: true } : {}),
        });
      } catch (err) {
        // runAgentTurn re-throws whatever the underlying turn threw and has
        // already cleaned up the pendingTurn deferred if session.send fell
        // before await turn. Per-site error semantics remain here.
        if (letGo()) return { kind: "ran" };
        if (deps.requeueSwappedSend(agentId, err, direct, send))
          return { kind: "ran" };
        if (err instanceof SessionSwappedError) return { kind: "ran" };
        deps.turnFailure(agentId, managed, err, {
          username,
          label: "command",
          frame: (error) => msg(errorKey, { error }),
          // The drop cleared the chat, so the command is shown again.
          requeue: () =>
            deps.requeueDirectSend(agentId, direct, send, { echoed: false }),
        });
      } finally {
        deps.closeSend(agentId, managed, send);
      }
      return { kind: "ran" };
    } finally {
      endAttempt(managed, attempt, "ended");
    }
  }

  // What `/<cmd>` is on this agent, with no side effects: the order a typed
  // command has always taken (an Isomux command no skill may shadow, then a
  // skill, then a command a skill may shadow, then one the engine reports).
  async function resolveSlashCommand(
    managed: ManagedAgent,
    cmd: string,
  ): Promise<SlashResolution> {
    const cfg: CommandConfig | undefined = Object.hasOwn(commands, cmd)
      ? commands[cmd]
      : undefined;

    if (cfg && !cfg.overridable) {
      if (cfg.supported && cfg.handler && commandHandlers[cfg.handler])
        return { kind: "handler", handler: cfg.handler };
      return { kind: "unsupported" };
    }

    // An isolated member's skills are read now by their runner, so they run
    // with their current files, as the office reads its own at invocation;
    // the office reads none of the member's files (user-skill, then
    // project-skill). A file it cannot give (over the bound, a failed or
    // silent call) is one line, never a skill in the menu that does nothing.
    let member: MemberSkillPrompts | undefined;
    const memberHost = memberFolderHost(managed.info.userId);
    if (memberHost) {
      const input = deps.memberUserSkillInput(managed);
      if (!input) return { kind: "unreadable" };
      const user = await fetchUserSkillPrompt(memberHost, input, cmd);
      if (user.kind === "failed") return { kind: "unreadable" };
      const found =
        user.kind === "ok" && user.from !== "synced" ? user.prompt : null;
      const project =
        found === null && SKILL_NAME.test(cmd)
          ? await fetchProjectSkillPrompt(
              memberHost,
              managed.info.cwd,
              managed.info.agentType,
              cmd,
            )
          : ({ kind: "missing" } as const);
      if (project.kind === "failed") return { kind: "unreadable" };
      member = {
        user: found,
        project: project.kind === "ok" ? project.prompt : null,
        synced:
          user.kind === "ok" && user.from === "synced" ? user.prompt : null,
      };
    }
    const skillPrompt = resolveSkillPrompt(
      cmd,
      managed.info.cwd,
      managed.info.agentType,
      deps.userSkillRootsFor(managed),
      true,
      deps.claudeConfigDirFor(managed),
      managed.reportedPlugins,
      managed.reportedSkills,
      member,
    );
    if (skillPrompt) return { kind: "skill", prompt: skillPrompt };

    if (cfg && cfg.overridable) {
      if (cfg.supported && cfg.native) {
        if (!runsOnEngine(cfg, managed.info.agentType))
          return { kind: "engine_unsupported", engines: cfg.engines ?? [] };
        return { kind: "native" };
      }
      if (cfg.supported && cfg.handler && commandHandlers[cfg.handler])
        return { kind: "handler", handler: cfg.handler };
      return { kind: "unsupported" };
    }

    // A command the engine reports and Isomux does not handle runs in the
    // engine, as a native command does.
    if (managed.sdkReportedCommands.includes(cmd)) return { kind: "native" };
    return { kind: "unknown" };
  }

  async function handleSlashCommand(
    agentId: string,
    managed: ManagedAgent,
    cmd: string,
    args: string[],
    rawText: string,
    username?: string,
    device?: string,
    attemptId?: string,
    attachments?: Attachment[],
    limits?: ApiTokenLimits,
  ): Promise<SlashCommandResult> {
    const userMeta = officeAnsweredMeta(username, device, attemptId);
    const cfg: CommandConfig | undefined = commands[cmd];
    const files = attachments?.length ? attachments : undefined;

    // A handler or engine command that does not take files does not run with
    // them, so they are never lost silently. A skill always takes them. Claude
    // Code reads an attachment block after a native command as part of the
    // message and then does not expand the command (measured 2026-10-15).
    const refusesFiles = (): boolean => {
      if (!files || cfg?.attachments) return false;
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      deps.emitEphemeralLog(
        agentId,
        "system",
        msg("commands.native.attachments", { name: cmd }),
      );
      return true;
    };

    // Count the dispatched use under the invoking user - Skill-menu ranking
    // rides these counts. COMMANDS and skills both count (the
    // menu ranks across both), under the name as typed/picked; only actual
    // dispatches count (unknown/unsupported echoes don't), and senders with
    // no user record (agents/system) are skipped. Hidden command spellings
    // (autocomplete:false - /new, /reset) are skipped too: they can never
    // surface in the menu, so their counts would be dead data.
    const countUse = () => {
      if (!username) return;
      const user = getUserByName(username);
      if (user) recordSkillUse(user.id, cmd);
    };

    const refuse = (line: LogText): true => {
      deps.emitEphemeralLog(agentId, "user_message", rawText, userMeta);
      deps.emitEphemeralLog(agentId, "system", line);
      return true;
    };

    const resolved = await resolveSlashCommand(managed, cmd);
    switch (resolved.kind) {
      case "handler":
        if (refusesFiles()) return true;
        if (cfg?.autocomplete) countUse();
        return commandHandlers[resolved.handler](
          agentId,
          managed,
          args,
          rawText,
          username,
          device,
          attemptId,
          files,
          limits,
        );
      case "skill":
        countUse();
        await executeSkill(
          agentId,
          managed,
          resolved.prompt,
          args,
          rawText,
          { kind: "user", username, device },
          { attachments: files, attemptId },
        );
        return true;
      case "native":
        if (refusesFiles()) return true;
        if (cfg?.autocomplete) countUse();
        return "native";
      case "engine_unsupported":
        return refuse(
          msg("commands.unsupported.engine", {
            name: cmd,
            engines: resolved.engines.map((e) => ENGINE_NAMES[e]).join(", "),
          }),
        );
      case "unsupported":
        return refuse(unsupportedMessage(cmd));
      case "unreadable":
        return refuse(
          msg("systemEntries.memberSkillUnreadable", { name: cmd }),
        );
      case "unknown":
        return refuse(
          msg("commands.unsupported.unknownCommand", { name: cmd }),
        );
    }
  }

  // Runs `text` ("/<name> args") on the agent for `sender`: a skill or an
  // engine command, never an Isomux handler (each has its own route, or is a
  // member's). The caller checked who may run it (POST /api/agents/:id/command).
  async function runCommand(
    agentId: string,
    managed: ManagedAgent,
    text: string,
    sender: CommandSender,
  ): Promise<RunCommandResult> {
    const refused = (
      status: 409 | 422,
      code: string,
      message: string,
      detail?: Record<string, unknown>,
    ): RunCommandResult => ({
      ok: false,
      status,
      code,
      message,
      ...(detail ? { detail } : {}),
    });
    const [cmd, ...args] = text.slice(1).trim().split(/\s+/);
    // Before any await, so a picker cannot open between the check and the
    // run. The command never answers it: the member does.
    if (awaitsMemberAnswer(managed))
      return refused(
        409,
        "awaits_member_answer",
        "The agent waits for a member's answer. The member answers it in the office.",
      );
    // A member's run counts for their Skill menu, as a typed one does; an
    // agent's counts for no one.
    const countUse = () => {
      if (sender.kind !== "user") return;
      const user = getUserByName(sender.username);
      if (user) recordSkillUse(user.id, cmd);
    };
    const resolved = await resolveSlashCommand(managed, cmd);
    let outcome: CommandTurnOutcome;
    switch (resolved.kind) {
      case "handler": {
        const route = handlerRoute(resolved.handler);
        return route
          ? refused(422, "has_route", `/${cmd} has its own route: ${route}`, {
              route,
            })
          : refused(
              422,
              "has_route",
              `/${cmd} is an Isomux command that only a member can run, in the chat.`,
            );
      }
      case "unsupported":
        return refused(
          422,
          "unsupported_command",
          `Isomux does not support /${cmd}.`,
        );
      case "unknown":
        return refused(
          422,
          "unknown_command",
          `No skill or command /${cmd} on this agent.`,
        );
      case "engine_unsupported":
        return refused(
          422,
          "engine_unsupported",
          `This agent's engine does not run /${cmd}.`,
          { engines: resolved.engines },
        );
      case "unreadable":
        return refused(
          422,
          "skill_unreadable",
          `The skill files for /${cmd} could not be read.`,
        );
      case "skill":
        countUse();
        outcome = await executeSkill(
          agentId,
          managed,
          resolved.prompt,
          args,
          text,
          sender,
        );
        break;
      case "native":
        if (commands[cmd]?.autocomplete) countUse();
        outcome = await runCommandTurn(
          agentId,
          managed,
          text,
          text,
          "systemEntries.genericError",
          sender,
          { native: true },
        );
        break;
    }
    if (outcome.kind === "queued")
      return { ok: true, queued: true, messageId: outcome.messageId };
    if (outcome.kind === "queue_failed") {
      const status =
        outcome.status === 404 ||
        outcome.status === 409 ||
        outcome.status === 429
          ? outcome.status
          : 500;
      return {
        ok: false,
        status,
        code: outcome.error,
        message: `The command could not be queued: ${outcome.error}.`,
      };
    }
    return { ok: true, ran: true };
  }

  return {
    commandHandlers,
    executeSkill,
    handleSlashCommand,
    resolveSlashCommand,
    runCommand,
  };
}
