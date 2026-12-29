// Codex backend adapter: the Backend contract (server/backends/types.ts) for
// Codex. The session is in session.ts; the one-shot prompt is here.

import type { OfficeAuth } from "../../office-login-sync.ts";
import { belowStandard } from "../../../shared/agent-access.ts";
import { codexBelowStandardDiscovery, codexEmptyCwd } from "./access.ts";
import {
  codexBelowStandardLaunch,
  prepareCodexBelowStandard,
} from "./below-standard-catalog.ts";
import { officeAgentHost } from "../../agent-host.ts";
import { errMessage } from "../../../shared/errors.ts";
import { type LogMessage, msg } from "../../../shared/i18n/log-message.ts";
import {
  codexRolloutFileExists,
  codexSessionsDir,
  inspectCodexStoredSession,
} from "../../cwd-utils.ts";
import type {
  Backend,
  BackendCapabilities,
  BackendModel,
  BackendSession,
  CreateSessionOptions,
  ForkSessionBeforeMessageResult,
  ListModelsOptions,
  LoginInstructions,
  ModelOption,
  NormalizedMessage,
  OneShotOptions,
  PermissionModeOption,
  SessionAccessOptions,
} from "../types.ts";
import { JsonRpcLiteClient } from "./client.ts";
import {
  codexWrapperCommandForShell,
  ensureCodexWrapperScript,
  isCodexAuthenticated,
  isCodexAuthenticatedOnHost,
} from "./native-bin.ts";
import { codexProviderKeyApplied } from "./engine-env.ts";
import { OneShotUsageLimitError } from "../one-shot-errors.ts";
import { isMemberEnv } from "../../member-hosts.ts";
import { listCodexModels, MODEL_OPTIONS } from "./models.ts";
import {
  CODEX_USAGE_LIMIT_KINDS,
  detectCodexAuthError,
  type TurnErrorLike,
} from "./provider-errors.ts";
import { CodexSession } from "./session.ts";
import { loginInstructions } from "./sign-in.ts";
import {
  CODEX_THREAD_CONFIG_OVERRIDES,
  codexTurnSandboxPolicy,
} from "./thread-config.ts";
import { forkThreadBeforeItem, readThreadTurns } from "./thread-history.ts";
import { holdThread } from "./thread-writers.ts";
import {
  CLIENT_INFO_NAME,
  CLIENT_INFO_VERSION,
  type CodexTransport,
} from "./transport.ts";

// Each Codex agent start writes the `~/.isomux/bin/codex` wrapper, so a
// terminal sign-in or sign-out with it works on a box that never showed a
// sign-out card. A failed write does not stop the agent.
function writeCodexWrapper(): void {
  try {
    ensureCodexWrapperScript();
  } catch (err) {
    console.error(`[codex] cannot write the codex wrapper: ${errMessage(err)}`);
  }
}

// Capability flags for the Codex backend. Match the spec's parity table.
// hooks: false - Codex emits hook/* notifications but provides no
// programmatic register-from-client surface at 0.130 (v1).
// edit: true - implemented via thread/fork with beforeTurnId: the child
// excludes the edited message's turn and every later turn, and the parent is
// preserved. See forkSessionBeforeMessage below.
const CAPABILITIES: BackendCapabilities = {
  fork: false,
  hooks: false,
  skills: true,
  canUseTool: true,
  topicGen: true,
  edit: true,
  mcp: true,
  autoHandoff: true,
  limitResume: true,
};

// Permission/approval mode options. AskForApproval enum minus the deprecated
// "on-failure" variant (codex 0.130 emits a deprecation warning on use). The
// granular variant is gated behind experimentalApi but deferred to v1.x per
// the spec.
const PERMISSION_MODES: PermissionModeOption[] = [
  { value: "untrusted", label: "Untrusted - ask on every tool" },
  { value: "on-request", label: "On request - ask when model asks" },
  { value: "never", label: "Never ask (use with sandbox)" },
];

// The empty folder (access.ts) of every one-shot below standard.
const CODEX_ONE_SHOT_FOLDER = "one-shot";

// Builds the one-shot prompt's app-server client. Tests swap it for a fake
// transport (setCodexOneShotClientFactoryForTests).
type CodexOneShotClientFactory = (opts: {
  cwd?: string;
  env?: { [key: string]: string | undefined };
  officeAuth?: OfficeAuth;
}) => CodexTransport;

const defaultCodexOneShotClientFactory: CodexOneShotClientFactory = (opts) =>
  new JsonRpcLiteClient(opts);

let codexOneShotClientFactory = defaultCodexOneShotClientFactory;

// null restores the real client.
export function setCodexOneShotClientFactoryForTests(
  factory: CodexOneShotClientFactory | null,
): void {
  codexOneShotClientFactory = factory ?? defaultCodexOneShotClientFactory;
}

export const codexBackend: Backend = {
  capabilities: CAPABILITIES,
  toolBoundaryDelivery: true,
  planMode: true,

  getModelOptions(): ModelOption[] {
    return MODEL_OPTIONS;
  },

  getPermissionModes(): PermissionModeOption[] {
    return PERMISSION_MODES;
  },

  listModels(opts: ListModelsOptions): Promise<BackendModel[]> {
    return listCodexModels(opts);
  },

  createSession(opts: CreateSessionOptions): BackendSession {
    writeCodexWrapper();
    return new CodexSession({
      agentId: opts.agentId,
      cwd: opts.cwd,
      systemPrompt: opts.systemPrompt,
      modelFamily: opts.modelFamily,
      effort: opts.effort,
      permissionMode: opts.permissionMode,
      sandbox: opts.sandbox,
      env: opts.env,
      mcpServers: opts.mcpServers,
      skillFolder: opts.skillFolder,
      planMode: opts.planMode,
      access: opts.access,
      isolation: opts.isolation,
      officeTools: opts.officeTools,
      ...(opts.officeAuth ? { officeAuth: opts.officeAuth } : {}),
    });
  },

  resumeSession(sessionId: string, opts: CreateSessionOptions): BackendSession {
    writeCodexWrapper();
    return new CodexSession({
      agentId: opts.agentId,
      cwd: opts.cwd,
      systemPrompt: opts.systemPrompt,
      modelFamily: opts.modelFamily,
      effort: opts.effort,
      permissionMode: opts.permissionMode,
      sandbox: opts.sandbox,
      env: opts.env,
      resumeThreadId: sessionId,
      mcpServers: opts.mcpServers,
      skillFolder: opts.skillFolder,
      planMode: opts.planMode,
      access: opts.access,
      isolation: opts.isolation,
      officeTools: opts.officeTools,
      ...(opts.officeAuth ? { officeAuth: opts.officeAuth } : {}),
    });
  },

  // An isolated member's rollouts are in their agent space, which these sync
  // checks do not read: trusted. Codex's thread/resume error then drops the
  // id (agent-manager recoverGoneSession). Proved by the rig case in
  // member-rig.integration.test.ts, "recovers a member's agent whose
  // stored conversation is gone or empty, and treats a signed-out member
  // Codex as an office one".
  inspectStoredSession(sessionId, opts) {
    if (isMemberEnv(opts.env)) return "durable";
    return inspectCodexStoredSession(sessionId, opts.env);
  },

  checkSessionResumable(sessionId, opts): LogMessage | null {
    if (isMemberEnv(opts.env)) return null;
    // Explicit-resume paths only block on missing-file. Header-only and corrupt
    // rollouts surface through Codex's own thread/resume error with a more
    // specific message.
    if (!codexRolloutFileExists(sessionId, opts.env)) {
      return msg("systemEntries.codexSession.missing", {
        thread: sessionId.slice(0, 8),
        dir: codexSessionsDir(opts.env),
      });
    }
    return null;
  },

  async forkSessionBeforeMessage(
    sessionId: string,
    targetMessageId: string | null,
    access?: SessionAccessOptions,
  ): Promise<ForkSessionBeforeMessageResult> {
    // thread/fork leaves the parent unaltered. Always a linked fork, also for
    // a first-message edit (the child is empty), so /resume shows the parent
    // as the original branch. The agent's cwd and env pick the CODEX_HOME
    // that holds the thread (task d32356f2).
    const client = new JsonRpcLiteClient({
      cwd: access?.cwd,
      env: access?.env,
    });
    try {
      await client.start();
      await client.initialize({
        clientInfo: {
          name: CLIENT_INFO_NAME,
          version: CLIENT_INFO_VERSION,
          title: null,
        },
        capabilities: {
          experimentalApi: true,
          // Decline attestation/generate: the adapter doesn't handle that server
          // request yet, so opting in would surface
          // unhandled requests. 0.144 made this capability required.
          requestAttestation: false,
          optOutNotificationMethods: null,
        },
      });

      const childThreadId = await forkThreadBeforeItem(
        client,
        sessionId,
        targetMessageId,
      );
      // This client writes the child until its process ends, which is after
      // the close below; the office resumes the child at once.
      holdThread(childThreadId, client.processEnded());
      return {
        kind: "fork",
        sessionId: childThreadId,
        forkedFromSessionId: sessionId,
      };
    } finally {
      await client.close();
    }
  },

  async getSessionMessages(
    sessionId: string,
    cwd: string,
    access?: SessionAccessOptions,
  ): Promise<NormalizedMessage[]> {
    // The paged history APIs return turns and items separately. Each Turn
    // is one round of work; we flatten user and assistant items across all
    // turns in order so the orchestrator's edit-message matching can find
    // user messages by content + occurrence index.
    const client = new JsonRpcLiteClient({
      cwd: access?.cwd ?? cwd,
      env: access?.env,
    });
    try {
      await client.start();
      await client.initialize({
        clientInfo: {
          name: CLIENT_INFO_NAME,
          version: CLIENT_INFO_VERSION,
          title: null,
        },
        capabilities: {
          experimentalApi: true,
          // Decline attestation/generate: the adapter doesn't handle that server
          // request yet, so opting in would surface
          // unhandled requests. 0.144 made this capability required.
          requestAttestation: false,
          optOutNotificationMethods: null,
        },
      });
      const turns = await readThreadTurns(client, sessionId);
      const out: NormalizedMessage[] = [];
      type ThreadItem = {
        type?: string;
        id?: string;
        content?: unknown;
        text?: string;
      };
      for (const turn of turns) {
        for (const raw of turn.items) {
          const item = raw as ThreadItem;
          if (item?.type === "userMessage" && typeof item.id === "string") {
            const text = Array.isArray(item.content)
              ? (item.content as { type?: string; text?: string }[])
                  .filter(
                    (c): c is { type: "text"; text: string } =>
                      c.type === "text" && typeof c.text === "string",
                  )
                  .map((c) => c.text)
                  .join("")
              : "";
            out.push({ uuid: item.id, role: "user", text });
          } else if (
            item?.type === "agentMessage" &&
            typeof item.id === "string"
          ) {
            out.push({
              uuid: item.id,
              role: "assistant",
              text: item.text ?? "",
            });
          }
        }
      }
      return out;
    } finally {
      await client.close();
    }
  },

  async oneShotPrompt(prompt: string, opts: OneShotOptions): Promise<string> {
    // Per the spec: thread/start ephemeral:true → turn/start → consume one
    // agentMessage → thread/archive. Costs one turn but mirrors Claude's
    // one-shot prompt flow.
    // Below standard the prompt holds the agent's conversation, strangers'
    // text included: the one-shot runs confined like the agent's session,
    // with no MCP server at all, and is refused when it cannot be.
    const below = !!opts.access && belowStandard(opts.access);
    let cwd = opts.cwd;
    if (below) {
      await prepareCodexBelowStandard(opts.access!, opts.modelFamily, opts.env);
      // One folder for every one-shot: nothing writes to it.
      cwd = await codexEmptyCwd(CODEX_ONE_SHOT_FOLDER, opts.env);
    }
    const client = codexOneShotClientFactory({
      cwd,
      env: opts.env,
      ...(opts.officeAuth ? { officeAuth: opts.officeAuth } : {}),
      ...(below ? codexBelowStandardLaunch(opts.env) : {}),
    });
    const { signal } = opts;
    // A close fails the open request, and the wait for the turn has none.
    const stopped = Promise.withResolvers<never>();
    stopped.promise.catch(() => {});
    const stop = () => {
      stopped.reject(new Error("The Codex one-shot was stopped."));
      void client.close();
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    try {
      await client.start();
      await client.initialize({
        clientInfo: {
          name: CLIENT_INFO_NAME,
          version: CLIENT_INFO_VERSION,
          title: null,
        },
        capabilities: {
          experimentalApi: true,
          // Decline attestation/generate: the adapter doesn't handle that server
          // request yet, so opting in would surface
          // unhandled requests. 0.144 made this capability required.
          requestAttestation: false,
          optOutNotificationMethods: null,
        },
      });
      const config = below
        ? await codexBelowStandardDiscovery(client, cwd!, [])
        : null;
      const startResp = await client.request<{ thread: { id: string } }>(
        "thread/start",
        {
          cwd,
          model: opts.modelFamily,
          sandbox: "read-only",
          approvalPolicy: "never",
          ephemeral: true,
          experimentalRawEvents: false,
          persistExtendedHistory: false,
          // This path issues its own thread/start instead of going through
          // buildThreadStartParams, so the pin has to be repeated here.
          // ephemeral:true governs thread persistence, not the memories
          // feature. CODEX_BELOW_STANDARD_CONFIG carries the pin too.
          config: config ?? { ...CODEX_THREAD_CONFIG_OVERRIDES },
        },
      );
      const threadId = startResp.thread.id;
      let result = "";
      let resolved = false;
      // Fail closed: callers (topic generation, etc.) need to distinguish a
      // genuine empty response from a turn that errored or was interrupted.
      // We keep awaiting the same `done` to collect any final state, but throw
      // after archive so the caller sees the real failure.
      let failure: Error | null = null;
      // A usage limit (a kind in CODEX_USAGE_LIMIT_KINDS, as the streaming
      // turn reads it) fails with OneShotUsageLimitError. The app-server may
      // report one failure twice (error, then turn/completed): a later
      // report does not hide a usage limit.
      const fail = (
        message: string,
        error: { codexErrorInfo?: unknown } | null | undefined,
      ) => {
        if (failure instanceof OneShotUsageLimitError) return;
        failure = CODEX_USAGE_LIMIT_KINDS.has(error?.codexErrorInfo)
          ? new OneShotUsageLimitError(message)
          : new Error(message);
      };
      const done = new Promise<void>((resolve) => {
        client.onNotification((n) => {
          const params = n.params as Record<string, unknown> | null | undefined;
          if (params?.threadId !== threadId) return;
          if (n.method === "item/completed") {
            const item = params?.item as
              { type?: string; text?: string } | undefined;
            if (
              item?.type === "agentMessage" &&
              typeof item.text === "string"
            ) {
              result = item.text;
            }
          } else if (n.method === "turn/completed") {
            const turn = params?.turn as
              { status?: string; error?: TurnErrorLike | null } | undefined;
            if (turn?.status && turn.status !== "completed") {
              fail(
                `Codex one-shot turn ${turn.status}: ${turn.error?.message ?? "no detail"}`,
                turn.error,
              );
            }
            if (!resolved) {
              resolved = true;
              resolve();
            }
          } else if (n.method === "error") {
            // ErrorNotification text is at params.error.message (TurnError), not
            // params.message (mirrors the streaming error arm in handleNotification).
            const err = params?.error as TurnErrorLike | undefined;
            const msg = err?.message;
            fail(
              `Codex one-shot error: ${typeof msg === "string" ? msg : "unknown"}`,
              err,
            );
            if (!resolved) {
              resolved = true;
              resolve();
            }
          }
        });
      });
      const sandboxPolicy = below
        ? codexTurnSandboxPolicy("read-only", true)
        : null;
      await client.request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        ...(sandboxPolicy ? { sandboxPolicy } : {}),
      });
      await Promise.race([done, stopped.promise]);
      // Best-effort archive; ignore errors.
      try {
        await client.request("thread/archive", { threadId });
      } catch {}
      if (failure) throw failure as Error;
      return result;
    } finally {
      signal?.removeEventListener("abort", stop);
      await client.close();
      // The caller counts the call as running until its process is gone.
      if (signal) await client.processEnded?.();
    }
  },

  detectAuthError(text: string): boolean {
    return detectCodexAuthError(text);
  },

  // Without credentials Codex still takes the turn and retries the provider
  // until it reports a raw 401.
  // An isolated member's sign-in is read through their host, which this
  // sync check cannot wait for: unknown, so Codex reports its own failure,
  // as for a signed-out office agent. Proved by the rig case in
  // member-rig.integration.test.ts, "recovers a member's agent whose
  // stored conversation is gone or empty, and treats a signed-out member
  // Codex as an office one".
  isKnownSignedOut(env?: { [key: string]: string | undefined }): boolean {
    if (isMemberEnv(env)) return false;
    return !isCodexAuthenticated(env);
  },

  async getLoginInstructions(opts?: {
    env?: { [key: string]: string | undefined };
    credentialsRejected?: boolean;
  }): Promise<LoginInstructions> {
    // After a rejection, a card key is what Codex used (it wins over a
    // stored sign-in), so the key is wrong: neither a /clear nor a sign-in
    // helps until the member fixes or removes it on the Codex card. Else the
    // sign-in was rejected: the walkthrough below.
    if (
      opts?.credentialsRejected &&
      codexProviderKeyApplied(opts.env ?? officeAgentHost().baseEnv())
    ) {
      return {
        kind: "login",
        cardEligible: false,
        text: msg("systemEntries.loginInstructions.codexKeyRejected"),
      };
    }
    // Signed in already (auth.json present, or a card key): the
    // session predates the login, so a /clear is all the member needs.
    // After a rejection auth.json proves nothing: Codex re-reads it before it
    // gives up on a 401, so a failing session already holds what is on disk,
    // and a dead token stays there.
    if (
      !opts?.credentialsRejected &&
      (await isCodexAuthenticatedOnHost(opts?.env))
    ) {
      return {
        kind: "already_authed",
        cardEligible: false,
        text: msg("systemEntries.loginInstructions.codexSignedIn"),
      };
    }
    return {
      kind: "login",
      cardEligible: true,
      text: loginInstructions(),
    };
  },

  logoutCommand(): string {
    ensureCodexWrapperScript();
    return `${codexWrapperCommandForShell()} logout`;
  },
};
