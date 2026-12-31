// The short prompts an agent's engine answers outside its conversation: the
// topic label, the conversation summaries for the log search
// (internal-docs/conversation-summary-design.md) and the office's test prompt.
// createAgentManager (server/agent-manager.ts) wires it.
import { join } from "path";
import { agentAccessOf } from "../shared/agent-access.ts";
import { errMessage } from "../shared/errors.ts";
import type { OfficeState } from "../shared/office-state.ts";
import { isTopicSource } from "../shared/session-label.ts";
import type {
  AgentBackendType,
  LogEntry,
  TopicState,
} from "../shared/types.ts";
import { officeAgentHost } from "./agent-host.ts";
import {
  AgentMovingError,
  runForMember,
  type AgentHostWork,
} from "./agent-host-work.ts";
import {
  OneShotUsageLimitError,
  oneShotRetryAt,
} from "./backends/one-shot-errors.ts";
import { OpenCodeFreeLimitError } from "./backends/opencode/errors.ts";
import type { Backend } from "./backends/types.ts";
import { STATE_ROOT } from "./config.ts";
import {
  buildEnvForUserId,
  engineEnvOptions,
  environmentSourceKeyForUserId,
} from "./env-loader.ts";
import type { AgentEvent, ManagedAgent } from "./internal-types.ts";
import { TIERS } from "./log-search.ts";
import { fileLogSource } from "./log-source.ts";
import type { OfficeAuth } from "./office-login-sync.ts";
import type { OpenCodeFreeLimit } from "./opencode-free-limit.ts";
import {
  loadSessionSummaryState,
  persistSessionSummary,
  persistSessionTopic,
} from "./persistence.ts";
import { sessionIsolationForm } from "./process-isolation-state.ts";
import { OPENCODE_FALLBACK_RETRY_MS } from "./provider-fallback.ts";
import { effectiveProviderDirectory } from "./provider-folders.ts";
import {
  SUMMARY_ROLLING_EVERY,
  createSessionSummarizer,
} from "./session-summary.ts";

type Env = { [key: string]: string | undefined } | undefined;

export interface AgentOneShotsDeps {
  agents: Map<string, ManagedAgent>;
  officeState: OfficeState;
  // agentId → entries of the chat on screen
  logCache: Map<string, LogEntry[]>;
  hostWork: AgentHostWork;
  openCodeFreeLimit: OpenCodeFreeLimit;
  limitResumeClock: { now(): number };
  emit: (event: AgentEvent) => void;
  getBackend: (agentType: AgentBackendType) => Backend;
  updateManifest: () => void;
  // server/agent-auth.ts
  agentIsKnownUnauthenticated: (
    managed: ManagedAgent,
    oneShot?: { env: Env },
  ) => Promise<boolean>;
  detectAgentAuthError: (
    managed: ManagedAgent,
    text: string,
    oneShot?: { env: Env },
  ) => boolean;
  // server/session-accounts.ts
  oneShotEnv: (managed: ManagedAgent, modelFamily: string) => Env;
  prepareOfficeLogin: (
    userId: string | null | undefined,
    provider: AgentBackendType,
    dir: string | null,
  ) => Promise<void>;
  officeAuthFor: (managed: ManagedAgent, env: Env) => OfficeAuth | undefined;
  // server/agent-skills.ts
  buildOpenCodeLaunchEnvironmentForUserId: (
    userId: string | null | undefined,
  ) => Env;
  openCodeEnvironmentRevisionForUserId: (
    userId: string | null | undefined,
  ) => string;
  openCodeSkillPathsForUserId: (
    userId: string | null | undefined,
  ) => string[] | undefined;
}

export function createAgentOneShots(deps: AgentOneShotsDeps) {
  const {
    agents,
    officeState,
    logCache,
    hostWork,
    openCodeFreeLimit,
    limitResumeClock,
    emit,
    getBackend,
    updateManifest,
    agentIsKnownUnauthenticated,
    detectAgentAuthError,
    oneShotEnv,
    prepareOfficeLogin,
    officeAuthFor,
    buildOpenCodeLaunchEnvironmentForUserId,
    openCodeEnvironmentRevisionForUserId,
    openCodeSkillPathsForUserId,
  } = deps;

  // The one writer of the topic state. It goes through officeState so a
  // client that connects during a generation gets it in its snapshot.
  function setTopicState(agentId: string, state: TopicState) {
    if (officeState.getAgent(agentId)?.topicState === state) return;
    for (const event of officeState.updateAgent(agentId, {
      topicState: state,
    }))
      emit(event);
  }

  // Only an empty topic fills by itself. A label changes only by the ↻ button
  // (resetTopic), an edit (setTopic) or a new conversation.
  function maybeFillTopic(agentId: string, managed: ManagedAgent) {
    if (managed.info.topic === null && managed.info.topicState !== "generating")
      void generateTopic(agentId); // fire-and-forget
  }

  // After a failed topic, automatic triggers wait this long for the same
  // model, doubling per further failure up to the cap. Without it a slow
  // model failed and logged once per message.
  const TOPIC_RETRY_BASE_MS = 10 * 60_000;
  const TOPIC_RETRY_MAX_MS = 24 * 60 * 60_000;

  // Generate a short topic label for an agent's conversation. The topic keeps
  // its value while this runs, and a failure leaves it as it was. The manual
  // refresh passes manual: true to skip the failure backoff.
  async function generateTopic(
    agentId: string,
    opts: { manual?: boolean } = {},
  ) {
    const managed = agents.get(agentId);
    if (
      !managed ||
      managed.info.topicState === "generating" ||
      !managed.info.capabilities.topicGen
    )
      return;
    // Null when the env does not build: the run below fails and reports it.
    let target: OneShotTarget | null;
    try {
      target = oneShotTarget(managed);
    } catch {
      target = null;
    }
    // The backoff follows the model and the account that answer the
    // one-shot: a move to the office sign-in labels at once. A /clear keeps
    // it: the model is still slow.
    const backoffKey = oneShotBackoffKey(managed, target);
    const backoff = managed.topicBackoff;
    if (
      !opts.manual &&
      backoff &&
      backoff.key === backoffKey &&
      Date.now() < backoff.retryAt
    )
      return;
    // OpenCode's free usage limit refused this office free model lately: a
    // one-shot would only use more of it.
    if (
      !opts.manual &&
      managed.info.officeFreeModel !== undefined &&
      managed.openCodeFreeLimitAt !== undefined &&
      limitResumeClock.now() - managed.openCodeFreeLimitAt <
        OPENCODE_FALLBACK_RETRY_MS
    )
      return;
    // Captured before the first await. A path that bumps the token (/clear,
    // /resume, fork, a typed topic) also clears the flag, and this call then
    // drops its result and leaves the flag to whoever runs next.
    const startToken = managed.topicGenToken;
    const current = () =>
      agents.has(agentId) && managed.topicGenToken === startToken;
    setTopicState(agentId, "generating");
    // What the run ends with: null, or why it gave no label.
    let outcome: TopicState = null;
    try {
      target ??= oneShotTarget(managed);
      // A signed-out engine cannot label: skip it instead of failing the call.
      const signIn = target;
      if (
        await hostWork.run(agentId, "the topic", () =>
          agentIsKnownUnauthenticated(managed, signIn),
        )
      )
        return;
      if (!current()) return;

      // Build context: first user message + last 5 user messages. The
      // labeller sees only user messages: assistant text in the prompt biases the model toward whatever the agent happened to quote /
      // paste from files, which produces confidently-wrong labels rooted in
      // incidental content (e.g. a labeller fed a file-read snippet describing
      // mermaid will label the conversation "mermaid" even if the user never
      // asked about mermaid). Restricting to user messages anchors the label
      // to what the user actually said. Each message is capped at 1000 chars
      // so a single long bug report doesn't crowd out the rest.
      const logs = logCache.get(agentId) ?? [];
      const userEntries = logs.filter(isTopicSource);
      const firstUserMsg = userEntries[0];
      // Nothing to label: keep the topic as it is.
      if (!firstUserMsg) return;

      const CAP = 1000;
      const lastFive = userEntries.slice(-5);
      let context: string;
      if (userEntries.length <= 1) {
        context = `User message: ${firstUserMsg.content.slice(0, CAP)}`;
      } else {
        const recent = lastFive.filter((e) => e.id !== firstUserMsg.id);
        context =
          `First message: ${firstUserMsg.content.slice(0, CAP)}\n\nRecent messages:\n` +
          recent.map((e) => `User: ${e.content.slice(0, CAP)}`).join("\n");
      }

      // System framing matters: without it, Sonnet occasionally roleplayed as the
      // agent in the conversation and "responded" to the task (e.g. asking for
      // file access) instead of labelling. Wrapping the snippet in a tag and
      // pinning the model to a labeller role suppresses that.
      const topicSystemPrompt = `You are a labelling tool. You receive a snippet of a conversation between a user and an AI assistant and you output a short topic label that summarizes what the conversation is about. You are NOT the assistant in the conversation, you do NOT have access to any files or systems mentioned, and you must NOT attempt to do the task. You only label.`;
      const prompt = `<conversation>\n${context}\n</conversation>\n\nOutput ONLY a topic label, max 8 words. No quotes, no trailing punctuation.`;

      const text = await hostWork.run(agentId, "the topic", (signal) =>
        runOneShot(managed, prompt, topicSystemPrompt, signIn, signal),
      );
      if (!current()) return;
      managed.topicBackoff = null;
      const topic = text.trim().slice(0, 80);
      if (topic === "") return;
      for (const event of officeState.setTopic(agentId, topic)) emit(event);
      // sessions.json keeps the topic for the resume list and a restore.
      // The conversation the labelled chat belongs to (a /resume pick that
      // drains has already moved sessionId to its target).
      const chatSessionId = managed.sessionManager.chatSessionId;
      if (chatSessionId) persistSessionTopic(agentId, chatSessionId, topic);
    } catch (err) {
      // No failure: a later message asks again.
      if (err instanceof AgentMovingError) return;
      if (err instanceof OpenCodeFreeLimitError) {
        managed.openCodeFreeLimitAt = limitResumeClock.now();
        openCodeFreeLimit.record();
      }
      const text = errMessage(err);
      // Auth-error topic-gen failures are expected when the agent is in the
      // not-yet-signed-in state - the user already sees the auth card in
      // chat, so the server-side log is just noise. Suppress those
      // specifically; keep other failures visible for debugging. They start
      // no wait either: with no earlier label, the cheap subprocess retries
      // on each message until sign-in, and a recovered account labels at once.
      if (!detectAgentAuthError(managed, text, target ?? undefined)) {
        outcome =
          err instanceof OneShotUsageLimitError ? "usage_limit" : "failed";
        const failures =
          managed.topicBackoff?.key === backoffKey
            ? managed.topicBackoff.failures + 1
            : 1;
        const waitMs = Math.min(
          TOPIC_RETRY_BASE_MS * 2 ** (failures - 1),
          TOPIC_RETRY_MAX_MS,
        );
        const now = Date.now();
        const retryAt = oneShotRetryAt(err, now + waitMs);
        managed.topicBackoff = { key: backoffKey, failures, retryAt };
        console.error(
          `Topic generation failed for ${agentId}:`,
          text,
          `(next automatic attempt in ${Math.round((retryAt - now) / 60_000)} min)`,
        );
      }
    } finally {
      if (current()) setTopicState(agentId, outcome);
    }
  }

  // A typed topic. A blank one clears the topic, and the next message fills
  // it again.
  function setTopic(agentId: string, topic: string) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // Invalidate any in-flight generateTopic so its delayed LLM result doesn't
    // overwrite the user's manual choice. The flag goes with it: the dropped
    // call leaves it alone.
    managed.topicGenToken++;
    setTopicState(agentId, null);
    // One line: the header editor has no line breaks.
    const trimmed = topic.replace(/\s+/g, " ").trim();
    const events =
      trimmed === ""
        ? officeState.resetTopic(agentId)
        : officeState.setTopic(agentId, trimmed);
    for (const event of events) emit(event);
    // Persist to sessions.json so the resume list shows the typed topic, on
    // the conversation whose chat is on screen.
    const chatSessionId = managed.sessionManager.chatSessionId;
    if (chatSessionId) {
      persistSessionTopic(agentId, chatSessionId, managed.info.topic);
    }
    updateManifest();
  }

  function resetTopic(agentId: string) {
    const managed = agents.get(agentId);
    if (!managed) return;
    void generateTopic(agentId, { manual: true }); // fire-and-forget
  }

  // The one-shot model for the topic and the conversation summary is
  // backend-specific: Claude uses sonnet (cheap); Codex uses its default GPT-5
  // family. Per-backend `oneShotPrompt` honors the modelFamily arg, so we let
  // the backend pick something sensible.
  function oneShotModel(managed: ManagedAgent): string {
    return managed.info.agentType === "claude"
      ? "sonnet"
      : managed.info.modelFamily;
  }

  // The env a one-shot runs in, and the account folder it bills (Claude,
  // Codex; "" for OpenCode). Throws when the env does not build.
  type OneShotTarget = {
    env: { [key: string]: string | undefined } | undefined;
    account: string;
  };
  function oneShotTarget(managed: ManagedAgent): OneShotTarget {
    const provider = managed.info.agentType;
    if (provider === "opencode")
      return {
        env: buildOpenCodeLaunchEnvironmentForUserId(managed.info.userId),
        account: "",
      };
    const env = oneShotEnv(managed, oneShotModel(managed));
    return {
      env,
      account: effectiveProviderDirectory(
        provider,
        env ?? officeAgentHost().baseEnv(),
      ),
    };
  }

  function oneShotBackoffKey(
    managed: ManagedAgent,
    target: OneShotTarget | null,
  ): string {
    return `${managed.info.agentType}:${oneShotModel(managed)}:${target?.account ?? ""}`;
  }

  async function runOneShot(
    managed: ManagedAgent,
    prompt: string,
    systemPrompt: string,
    target: OneShotTarget,
    signal: AbortSignal,
  ): Promise<string> {
    const { userId, agentType } = managed.info;
    await prepareOfficeLogin(userId, agentType, target.account || null);
    return getBackend(managed.info.agentType).oneShotPrompt(prompt, {
      officeAuth: officeAuthFor(managed, target.env),
      isolation: sessionIsolationForm({
        agentType: managed.info.agentType,
        codexSandbox: managed.info.codexSandbox,
        access: agentAccessOf(managed.info),
      }),
      cwd: managed.info.cwd,
      modelFamily: oneShotModel(managed),
      systemPrompt,
      env: target.env,
      access: agentAccessOf(managed.info),
      signal,
      ...(managed.info.agentType === "opencode"
        ? {
            environmentKey: environmentSourceKeyForUserId(managed.info.userId),
            environmentRevision: openCodeEnvironmentRevisionForUserId(
              managed.info.userId,
            ),
            skillPaths: openCodeSkillPathsForUserId(managed.info.userId),
          }
        : {}),
    });
  }

  // A one-shot prompt in a member's env, for an agent that does not exist
  // yet: the office's check that a free OpenCode model answers.
  function oneShotForUser(
    userId: string,
    agentType: AgentBackendType,
    modelFamily: string,
    prompt: string,
  ): Promise<string> {
    return runForMember(userId, "a test prompt", (signal) =>
      getBackend(agentType).oneShotPrompt(prompt, {
        modelFamily,
        signal,
        ...(agentType === "opencode"
          ? {
              env: buildOpenCodeLaunchEnvironmentForUserId(userId),
              environmentKey: environmentSourceKeyForUserId(userId),
              environmentRevision: openCodeEnvironmentRevisionForUserId(userId),
              skillPaths: openCodeSkillPathsForUserId(userId),
            }
          : {
              env: buildEnvForUserId(
                userId,
                undefined,
                engineEnvOptions(agentType),
              ),
            }),
      }),
    );
  }

  // Conversation summaries (internal-docs/conversation-summary-design.md):
  // a paragraph per session for log search, written by the topic's one-shot
  // model. The summarizer reads the session's own file, never logCache, which
  // after a fork also holds the parent's entries.
  const summaryLogSource = fileLogSource(join(STATE_ROOT, "logs"));
  const sessionSummarizer = createSessionSummarizer({
    loadEntries: (agentId, sessionId) =>
      summaryLogSource.readEntries(agentId, sessionId),
    loadState: loadSessionSummaryState,
    persist: persistSessionSummary,
    backoffKey: (agentId) => {
      const managed = agents.get(agentId);
      if (!managed?.info.capabilities.topicGen) return null;
      let target: OneShotTarget | null;
      try {
        target = oneShotTarget(managed);
      } catch {
        target = null;
      }
      return oneShotBackoffKey(managed, target);
    },
    summarize: async (agentId, prompt) => {
      const managed = agents.get(agentId);
      if (!managed) return null;
      try {
        return await hostWork.run(agentId, "a summary", async (signal) => {
          const target = oneShotTarget(managed);
          // A signed-out engine cannot summarize: skip instead of failing.
          if (await agentIsKnownUnauthenticated(managed, target)) return null;
          return runOneShot(
            managed,
            prompt.prompt,
            prompt.systemPrompt,
            target,
            signal,
          );
        });
      } catch (err) {
        // Skipped too: a later trigger writes it.
        if (err instanceof AgentMovingError) return null;
        throw err;
      }
    },
    isAuthError: (agentId, message) => {
      const managed = agents.get(agentId);
      if (!managed) return false;
      let target: OneShotTarget | undefined;
      try {
        target = oneShotTarget(managed);
      } catch {
        target = undefined;
      }
      return detectAgentAuthError(managed, message, target);
    },
    now: Date.now,
  });

  const SUMMARY_KINDS: readonly LogEntry["kind"][] = TIERS.conversation ?? [];

  // Counts a conversation entry written to a session for the rolling trigger.
  // Keyed by session, so a session switch starts again at 0 with no reset at
  // the switch sites.
  function countSummaryEntry(
    managed: ManagedAgent,
    sessionId: string,
    kind: LogEntry["kind"],
  ) {
    if (!SUMMARY_KINDS.includes(kind)) return;
    if (managed.summaryPending?.sessionId !== sessionId)
      managed.summaryPending = { sessionId, count: 0 };
    managed.summaryPending.count++;
  }

  // At a turn end: write the current session's paragraph once it has the
  // rolling count of new conversation entries.
  function maybeRollSummary(agentId: string, managed: ManagedAgent) {
    const pending = managed.summaryPending;
    if (
      !pending ||
      pending.sessionId !== managed.sessionManager.sessionId ||
      pending.count < SUMMARY_ROLLING_EVERY
    )
      return;
    pending.count = 0;
    void sessionSummarizer.trigger(agentId, pending.sessionId);
  }

  // A session stops being current: write its paragraph if it has new entries.
  // Called before each assignment that replaces a non-null session id with
  // another one, or after it with the captured old id.
  function summarizeEndedSession(agentId: string, sessionId: string | null) {
    if (sessionId) void sessionSummarizer.trigger(agentId, sessionId);
  }

  return {
    setTopicState,
    maybeFillTopic,
    setTopic,
    resetTopic,
    oneShotForUser,
    countSummaryEntry,
    maybeRollSummary,
    summarizeEndedSession,
  };
}
