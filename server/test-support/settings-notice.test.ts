// A settings edit that restarts the agent's process tells the agent, on its
// next turn, what changed and who changed it; the chat shows the same entry
// (server/settings-notice.ts).
//
// Seam: the real harness (auth, the PATCH route, the /model pick) with a
// FakeBackend. A send containing "hold" keeps its turn running.

import { describe, it, expect, afterEach, setSystemTime } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  removeClaudeCloudEntry,
  saveClaudeCloudEntry,
} from "../claude-cloud-entries.ts";
import { claudeFileMentions } from "./claude-file-mentions.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import type { NormalizedEvent } from "../backends/types.ts";
import { english } from "../i18n.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import {
  effortDisplayLabel,
  familyDisplayLabel,
  type AgentInfo,
  type LogEntry,
} from "../../shared/types.ts";

let server: TestServer | null = null;

afterEach(async () => {
  removeClaudeCloudEntry({ office: true });
  await server?.stop();
  server = null;
  clearTestManagedOfficeEnv();
});

const t = english.t;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, label: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

function holdingBackend(storedSessionState?: "durable" | "empty"): FakeBackend {
  return new FakeBackend({
    storedSessionState,
    session: {
      onSend: (text, _a, s) => {
        if (!text.includes("hold")) s.completeTurn({ text: "ok" });
      },
    },
  });
}

const agentOf = (srv: TestServer, id: string): AgentInfo =>
  srv.agentManager.getAgent(id)!;

const session = (srv: TestServer, id: string): FakeSession =>
  srv.fakeBackend.sessionForAgent(id)!;

// The live queue (getAgent's info.queue is not kept current).
const queued = (srv: TestServer, id: string) =>
  srv.agentManager.getAllAgents().find((a) => a.id === id)!.queue.length;

// A Claude resume needs the session's .jsonl under CLAUDE_CONFIG_DIR.
const claudeEnv = (srv: TestServer) => ({
  CLAUDE_CONFIG_DIR: join(srv.stateRoot, "claude-config"),
});

function stubClaudeSession(srv: TestServer, cwd: string, sessionId: string) {
  const env = claudeEnv(srv);
  const projectDir = claudeProjectDir(cwd, env);
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, `${sessionId}.jsonl`), "");
}

// A privileged agent of the owner, to edit as an agent caller.
async function editorAgent(srv: TestServer, ownerName: string) {
  const owner = getUserByName(ownerName)!;
  const editor = await srv.agentManager.spawn(
    "Editor",
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    owner.name,
    "claude",
    undefined,
    owner.id,
  );
  await srv.agentManager.setPrivileged(editor!.id, true);
  return { bearer: getAgentTokenRaw(editor!.id)! };
}

// A live Claude agent with a resumable conversation. `env`: more office
// variables.
async function liveAgent(
  srv: TestServer,
  cwd = srv.workDir,
  opts: { effort?: AgentInfo["effort"]; env?: Record<string, string> } = {},
) {
  setTestManagedOfficeEnv({ ...claudeEnv(srv), ...opts.env });
  const info = await srv.agentManager.spawn(
    "Notice",
    cwd,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    "opus",
    opts.effort ?? "high",
    undefined,
    "claude",
  );
  if (!info) throw new Error("spawn failed");
  await turn(srv, info.id, "first");
  stubClaudeSession(srv, cwd, srv.agentManager.getCurrentSessionId(info.id)!);
  return info.id;
}

async function turn(srv: TestServer, id: string, text: string) {
  await srv.agentManager.sendMessage(id, text, "tester");
  await waitUntil(
    () =>
      session(srv, id).sent.some((m) => m.text.includes(text)) &&
      agentOf(srv, id).state === "waiting_for_response",
    `turn ${text}`,
  );
}

async function patch(
  srv: TestServer,
  id: string,
  body: Record<string, unknown>,
  auth: { rawSessionId?: string; bearer?: string },
) {
  const res = await srv.http(`/api/agents/${id}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
    },
    body: JSON.stringify(body),
    rawSessionId: auth.rawSessionId,
  });
  if (res.status !== 200)
    throw new Error(`PATCH ${res.status}: ${await res.text()}`);
}

const NOTICE_BLOCK =
  /--- begin isomux: settings-notice ---\n([\s\S]*?)\n--- end/;

// The settings-notice block of the send that carried `text`, or null.
function noticeSentWith(srv: TestServer, id: string, text: string) {
  const sent = session(srv, id).sent.find((m) => m.text.includes(text));
  if (!sent) throw new Error(`no send with ${text}`);
  return NOTICE_BLOCK.exec(sent.text)?.[1] ?? null;
}

// A live Codex agent with a conversation.
async function liveCodex(srv: TestServer, cwd = srv.workDir) {
  const info = await srv.agentManager.spawn(
    "Codex",
    cwd,
    "on-request",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    undefined,
    "codex",
    "workspace-write",
  );
  if (!info) throw new Error("spawn failed");
  await turn(srv, info.id, "first");
  return info.id;
}

const systemEntries = (srv: TestServer, id: string): LogEntry[] =>
  srv.agentManager.getAgentLogs(id).filter((e) => e.kind === "system");

const header = (names: string) =>
  t("systemEntries.settingsNotice.changed", { names });
const line = (setting: string, from: string, to: string) =>
  t("systemEntries.settingsNotice.change", { setting, from, to });

describe("settings notice", () => {
  it("a model edit: the next turn tells the agent and the chat, once", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const models = agentOf(srv, id).claudeFamilyModels;

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    // Nothing shows before the next turn.
    expect(
      systemEntries(srv, id).some((e) =>
        String(e.content).startsWith(header("Morgan")),
      ),
    ).toBe(false);
    const logsBefore = srv.agentManager.getAgentLogs(id).length;
    await turn(srv, id, "after-model");

    const notice = noticeSentWith(srv, id, "after-model");
    const expected = [
      header("Morgan"),
      line(
        t("common.field.model"),
        familyDisplayLabel("opus", models),
        familyDisplayLabel("sonnet", models),
      ),
    ].join("\n");
    expect(notice).toBe(expected);
    // The member sees the same entry, with the message it went out with.
    const added = srv.agentManager.getAgentLogs(id).slice(logsBefore);
    const shown = added.filter(
      (e) => e.kind === "system" && e.content === expected,
    );
    expect(shown).toHaveLength(1);
    // Marked, so the chat shows the lines as a system message.
    expect(shown[0].metadata?.notice).toBe("settings");

    // One-shot.
    await turn(srv, id, "later");
    expect(noticeSentWith(srv, id, "later")).toBeNull();
    expect(
      srv.agentManager
        .getAgentLogs(id)
        .filter((e) => e.kind === "system" && e.content === expected),
    ).toHaveLength(1);
  });

  it("effort and permission mode in one edit go in one notice, named by an agent caller", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const editor = await editorAgent(srv, owner.username);

    await patch(
      srv,
      id,
      { effort: "low", permissionMode: "bypassPermissions" },
      editor,
    );
    await turn(srv, id, "after-two");

    expect(noticeSentWith(srv, id, "after-two")).toBe(
      [
        header("Editor"),
        line(
          t("common.field.effort"),
          effortDisplayLabel(t, "high"),
          effortDisplayLabel(t, "low"),
        ),
        line(
          t("common.field.permissionMode"),
          t("dialogs.agent.permission.claudeDefault"),
          t("common.permission.claudeBypass"),
        ),
      ].join("\n"),
    );
  });

  it("a Codex sandbox and approval policy edit uses the dialog's words", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const info = await srv.agentManager.spawn(
      "Codex",
      srv.workDir,
      "on-request",
      undefined,
      undefined,
      srv.agentManager.getRooms()[0].id,
      undefined,
      undefined,
      undefined,
      undefined,
      "codex",
      "workspace-write",
    );
    const id = info!.id;
    await turn(srv, id, "first");

    await patch(
      srv,
      id,
      { codexSandbox: "read-only", permissionMode: "untrusted" },
      owner,
    );
    await turn(srv, id, "after-sandbox");

    expect(noticeSentWith(srv, id, "after-sandbox")).toBe(
      [
        header("Morgan"),
        line(
          t("common.field.approvalPolicy"),
          t("dialogs.agent.permission.codexOnRequest"),
          t("dialogs.agent.permission.codexUntrusted"),
        ),
        line(
          t("common.field.sandbox"),
          t("common.sandbox.workspaceWrite"),
          t("common.sandbox.readOnly"),
        ),
      ].join("\n"),
    );
  });

  it("a working folder edit shows the path as typed", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const from = join(srv.workDir, "folder-a");
    const to = join(srv.workDir, "folder-b");
    mkdirSync(from, { recursive: true });
    mkdirSync(to, { recursive: true });
    const id = await liveAgent(srv, from);
    const typed = `${to}/`;

    await patch(srv, id, { cwd: typed }, owner);
    expect(agentOf(srv, id).cwd).toBe(to);
    await turn(srv, id, "after-cwd");

    expect(noticeSentWith(srv, id, "after-cwd")).toBe(
      [
        header("Morgan"),
        line(t("common.field.workingDirectory"), from, typed),
      ].join("\n"),
    );
  });

  // Task 300166c2: a notice quotes values a member or an agent wrote (a
  // folder path, a caller's name), so an at-sign in one must not make the
  // engine read a file.
  it("a working folder whose path holds a file mention reaches the engine defused", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const from = join(srv.workDir, "folder-a");
    const to = join(srv.workDir, "folder @", "srv", "canary");
    mkdirSync(from, { recursive: true });
    mkdirSync(to, { recursive: true });
    const id = await liveAgent(srv, from);

    await patch(srv, id, { cwd: to }, owner);
    expect(agentOf(srv, id).cwd).toBe(to);
    await turn(srv, id, "after-cwd");

    const notice = noticeSentWith(srv, id, "after-cwd");
    expect(notice).toContain("canary");
    const sent = session(srv, id).sent.find((m) =>
      m.text.includes("after-cwd"),
    )!;
    expect(claudeFileMentions(sent.text)).toEqual([]);
  });

  it("two edits before a turn merge: the latest value wins, the oldest old value stays", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const editor = await editorAgent(srv, owner.username);
    const models = agentOf(srv, id).claudeFamilyModels;

    await patch(srv, id, { modelFamily: "sonnet", effort: "low" }, owner);
    await patch(srv, id, { modelFamily: "haiku", effort: "high" }, editor);
    await turn(srv, id, "after-merge");

    // Effort is back at its old value, so only the model line is left.
    expect(noticeSentWith(srv, id, "after-merge")).toBe(
      [
        header("Morgan, Editor"),
        line(
          t("common.field.model"),
          familyDisplayLabel("opus", models),
          familyDisplayLabel("haiku", models),
        ),
      ].join("\n"),
    );
  });

  it("an edit that stops a running turn says so, on the queued message the restart sends", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const models = agentOf(srv, id).claudeFamilyModels;

    void srv.agentManager.sendMessage(id, "hold", "tester");
    await waitUntil(
      () => agentOf(srv, id).state === "thinking",
      "turn running",
    );
    void srv.agentManager.sendMessage(id, "queued-one", "tester");
    await waitUntil(() => queued(srv, id) === 1, "message queued");
    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await waitUntil(
      () => session(srv, id).sent.some((m) => m.text.includes("queued-one")),
      "queued message sent",
    );

    expect(noticeSentWith(srv, id, "queued-one")).toBe(
      [
        header("Morgan"),
        line(
          t("common.field.model"),
          familyDisplayLabel("opus", models),
          familyDisplayLabel("sonnet", models),
        ),
        `${t("systemEntries.settingsNotice.interrupted")} ${t("systemEntries.wake.inFlightWarning")}`,
      ].join("\n"),
    );
  });

  it("a turn parked on a permission prompt counts as stopped", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);

    void srv.agentManager.sendMessage(id, "hold", "tester");
    await waitUntil(
      () => agentOf(srv, id).state === "thinking",
      "turn running",
    );
    session(srv, id).push({
      kind: "approval_request",
      approvalId: "ap-1",
      toolName: "Bash",
      input: { command: "ls" },
    } as never);
    await waitUntil(
      () => agentOf(srv, id).pendingPrompt === "permission",
      "parked",
    );
    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await turn(srv, id, "after-park");

    expect(noticeSentWith(srv, id, "after-park")).toContain(
      t("systemEntries.settingsNotice.interrupted"),
    );
  });

  it("an effort the new model lacks is named with the model", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    // On Bedrock in a region in no geo, Sonnet is a limited family: it has
    // no "max" effort. The office runs on Bedrock through its entry (task
    // e1aabe70).
    saveClaudeCloudEntry(
      { office: true },
      {
        cloud: "bedrock",
        region: "sa-east-1",
        credential: { kind: "machine" },
      },
    );
    const id = await liveAgent(srv, srv.workDir, { effort: "max" });
    const models = agentOf(srv, id).claudeFamilyModels;

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    const downgraded = agentOf(srv, id).effort;
    expect(downgraded).not.toBe("max");
    await turn(srv, id, "after-downgrade");

    expect(noticeSentWith(srv, id, "after-downgrade")).toBe(
      [
        header("Morgan"),
        line(
          t("common.field.model"),
          familyDisplayLabel("opus", models),
          familyDisplayLabel("sonnet", models),
        ),
        line(
          t("common.field.effort"),
          effortDisplayLabel(t, "max"),
          effortDisplayLabel(t, downgraded),
        ),
      ].join("\n"),
    );
  });

  it("a setting set back to its old value before the turn leaves no notice", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await patch(srv, id, { modelFamily: "opus" }, owner);
    await turn(srv, id, "after-back");

    expect(noticeSentWith(srv, id, "after-back")).toBeNull();
  });

  it("a working folder edit on a dormant Claude agent arms the notice", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const from = join(srv.workDir, "dormant-a");
    const to = join(srv.workDir, "dormant-b");
    mkdirSync(from, { recursive: true });
    mkdirSync(to, { recursive: true });
    const id = await liveAgent(srv, from);
    expect(await srv.agentManager.demoteToLazy(id)).toBe(true);
    const sessions = srv.fakeBackend.sessions.length;

    await patch(srv, id, { cwd: to }, owner);
    // No process started for the edit.
    expect(srv.fakeBackend.sessions.length).toBe(sessions);
    await turn(srv, id, "after-dormant");

    expect(noticeSentWith(srv, id, "after-dormant")).toBe(
      [
        header("Morgan"),
        line(t("common.field.workingDirectory"), from, to),
      ].join("\n"),
    );
  });

  it("a Codex working folder edit starts a fresh conversation, with no notice", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const to = join(srv.workDir, "codex-b");
    mkdirSync(to, { recursive: true });
    const id = await liveCodex(srv);
    const before = session(srv, id);

    await patch(srv, id, { cwd: to }, owner);
    await turn(srv, id, "after-codex-cwd");

    const after = session(srv, id);
    expect(after.isResume).toBe(false);
    expect(after.sessionId).not.toBe(before.sessionId);
    expect(noticeSentWith(srv, id, "after-codex-cwd")).toBeNull();
  });

  it("an edit whose restart cannot resume the conversation arms no notice", async () => {
    const srv = await startTestServer({
      fakeBackend: holdingBackend("empty"),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveCodex(srv);
    const before = session(srv, id);

    await patch(srv, id, { codexSandbox: "read-only" }, owner);
    await turn(srv, id, "after-fresh");

    // The restart started a fresh conversation.
    const after = session(srv, id);
    expect(after.isResume).toBe(false);
    expect(after.sessionId).not.toBe(before.sessionId);
    expect(noticeSentWith(srv, id, "after-fresh")).toBeNull();
  });

  it("an edit that does not restart the process arms no notice", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const before = session(srv, id);

    await patch(srv, id, { name: "Renamed" }, owner);
    expect(session(srv, id)).toBe(before);
    await turn(srv, id, "after-rename");

    expect(noticeSentWith(srv, id, "after-rename")).toBeNull();
  });

  it("an edit with no named caller arms no notice", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const before = session(srv, id);

    await srv.agentManager.editAgent(id, { modelFamily: "sonnet" });
    expect(session(srv, id)).not.toBe(before);
    await turn(srv, id, "after-quiet");

    expect(noticeSentWith(srv, id, "after-quiet")).toBeNull();
    expect(
      systemEntries(srv, id).some((e) =>
        String(e.content).includes(t("common.field.model")),
      ),
    ).toBe(false);
  });

  it("a /model pick tells the agent who picked it", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    const models = agentOf(srv, id).claudeFamilyModels;

    await srv.agentManager.sendMessage(id, "/model", "tester");
    const interaction = srv.agentManager
      .getPendingInteractions()
      .find((i) => i.agentId === id)!;
    const index = interaction.choices.findIndex((c) => c.value === "sonnet");
    await srv.agentManager.sendMessage(id, String(index + 1), "tester");
    await waitUntil(
      () => agentOf(srv, id).modelFamily === "sonnet",
      "model picked",
    );
    await turn(srv, id, "after-pick");

    expect(noticeSentWith(srv, id, "after-pick")).toBe(
      [
        header("tester"),
        line(
          t("common.field.model"),
          familyDisplayLabel("opus", models),
          familyDisplayLabel("sonnet", models),
        ),
      ].join("\n"),
    );
  });
});

// A restart that cuts one of the agent's own open tool calls: on Claude the
// close writes a "user rejected" result for it, and the notice says the
// shutdown wrote it, not a human (task ebc57f36). The proof is the office's
// own record of the open call at the close, not the transcript.
describe("settings notice: a cut tool call", () => {
  const stopped = () =>
    `${t("systemEntries.settingsNotice.interrupted")} ${t("systemEntries.wake.inFlightWarning")}`;
  const stoppedAndRejected = () =>
    `${stopped()} ${t("systemEntries.wake.shutdownRejection")}`;
  // The notice's last line: the interruption, when there is one.
  const lastLine = (notice: string | null) =>
    notice?.split("\n").at(-1) ?? null;

  const call = (
    toolUseId: string,
    extra: Record<string, unknown> = {},
  ): NormalizedEvent =>
    ({
      kind: "tool_call",
      toolUseId,
      name: "Bash",
      input: { command: "sleep 600" },
      ...extra,
    }) as NormalizedEvent;
  const result = (toolUseId: string): NormalizedEvent => ({
    kind: "tool_result",
    toolUseId,
    content: "done",
  });

  // The agent's events, processed: the chat holds the marker pushed after them.
  let markers = 0;
  async function events(srv: TestServer, id: string, evs: NormalizedEvent[]) {
    const marker = `cut-marker-${++markers}`;
    session(srv, id).pushAll([...evs, { kind: "system_text", text: marker }]);
    await waitUntil(
      () =>
        srv.agentManager
          .getAgentLogs(id)
          .some((e) => String(e.content ?? "").includes(marker)),
      "events processed",
    );
  }

  // An owned turn that keeps running.
  async function holdTurn(srv: TestServer, id: string) {
    void srv.agentManager.sendMessage(id, "hold", "tester");
    await waitUntil(
      () => agentOf(srv, id).state === "thinking",
      "turn running",
    );
  }

  // Claude with engine turns, as the real backend declares them.
  function engineTurnBackend(): FakeBackend {
    return new FakeBackend({
      engineTurns: true,
      session: {
        onSend: (text, _a, s) => {
          if (!text.includes("hold")) s.completeTurn({ text: "ok" });
        },
      },
    });
  }

  it("an edit that cuts an own open call says the rejection is the shutdown's, to the agent and the chat", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await holdTurn(srv, id);
    await events(srv, id, [call("own-1")]);

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    const logsBefore = srv.agentManager.getAgentLogs(id).length;
    await turn(srv, id, "after-cut");

    const notice = noticeSentWith(srv, id, "after-cut");
    expect(lastLine(notice)).toBe(stoppedAndRejected());
    // The member reads the same notice.
    const shown = srv.agentManager
      .getAgentLogs(id)
      .slice(logsBefore)
      .filter((e) => e.kind === "system" && e.content === notice);
    expect(shown).toHaveLength(1);
  });

  it("a call whose result came before the edit is not cut", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await holdTurn(srv, id);
    await events(srv, id, [call("own-1"), result("own-1")]);

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await turn(srv, id, "after-result");

    expect(lastLine(noticeSentWith(srv, id, "after-result"))).toBe(stopped());
  });

  it("only a background subagent's call open: the turn was stopped, but no call of the agent was cut", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await holdTurn(srv, id);
    // The Agent call returned at once (a background subagent); the
    // subagent's own call still runs.
    await events(srv, id, [
      { ...call("agent-1"), name: "Agent" } as NormalizedEvent,
      result("agent-1"),
      call("sub-1", { subagent: { parentToolUseId: "agent-1" } }),
    ]);

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await turn(srv, id, "after-subagent");

    expect(lastLine(noticeSentWith(srv, id, "after-subagent"))).toBe(stopped());
  });

  it("a turn the engine runs on its own, cut with an open call, says it was stopped and the rejection is the shutdown's", async () => {
    const srv = await startTestServer({ fakeBackend: engineTurnBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await events(srv, id, [
      { kind: "assistant_text", text: "Checking the render." },
      call("eng-1"),
    ]);
    // The precondition: busy with no owned turn.
    expect(agentOf(srv, id).state).not.toBe("waiting_for_response");
    expect(srv.agentManager.getAgent(id)!.queue.length).toBe(0);

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await turn(srv, id, "after-engine-cut");

    expect(lastLine(noticeSentWith(srv, id, "after-engine-cut"))).toBe(
      stoppedAndRejected(),
    );
  });

  it("a turn the engine runs on its own, cut with no call open, says it was stopped", async () => {
    const srv = await startTestServer({ fakeBackend: engineTurnBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await events(srv, id, [
      { kind: "assistant_text", text: "Checking the render." },
    ]);
    expect(agentOf(srv, id).state).not.toBe("waiting_for_response");

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    await turn(srv, id, "after-engine-stop");

    expect(lastLine(noticeSentWith(srv, id, "after-engine-stop"))).toBe(
      stopped(),
    );
  });

  it("a Codex edit that cuts an open call says it was stopped, with no rejection sentence", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveCodex(srv);
    await holdTurn(srv, id);
    await events(srv, id, [call("cx-1")]);

    await patch(srv, id, { codexSandbox: "read-only" }, owner);
    await turn(srv, id, "after-codex-cut");

    const notice = noticeSentWith(srv, id, "after-codex-cut");
    expect(notice).not.toBeNull();
    expect(lastLine(notice)).toBe(stopped());
  });

  it("a second edit before the next turn keeps the first one's cut", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await holdTurn(srv, id);
    await events(srv, id, [call("own-1")]);

    await patch(srv, id, { modelFamily: "sonnet" }, owner);
    // The second restart finds the agent quiet: it cuts nothing.
    expect(agentOf(srv, id).state).toBe("waiting_for_response");
    await patch(srv, id, { effort: "low" }, owner);
    await turn(srv, id, "after-two");

    const notice = noticeSentWith(srv, id, "after-two");
    expect(notice).toContain(t("common.field.effort"));
    expect(lastLine(notice)).toBe(stoppedAndRejected());
  });

  it("a /model pick that cuts an own open call says the rejection is the shutdown's", async () => {
    const srv = await startTestServer({ fakeBackend: holdingBackend() });
    server = srv;
    await srv.seedOwner("Morgan");
    const id = await liveAgent(srv);
    await holdTurn(srv, id);
    await events(srv, id, [call("own-1")]);

    await srv.agentManager.sendMessage(id, "/model", "tester");
    const interaction = srv.agentManager
      .getPendingInteractions()
      .find((i) => i.agentId === id)!;
    const index = interaction.choices.findIndex((c) => c.value === "sonnet");
    await srv.agentManager.sendMessage(id, String(index + 1), "tester");
    await waitUntil(
      () => agentOf(srv, id).modelFamily === "sonnet",
      "model picked",
    );
    await turn(srv, id, "after-pick-cut");

    expect(lastLine(noticeSentWith(srv, id, "after-pick-cut"))).toBe(
      stoppedAndRejected(),
    );
  });

  // A restart with no settings change (an access change, the queue
  // watchdog's recovery) that stops a turn arms the same notice, with a line
  // that names the cause (task ebc57f36, which took in e63be643).
  describe("access and stalled restarts", () => {
    const accessLine = () => t("systemEntries.settingsNotice.accessRestart");
    const stalledLine = () => t("systemEntries.settingsNotice.stalledRestart");

    async function put(
      srv: TestServer,
      path: string,
      body: Record<string, unknown>,
      auth: { rawSessionId?: string },
    ) {
      const res = await srv.http(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        rawSessionId: auth.rawSessionId,
      });
      if (res.status !== 200)
        throw new Error(`PUT ${path} ${res.status}: ${await res.text()}`);
    }
    const setAccess = (
      srv: TestServer,
      id: string,
      access: string,
      auth: { rawSessionId?: string },
    ) => put(srv, `/api/agents/${id}/access`, { access }, auth);
    const setPrivilegedRoute = (
      srv: TestServer,
      id: string,
      privileged: boolean,
      auth: { rawSessionId?: string },
    ) => put(srv, `/api/agents/${id}/privileged`, { privileged }, auth);

    // The chat entry the delivery wrote, with the same text as the block.
    function chatShows(srv: TestServer, id: string, notice: string | null) {
      return srv.agentManager
        .getAgentLogs(id)
        .filter((e) => e.kind === "system" && e.content === notice).length;
    }

    it("a move down that cuts an own open call names the access change and the shutdown's rejection, to the agent and the chat", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      await srv.agentManager.setPrivileged(id, true);
      await holdTurn(srv, id);
      await events(srv, id, [call("own-1")]);

      await setAccess(srv, id, "standard", owner);
      expect(agentOf(srv, id).access).toBe("standard");
      await turn(srv, id, "after-access");

      const notice = noticeSentWith(srv, id, "after-access");
      expect(notice).toBe([accessLine(), stoppedAndRejected()].join("\n"));
      expect(chatShows(srv, id, notice)).toBe(1);
    });

    it("a privileged toggle that stops a turn with no call open says it was stopped, with no rejection sentence", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      await holdTurn(srv, id);

      await setPrivilegedRoute(srv, id, true, owner);
      expect(agentOf(srv, id).privileged).toBe(true);
      await turn(srv, id, "after-toggle");

      expect(noticeSentWith(srv, id, "after-toggle")).toBe(
        [accessLine(), stopped()].join("\n"),
      );
    });

    it("an access change with no turn running arms no notice", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      const before = session(srv, id);

      await setPrivilegedRoute(srv, id, true, owner);
      // The restart happened.
      expect(session(srv, id)).not.toBe(before);
      await turn(srv, id, "after-quiet-access");

      expect(noticeSentWith(srv, id, "after-quiet-access")).toBeNull();
    });

    it("an access change with no turn running adds nothing to a pending settings notice", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      const models = agentOf(srv, id).claudeFamilyModels;

      await patch(srv, id, { modelFamily: "sonnet" }, owner);
      const before = session(srv, id);
      await setPrivilegedRoute(srv, id, true, owner);
      expect(session(srv, id)).not.toBe(before);
      await turn(srv, id, "after-quiet-pair");

      expect(noticeSentWith(srv, id, "after-quiet-pair")).toBe(
        [
          header("Morgan"),
          line(
            t("common.field.model"),
            familyDisplayLabel("opus", models),
            familyDisplayLabel("sonnet", models),
          ),
        ].join("\n"),
      );
    });

    it("a Codex move down that stops the turn in place still says the turn was stopped, with no rejection sentence", async () => {
      const srv = await startTestServer({
        fakeBackend: new FakeBackend({
          session: {
            abortInPlace: true,
            onSend: (text, _a, s) => {
              if (!text.includes("hold")) s.completeTurn({ text: "ok" });
            },
          },
        }),
      });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveCodex(srv);
      await srv.agentManager.setPrivileged(id, true);
      await holdTurn(srv, id);
      await events(srv, id, [call("cx-1")]);
      // As the engine does: the abort ends the turn, and the office reads
      // that end before the abort resolves.
      const s = session(srv, id);
      let turnEnded = false;
      s.abort = async () => {
        s.abortCount++;
        await events(srv, id, [
          { kind: "turn_completed", status: "interrupted" },
        ]);
        turnEnded = true;
      };

      await setAccess(srv, id, "standard", owner);
      expect(s.abortCount).toBe(1);
      // The office swallows a rejected abort, so a wait that expired shows
      // only here.
      expect(turnEnded, "the abort ended the turn").toBe(true);
      // A stop the office asked for is no error.
      expect(agentOf(srv, id).state).toBe("waiting_for_response");
      expect(
        srv.agentManager.getAgentLogs(id).filter((e) => e.kind === "error"),
      ).toEqual([]);
      await turn(srv, id, "after-codex-access");

      expect(noticeSentWith(srv, id, "after-codex-access")).toBe(
        [accessLine(), stopped()].join("\n"),
      );
    });

    it("a turn the engine runs on its own, cut with an open call by an access change, gets the rejection sentence", async () => {
      const srv = await startTestServer({ fakeBackend: engineTurnBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      await events(srv, id, [
        { kind: "assistant_text", text: "Checking the render." },
        call("eng-1"),
      ]);
      expect(agentOf(srv, id).state).not.toBe("waiting_for_response");

      await setPrivilegedRoute(srv, id, true, owner);
      await turn(srv, id, "after-engine-access");

      expect(noticeSentWith(srv, id, "after-engine-access")).toBe(
        [accessLine(), stoppedAndRejected()].join("\n"),
      );
    });

    it("the watchdog's recovery of a stalled turn tells the first queued message it delivers", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      await holdTurn(srv, id);
      // The stuck shape the watchdog acts on: busy in a tool step, with the
      // call's result in and nothing more.
      await events(srv, id, [call("done-1"), result("done-1")]);
      await waitUntil(
        () => agentOf(srv, id).state === "tool_executing",
        "tool step",
      );
      void srv.agentManager.sendMessage(id, "queued-stall", "tester");
      await waitUntil(() => queued(srv, id) === 1, "message queued");
      stubClaudeSession(
        srv,
        srv.workDir,
        srv.agentManager.getCurrentSessionId(id)!,
      );

      setSystemTime(new Date(Date.now() + 24 * 60 * 60_000));
      let acted: number;
      try {
        acted = await srv.agentManager.sweepStuckFlushes();
      } finally {
        setSystemTime();
      }
      expect(acted).toBe(1);
      await waitUntil(
        () =>
          session(srv, id).sent.some((m) => m.text.includes("queued-stall")),
        "queued message delivered",
      );

      // The first send after the recovery carries the notice.
      expect(session(srv, id).sent[0].text).toContain("queued-stall");
      expect(noticeSentWith(srv, id, "queued-stall")).toBe(
        [stalledLine(), stopped()].join("\n"),
      );
    });

    it("the notice survives an idle release and the wake before the next turn", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      await holdTurn(srv, id);
      await events(srv, id, [call("own-1")]);
      await setPrivilegedRoute(srv, id, true, owner);
      stubClaudeSession(
        srv,
        srv.workDir,
        srv.agentManager.getCurrentSessionId(id)!,
      );

      setSystemTime(new Date(Date.now() + 2 * 60 * 60_000));
      let released: number;
      try {
        released = await srv.agentManager.sweepIdleAgents();
      } finally {
        setSystemTime();
      }
      expect(released).toBe(1);
      expect(agentOf(srv, id).dormant).toBe(true);
      await turn(srv, id, "after-wake");

      expect(noticeSentWith(srv, id, "after-wake")).toBe(
        [accessLine(), stoppedAndRejected()].join("\n"),
      );
    });

    it("an access change that cuts a call, then a settings edit: one notice, one stop line", async () => {
      const srv = await startTestServer({ fakeBackend: holdingBackend() });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const id = await liveAgent(srv);
      const models = agentOf(srv, id).claudeFamilyModels;
      await holdTurn(srv, id);
      await events(srv, id, [call("own-1")]);

      await setPrivilegedRoute(srv, id, true, owner);
      await patch(srv, id, { modelFamily: "sonnet" }, owner);
      await turn(srv, id, "after-both");

      expect(noticeSentWith(srv, id, "after-both")).toBe(
        [
          header("Morgan"),
          line(
            t("common.field.model"),
            familyDisplayLabel("opus", models),
            familyDisplayLabel("sonnet", models),
          ),
          accessLine(),
          stoppedAndRejected(),
        ].join("\n"),
      );
    });
  });
});
