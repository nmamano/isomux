// The office MCP servers of each agent and the chat affordances agents
// call (edit request, terminal command, read file, preview URL, browser,
// diff, ask outcomes). Moved out of createAgentManager
// (server/agent-manager.ts), which wires it.
import { agentShare, copyToMemberShare } from "./member-share-files.ts";
import { hostFor } from "./member-hosts.ts";
import { agentDiff } from "./agent-diff.ts";
import { AgentMovingError, type AgentHostWork } from "./agent-host-work.ts";
import { constants } from "fs";
import { open } from "fs/promises";
import { HostFileReadError, openHostFileRange } from "./agent-file-read.ts";
import type { AgentHost } from "./agent-host.ts";
import { FS_TIMEOUT_MS } from "./agent-runner/client.ts";
import { basename } from "path";
import {
  agentAccessOf,
  belowStandard,
  stopHasFolder,
  stopHasPack,
  type AgentAccess,
} from "../shared/agent-access.ts";
import { errMessage } from "../shared/errors.ts";
import {
  msg,
  renderLogText,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import type { AgentInfo, Attachment, LogEntry } from "../shared/types.ts";
import {
  checkTerminalCommand,
  probeEditFile,
  probeReadFile,
  MAX_READ_FILE_BYTES,
  TERMINAL_COMMAND_MAX_LEN,
  type CommandCheck,
  type PathRefusal,
} from "./affordance-checks.ts";
import type { ManagerDeps } from "./agent-manager.ts";
import { loopbackPort } from "./auth.ts";
import { CREDENTIAL_PATH_MESSAGE } from "./credential-store-paths.ts";
import {
  FOLDER_FILES_MCP_PATH,
  FOLDER_FILES_MCP_SERVER,
} from "./folder-files.ts";
import { english } from "./i18n.ts";
import { getAgentTokenRaw, resolveToken } from "./identity/tokens.ts";
import type { ManagedAgent } from "./internal-types.ts";
import { officeMcpToolNames } from "./mcp-endpoint.ts";
import {
  createMcpServerSources,
  mcpServersForUserId,
  mcpStartWait,
  type AgentMcpServer,
} from "./mcp-servers.ts";
import type { createMessageQueue } from "./message-queue.ts";
import { mimeTypeForFilename } from "./mime-types.ts";
import {
  getFilePath,
  saveFile as savePersistedFile,
  saveFileStream,
  type SaveFileStreamResult,
} from "./persistence.ts";
import {
  capturePreview,
  capturePreviewOnHost,
  type PreviewCaptureDeps,
} from "./preview-capture.ts";
import { memberFolderHost } from "./agent-folder.ts";
import { getUserById } from "./users.ts";
import { withMemberPack } from "./identity/member-pack.ts";
import type { Identity } from "./identity/index.ts";
import { capabilityFailureCode } from "./policy/capabilities.ts";

const SAVE_FAILED = {
  ok: false,
  status: 500,
  code: "save_failed",
  error: "failed to persist the screenshot",
} as const;

// The chat's terminal-command answer for each refusal (an HTTP 400 body).
const TERMINAL_COMMAND_ERRORS: Record<
  Exclude<CommandCheck, { ok: true }>["kind"],
  string
> = {
  empty: "empty command",
  too_long: `command too long (max ${TERMINAL_COMMAND_MAX_LEN} chars)`,
  multi_line: "command must be single-line; join steps with && or ;",
  control_byte: "command must not contain control characters other than Tab",
};

const END_CALL_MESSAGE =
  "The call ends when the text you write after this has been read to them, so say goodbye now. If they say more before that, the call stays open: end it again if they still want to. If they only say goodbye back, end it again and write nothing after it.";

export type AskReadFileCopy =
  | { ok: true; attachment: Attachment }
  | { ok: false; kind: "io_error"; path: string; message: string }
  // An isolated member's file that grew past the cap after its probe.
  | { ok: false; kind: "too_large"; path: string; size: number }
  | { ok: false; kind: "save_failed"; path: string };

// A file opened to be read in chunks; too_large when its size is over the
// cap at the open. close() ends the read on every path.
type FileChunks =
  | {
      ok: true;
      chunks: AsyncIterable<Uint8Array>;
      close(): Promise<void>;
    }
  | { ok: false; kind: "too_large"; size: number };

const COPY_CHUNK_BYTES = 1024 * 1024;

// An office host's file. The open does not block on a FIFO, and only a
// regular file is read.
async function localFileChunks(
  path: string,
  maxBytes: number,
): Promise<FileChunks> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const close = () => handle.close().catch(() => {});
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new Error(`${path} is not a regular file`);
    if (st.size > maxBytes) {
      await close();
      return { ok: false, kind: "too_large", size: st.size };
    }
  } catch (err) {
    await close();
    throw err;
  }
  async function* chunks(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  }
  return { ok: true, chunks: chunks(), close };
}

// An isolated member's file, through their runner's file-read entry, with
// the timeout of the runner's other file reads.
async function hostFileChunks(
  host: AgentHost,
  path: string,
  maxBytes: number,
): Promise<FileChunks> {
  try {
    const range = await openHostFileRange(host, path, {
      offset: 0,
      length: maxBytes,
      sizeMax: maxBytes,
      timeoutMs: FS_TIMEOUT_MS,
    });
    return { ok: true, chunks: range.bytes, close: () => range.close() };
  } catch (err) {
    if (err instanceof HostFileReadError && err.code === "too_large")
      return { ok: false, kind: "too_large", size: maxBytes + 1 };
    throw err;
  }
}

export interface AgentAffordancesDeps {
  agents: Map<string, ManagedAgent>;
  addLogEntry: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
    extra?: Partial<
      Pick<LogEntry, "diff" | "file" | "terminal" | "secretRequest">
    >,
    opts?: { durable?: boolean; open?: boolean },
  ) => unknown;
  // The entries of the agent's current conversation.
  agentLogs: (agentId: string) => readonly LogEntry[];
  prepareEnqueue: (agentId: string) => Promise<void>;
  enqueueMessage: ReturnType<typeof createMessageQueue>["enqueueMessage"];
  // The manager's browser action, with its default when none is paired.
  runBrowserAction: NonNullable<ManagerDeps["runBrowserAction"]>;
  // What runs for an agent on its host (agent-host-work.ts).
  hostWork?: Pick<AgentHostWork, "run">;
  // Defaults to "no computer" (tests that build affordances without it).
  runComputerAction?: ManagerDeps["runComputerAction"];
}

export function createAgentAffordances(deps: AgentAffordancesDeps) {
  const {
    agents,
    addLogEntry,
    agentLogs,
    prepareEnqueue,
    enqueueMessage,
    runBrowserAction,
  } = deps;
  const runComputerAction: NonNullable<ManagerDeps["runComputerAction"]> =
    deps.runComputerAction ??
    (() =>
      Promise.resolve({
        ok: false,
        status: 409,
        code: "no_computer",
        error: "Computer use is not available in this office.",
      }));

  // The remote MCP servers a member's agents get (server/mcp-servers.ts).
  // Never throws: a problem leaves servers out.
  const mcpSources = createMcpServerSources();
  // The one MCP server of an agent below standard: the office's own /mcp,
  // with the agent's token (none at chat). The member's and the office's
  // connections are off.
  function officeMcpServerFor(
    agentId: string,
    access: AgentAccess,
  ): AgentMcpServer[] {
    const token = getAgentTokenRaw(agentId);
    if (!stopHasPack(access) || !token) return [];
    return [
      {
        name: "isomux",
        url: `http://127.0.0.1:${loopbackPort()}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    ];
  }

  // The file tools of a Codex agent at folder or web: Isomux's isomux_files
  // server (folder-mcp-endpoint.ts) on the agent's token. Codex has no file
  // reading tool without its shell; Claude and OpenCode have their own.
  function folderFilesServerFor(
    agentId: string,
    agentType: string,
    access: AgentAccess,
  ): AgentMcpServer[] {
    const token = getAgentTokenRaw(agentId);
    if (agentType !== "codex" || !stopHasFolder(access) || !token) return [];
    return [
      {
        name: FOLDER_FILES_MCP_SERVER,
        url: `http://127.0.0.1:${loopbackPort()}${FOLDER_FILES_MCP_PATH}`,
        headers: { Authorization: `Bearer ${token}` },
      },
    ];
  }

  // The office MCP server's tool names for the agent's token: an OpenCode
  // agent below standard allows exactly these (task e77304b1). None at chat.
  // At a session start, outside a request: a capability set the policy core
  // could not build gives no tools for this session, never a failed start.
  function officeToolsFor(agentId: string, access: AgentAccess): string[] {
    const token = getAgentTokenRaw(agentId);
    if (!stopHasPack(access) || !token) return [];
    let identity: Identity | null;
    try {
      identity = resolveToken(token);
    } catch (err) {
      const failure = capabilityFailureCode(err);
      if (failure === null) throw err;
      console.error(
        `[policy] office tools for agent ${agentId}: none, the capability set could not be built (${failure})`,
      );
      return [];
    }
    return identity
      ? officeMcpToolNames(withMemberPack(identity, getUserById))
      : [];
  }

  function agentMcpServers(userId: string | null | undefined) {
    return mcpServersForUserId(mcpSources, userId);
  }

  // What the next start of a sleeping agent waits for: the MCP servers with
  // a sign-in, after a restart. Null: nothing. flushQueue waits, and so does
  // the early start for a call (session-wake.ts); a send that would start the
  // session goes in the queue instead. An agent below standard gets none of
  // these servers (createSession), and an agent that is not dormant keeps the
  // paths of a broken session.
  function mcpWaitOf(managed: ManagedAgent): Promise<void> | null {
    if (managed.sessionManager.session || !managed.info.dormant) return null;
    if (belowStandard(agentAccessOf(managed.info))) return null;
    return mcpStartWait(mcpSources, managed.info.userId);
  }

  function tokenUserIdFor(info: AgentInfo): string | null {
    return info.userId;
  }

  /**
   * The two "too large" system entries. The size is a value each reader
   * words in their number format (ruling 12); the sentences are the ones
   * /isomux-edit and the read-file path already showed.
   */
  function editorTooLargeText(path: string, bytes: number): LogMessage {
    return msg("systemEntries.pathRefusal.tooLarge", {
      path,
      size: { bytes },
    });
  }

  function readTooLargeText(path: string, bytes: number): LogMessage {
    return msg("systemEntries.fileTooLargeToDisplay", {
      path,
      size: { bytes },
      limit: { number: MAX_READ_FILE_BYTES / (1024 * 1024), digits: 0 },
    });
  }

  // The system line for a path an affordance refused. bad_path never gets
  // here: the chat ops answer it with a 400.
  function pathRefusalText(
    refusal: Pick<PathRefusal, "kind" | "path" | "size" | "message">,
    opening: "edit" | "read",
  ): LogMessage {
    const path = refusal.path;
    switch (refusal.kind) {
      case "not_found":
        return msg("systemEntries.pathRefusal.notFound", { path });
      case "not_file":
        return msg("systemEntries.pathRefusal.notFile", { path });
      case "binary":
        return msg("systemEntries.pathRefusal.binary", { path });
      case "credential":
        return msg("systemEntries.pathRefusal.credential", { path });
      case "too_large":
        return opening === "edit"
          ? editorTooLargeText(path, refusal.size ?? 0)
          : readTooLargeText(path, refusal.size ?? 0);
      default:
        return msg(
          opening === "edit"
            ? "systemEntries.fileOpenFailed"
            : "systemEntries.fileReadFailed",
          { path, message: refusal.message ?? "" },
        );
    }
  }

  // Run the same path-resolution as /isomux-edit and emit an `edit-request` log
  // entry so the member can open the file in the editor side panel. Mirrors
  // emitAgentDiff. The card shows an [Open in editor] button. With `open`, the
  // live event also asks each client that has this chat on screen to open the
  // file once (task 043bf145); the server never opens a panel itself. The
  // probe makes a typo'd path a system message instead of a dead card.
  async function emitAgentEditRequest(
    agentId: string,
    rawPath: string,
    opts?: { open?: boolean },
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const managed = agents.get(agentId);
    if (!managed) return { ok: false, status: 404, error: "agent not found" };
    const probe = await probeEditFile(
      rawPath,
      managed.info.cwd,
      hostFor(managed.info.userId),
    );
    if (!agents.has(agentId))
      return { ok: false, status: 404, error: "agent not found" };
    if (!probe.ok) {
      if (probe.kind === "bad_path")
        return { ok: false, status: 400, error: "missing or empty path" };
      addLogEntry(agentId, "system", pathRefusalText(probe, "edit"));
      return { ok: true };
    }
    addLogEntry(
      agentId,
      "edit-request",
      probe.file.path,
      undefined,
      undefined,
      { file: probe.file },
      { open: opts?.open },
    );
    return { ok: true };
  }

  // Validate a command string and emit a `terminal-command` log entry so the
  // member sees a [Copy to terminal] card. Mirrors emitAgentEditRequest,
  // including `open`; the command is never run.
  function emitAgentTerminalCommand(
    agentId: string,
    rawCommand: string,
    opts?: { open?: boolean },
  ): { ok: true } | { ok: false; status: number; error: string } {
    const managed = agents.get(agentId);
    if (!managed) return { ok: false, status: 404, error: "agent not found" };
    if (typeof rawCommand !== "string")
      return { ok: false, status: 400, error: "command must be a string" };
    const checked = checkTerminalCommand(rawCommand);
    if (!checked.ok)
      return {
        ok: false,
        status: 400,
        error: TERMINAL_COMMAND_ERRORS[checked.kind],
      };
    addLogEntry(
      agentId,
      "terminal-command",
      checked.command,
      undefined,
      undefined,
      { terminal: { command: checked.command } },
      { open: opts?.open },
    );
    return { ok: true };
  }

  // The agent ends a member's voice call with it (task c34d333c). The office
  // does not see a call: the member's page has it, and hangs up when it reads
  // this entry (ui/voice-call/call.ts). So the check is only that the agent has
  // words of a call in this conversation.
  function emitAgentEndCall(
    agentId: string,
  ):
    | { ok: true; message: string }
    | { ok: false; status: number; code: string; error: string } {
    if (!agents.has(agentId))
      return {
        ok: false,
        status: 404,
        code: "not_found",
        error: "agent not found",
      };
    const onCall = agentLogs(agentId).some(
      (entry) => entry.kind === "user_message" && entry.metadata?.call === true,
    );
    if (!onCall)
      return {
        ok: false,
        status: 409,
        code: "no_call",
        error: "No member spoke to you on a call in this conversation.",
      };
    addLogEntry(agentId, "system", msg("systemEntries.callEnding"));
    return { ok: true, message: END_CALL_MESSAGE };
  }

  // A secret request's outcome: the system entry that records it (it also
  // settles a card from a server before secret requests were asks), and the
  // same line to the agent as an office notice from the member who answered.
  function emitAgentSecretRequestSettled(
    agentId: string,
    requestId: string,
    outcome: "saved" | "declined",
    line: LogMessage,
    answeredBy: string,
  ): void {
    emitAgentAskOutcome(
      agentId,
      line,
      { secretRequestSettled: requestId, outcome },
      answeredBy,
    );
  }

  // A sudo request's outcome (task 43a28eed): the system entry, and the
  // notice to the agent, `notice` in place of the line when given, none
  // when null.
  function emitAgentSudoRequestReport(
    agentId: string,
    requestId: string,
    outcome: string,
    line: LogMessage,
    member: string,
    notice: string | null | undefined,
  ): void {
    emitAgentAskOutcome(
      agentId,
      line,
      { sudoRequestSettled: requestId, outcome },
      member,
      notice,
    );
  }

  // A step ask closed itself (task c71cb60f): its step is done.
  function emitAgentStepAskDone(
    agentId: string,
    askId: string,
    line: LogMessage,
    memberUserId: string,
  ): void {
    emitAgentAskOutcome(agentId, line, { stepAskDone: askId }, memberUserId);
  }

  // A computer prompt card settled (task 1557fc23): the system line, and
  // `notice` to an agent whose call stopped waiting for it, from the
  // computer's member.
  function emitAgentComputerPromptReport(
    agentId: string,
    line: LogMessage,
    memberUserId: string,
    notice: string,
  ): void {
    emitAgentAskOutcome(
      agentId,
      line,
      { computerPromptSettled: true },
      memberUserId,
      notice,
    );
  }

  // The end of a member's Run of an ask's command (task c3b91695) that did
  // not answer the ask: the system entry, and `notice` to the agent from the
  // member who ran it.
  function emitAgentAskRunReport(
    agentId: string,
    askId: string,
    line: LogMessage,
    memberUserId: string,
    notice: string,
  ): void {
    emitAgentAskOutcome(agentId, line, { askRun: askId }, memberUserId, notice);
  }

  // The end of a member's Run of a refused command (task 0faacc4e): the
  // system entry with the run in `metadata`, and `notice` to the agent from
  // the member who ran it.
  function emitAgentDeniedCommandRun(
    agentId: string,
    line: LogMessage,
    metadata: Record<string, unknown>,
    memberUserId: string,
    notice: string,
  ): void {
    emitAgentAskOutcome(agentId, line, metadata, memberUserId, notice);
  }

  // An ask's outcome the agent did not see happen: a system line in its
  // chat (with `metadata`), and the same line to the agent as an office
  // notice from `member`, whose turn and usage cap it is.
  function emitAgentAskOutcome(
    agentId: string,
    line: LogMessage,
    metadata: Record<string, unknown>,
    member: string,
    notice?: string | null,
  ): void {
    if (!agents.has(agentId)) return;
    addLogEntry(agentId, "system", line, metadata);
    if (notice === null) return;
    const username = getUserById(member)?.name;
    void prepareEnqueue(agentId)
      .then(() => {
        const result = enqueueMessage(agentId, {
          sender: { kind: "user", ...(username ? { username } : {}) },
          text: notice ?? `[Isomux: ${renderLogText(english, line)}]`,
          notice: true,
        });
        if (!result.ok)
          console.error(
            `[asks] the agent was not told an outcome: ${result.status} ${result.error}`,
          );
      })
      .catch(() => console.error("[asks] the agent was not told an outcome"));
  }

  // Copy a path that passed probeReadFile into the agent's files dir
  // (hash-deduped as saveFile). The read-file chip and an ask's read file
  // both show this copy, so the member sees the bytes of the moment the agent
  // sent it. Null when the agent is gone.
  // The file streams to disk in chunks, never whole in memory (task
  // 9074113e): an office agent's with this process's fs, an isolated
  // member's through their host's file-read entry. At most maxBytes (a
  // messaging reply's files pass their app's cap).
  async function copyAskReadFile(
    agentId: string,
    absPath: string,
    maxBytes: number = MAX_READ_FILE_BYTES,
  ): Promise<AskReadFileCopy | null> {
    const managed = agents.get(agentId);
    if (!managed) return null;
    const host = hostFor(managed.info.userId);
    const originalName = basename(absPath);
    let opened: FileChunks;
    try {
      opened =
        host.kind === "local"
          ? await localFileChunks(absPath, maxBytes)
          : await hostFileChunks(host, absPath, maxBytes);
    } catch (err) {
      return {
        ok: false,
        kind: "io_error",
        path: absPath,
        message: errMessage(err),
      };
    }
    if (!opened.ok) return { ...opened, path: absPath };
    let saved: SaveFileStreamResult;
    try {
      if (!agents.has(agentId)) return null;
      saved = await saveFileStream(
        agentId,
        opened.chunks,
        mimeTypeForFilename(originalName),
        originalName,
        maxBytes,
      );
    } finally {
      await opened.close();
    }
    if (!agents.has(agentId)) return null;
    if (saved.ok) return saved;
    if (saved.kind === "read_failed")
      return {
        ok: false,
        kind: "io_error",
        path: absPath,
        message: saved.message,
      };
    return saved.kind === "too_large"
      ? { ok: false, kind: "too_large", path: absPath, size: saved.size }
      : { ok: false, kind: "save_failed", path: absPath };
  }

  // Resolve a path against the agent's cwd, copy it into the agent's files dir,
  // and emit a `file-view` log entry so the UI renders the attachment inline.
  // Replaces the older convention of asking agents to Read an image so the
  // Claude SDK's tool_result image extraction would surface it. Mirrors
  // emitAgentEditRequest's error-surface pattern: path/size/io failures become
  // system messages, not HTTP errors.
  async function emitAgentReadFile(
    agentId: string,
    rawPath: string,
  ): Promise<
    { ok: true } | { ok: false; status: number; code?: string; error: string }
  > {
    const managed = agents.get(agentId);
    if (!managed) return { ok: false, status: 404, error: "agent not found" };
    const probe = await probeReadFile(
      rawPath,
      managed.info.cwd,
      hostFor(managed.info.userId),
    );
    if (!agents.has(agentId))
      return { ok: false, status: 404, error: "agent not found" };
    if (!probe.ok) {
      if (probe.kind === "bad_path")
        return { ok: false, status: 400, error: "missing or empty path" };
      if (probe.kind === "credential")
        return {
          ok: false,
          status: 403,
          code: "credential_path",
          error: CREDENTIAL_PATH_MESSAGE,
        };
      addLogEntry(agentId, "system", pathRefusalText(probe, "read"));
      return { ok: true };
    }
    const copied = await copyAskReadFile(agentId, probe.path);
    if (!copied) return { ok: false, status: 404, error: "agent not found" };
    if (!copied.ok) {
      addLogEntry(
        agentId,
        "system",
        copied.kind === "save_failed"
          ? msg("systemEntries.fileSaveFailed", {
              path: probe.path,
            })
          : pathRefusalText(copied, "read"),
      );
      return { ok: true };
    }
    addLogEntry(
      agentId,
      "file-view",
      copied.attachment.originalName,
      undefined,
      [copied.attachment],
    );
    return { ok: true };
  }

  // Save a screenshot PNG in the agent's files dir. The stored name can differ
  // from the requested one (a collision adds _2), so the absolute path comes
  // from the saved attachment: the agent gets it back to attach to an ask.
  function saveScreenshot(
    agentId: string,
    png: Buffer,
    filename: string,
  ): { att: Attachment; path: string } | null {
    const att = savePersistedFile(agentId, png, "image/png", filename);
    const stored = att ? getFilePath(agentId, att.filename) : null;
    if (!att || !stored) return null;
    // A member's agent cannot read LOGS_DIR: it gets the copy in their share,
    // under the same name, or the save fails (member-share-files.ts).
    const share = agentShare(agentId);
    if (!share) return { att, path: stored };
    try {
      return {
        att,
        path: copyToMemberShare(share, agentId, att.filename, stored),
      };
    } catch (error) {
      console.error(
        `[preview] ${agentId}: cannot copy ${att.filename} to the member's share: ${(error as Error).message}`,
      );
      return null;
    }
  }

  // Screenshot a URL (headless Chrome CLI via preview-capture.ts)
  // and emit a `file-view` card, reusing read-file's attachment path. Used by
  // POST /api/agents/:id/preview-url. Unlike the sync
  // affordances this is async, and failures return structured HTTP errors
  // (status + code) instead of system chat messages: a failed screenshot has
  // no member-facing value, and the calling agent is the one who must react
  // (start the dev server, fix the URL, retry). The entry's `content` is the
  // sanitized origin+pathname; the UI renders it as a visible caption.
  async function emitAgentPreviewUrl(
    agentId: string,
    body: unknown,
    appGrant?: PreviewCaptureDeps["appGrant"],
  ): Promise<
    | { ok: true; path: string }
    | { ok: false; status: number; code: string; error: string }
  > {
    const managed = agents.get(agentId);
    if (!managed)
      return {
        ok: false,
        status: 404,
        code: "not_found",
        error: "agent not found",
      };
    // An isolated member's agent captures as the member, through the host
    // of its manager; every other agent as the office user.
    const memberHost = memberFolderHost(managed.info.userId);
    const capture = () =>
      memberHost
        ? capturePreviewOnHost(body, memberHost, { appGrant })
        : capturePreview(body, { appGrant });
    let result: Awaited<ReturnType<typeof capture>>;
    try {
      result = deps.hostWork
        ? await deps.hostWork.run(agentId, "a screenshot", capture)
        : await capture();
    } catch (err) {
      if (!(err instanceof AgentMovingError)) throw err;
      return {
        ok: false,
        status: 409,
        code: "move_in_progress",
        error: err.message,
      };
    }
    if (!result.ok) return result;
    const saved = saveScreenshot(agentId, result.png, result.filename);
    if (!saved) return SAVE_FAILED;
    const { att, path } = saved;
    // metadata.preview marks the caption as renderable: the UI shows
    // `content` under the image ONLY for entries carrying this marker, so
    // read-file cards (content = the attachment's own filename) and any other
    // file-view producer stay caption-free by explicit contract, not
    // inference.
    addLogEntry(agentId, "file-view", result.caption, { preview: true }, [att]);
    return { ok: true, path };
  }

  // Drive a page in the paired Chrome browser (server/browser-extension-session.ts) for
  // POST /api/agents/:id/browser. Unlike the other affordances this answers
  // with DATA - the agent reads the page out of the response - so the payload
  // travels back to the handler instead of into the chat. The one exception is
  // the screenshot action: its PNG becomes the same `file-view` preview card
  // preview-url emits, and the bytes are dropped from the response, because a
  // base64 image in a curl result is worth nothing to the agent and costs it a
  // large part of a context window. The response names the saved file instead.
  async function runAgentBrowserAction(
    agentId: string,
    body: unknown,
  ): Promise<
    | {
        ok: true;
        url: string;
        title: string;
        snapshot?: string;
        text?: string;
        closed?: boolean;
        path?: string;
      }
    | {
        ok: false;
        status: number;
        code: string;
        error: string;
        dialogs?: { type: string; message: string; accepted: boolean }[];
      }
  > {
    const managed = agents.get(agentId);
    if (!managed)
      return {
        ok: false,
        status: 404,
        code: "not_found",
        error: "agent not found",
      };
    const result = await runBrowserAction(
      agentId,
      body,
      managed.info.userId ?? null,
    );
    if (!result.ok) return result;
    const { png, filename, caption, ...payload } = result;
    if (png && filename && caption) {
      const saved = saveScreenshot(agentId, png, filename);
      if (!saved) return SAVE_FAILED;
      addLogEntry(agentId, "file-view", caption, { preview: true }, [
        saved.att,
      ]);
      return { ...payload, path: saved.path };
    }
    return payload;
  }

  // Use an app on the manager's paired computer (server/computer-service.ts)
  // for POST /api/agents/:id/computer. Like the browser action it answers
  // with data; a screenshot becomes a `file-view` card and the response
  // names the saved file. The office picks the file name.
  async function runAgentComputerAction(
    agentId: string,
    body: unknown,
  ): Promise<
    | ({ ok: true; path?: string } & Record<string, unknown>)
    | { ok: false; status: number; code: string; error: string }
  > {
    const managed = agents.get(agentId);
    if (!managed)
      return {
        ok: false,
        status: 404,
        code: "not_found",
        error: "agent not found",
      };
    const member = managed.info.userId;
    if (!member)
      return {
        ok: false,
        status: 409,
        code: "no_computer",
        error: "This agent has no manager, so it has no computer to use.",
      };
    const result = await runComputerAction(
      member,
      { id: agentId, name: managed.info.name },
      body,
    );
    if (!result.ok) return result;
    const { png, ...payload } = result;
    if (!png) return payload;
    const filename = `computer-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
    const saved = saveScreenshot(agentId, Buffer.from(png), filename);
    if (!saved) return SAVE_FAILED;
    // No caption: like a read-file card, the card shows the file.
    addLogEntry(agentId, "file-view", saved.att.filename, undefined, [
      saved.att,
    ]);
    return { ...payload, path: saved.path };
  }

  // Run the same diff machinery as /isomux-diff and emit the result into the
  // agent's chat stream. Used by POST /api/agents/:id/diff so an agent can show
  // the member a styled diff card without the member invoking the slash command.
  async function emitAgentDiff(
    agentId: string,
    dir?: string,
    commit?: string,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const managed = agents.get(agentId);
    if (!managed) return { ok: false, status: 404, error: "agent not found" };
    const result = await agentDiff(deps.hostWork, managed.info, {
      dir,
      commit,
    });
    switch (result.kind) {
      case "bad_dir":
        return {
          ok: false,
          status: 400,
          error: `\`${result.attempted}\` is not a directory`,
        };
      case "not_repo":
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.diffNotRepo", {
            path: result.cwd,
          }),
        );
        break;
      case "git_error":
        addLogEntry(agentId, "system", [
          msg("systemEntries.diffFailed", { path: result.cwd }),
          `\n\n\`\`\`\n${result.message}\n\`\`\``,
        ]);
        break;
      case "bad_commit":
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.diffBadDir", {
            path: result.attempted,
            message: result.message,
          }),
        );
        break;
      case "clean":
        addLogEntry(
          agentId,
          "system",
          commit
            ? msg("systemEntries.diffEmptyCommit", { commit })
            : msg("systemEntries.diffClean", {
                path: result.cwd,
              }),
        );
        break;
      case "ok":
        addLogEntry(agentId, "diff", result.summary, undefined, undefined, {
          diff: result.payload,
        });
        break;
    }
    return { ok: true };
  }

  return {
    officeMcpServerFor,
    folderFilesServerFor,
    officeToolsFor,
    agentMcpServers,
    mcpWaitOf,
    tokenUserIdFor,
    emitAgentEditRequest,
    emitAgentTerminalCommand,
    emitAgentEndCall,
    emitAgentSecretRequestSettled,
    emitAgentSudoRequestReport,
    emitAgentAskRunReport,
    emitAgentDeniedCommandRun,
    emitAgentStepAskDone,
    emitAgentComputerPromptReport,
    copyAskReadFile,
    emitAgentReadFile,
    emitAgentPreviewUrl,
    runAgentBrowserAction,
    runAgentComputerAction,
    emitAgentDiff,
  };
}
