// An ask's files, editor files and commands, drawn with the chat's own cards.

import { useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { sendFailureText } from "../send-failure.ts";
import { useAppState, useDispatch, useFeatures } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import type { AskMemberWire, AskReadFile } from "../../shared/types.ts";
import { unplacedAskFiles } from "./ask-prompt-diff.ts";
import { FileViewCard } from "./FileViewCard.tsx";
import { EditRequestCard } from "./EditRequestCard.tsx";
import { TerminalCommandCard } from "./TerminalCommandCard.tsx";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import { isRunnableCommand } from "../../shared/runnable-command.ts";

// Where an ask's read file is served from: a reference by the ask's own route,
// a copy from the agent's files dir.
export function askFileSrc(entry: AskMemberWire) {
  return (att: AskReadFile) =>
    att.path
      ? `/api/asks/${entry.id}/files/${att.filename}`
      : `/api/files/${entry.agentId}/${att.filename}`;
}

// A path or command with no panel to send it to: the text only.
function PlainAffordance({ text }: { text: string }) {
  return (
    <div
      style={{
        margin: "8px 0",
        fontFamily: "'JetBrains Mono',monospace",
        fontSize: 13,
        color: "var(--text-secondary)",
        wordBreak: "break-all",
      }}
    >
      {text}
    </div>
  );
}

// A refused Run, in the member's words.
function runErrorText(t: ReturnType<typeof useI18n>["t"], err: unknown) {
  const code = err instanceof ApiError ? err.code : null;
  switch (code) {
    case "command_changed":
      return t("cards.terminalCommand.runChanged");
    case "run_in_progress":
      return t("cards.terminalCommand.runInProgress");
    case "agent_limited":
      return t("cards.terminalCommand.runLimited");
    case "terminal_forbidden":
      return t("cards.terminalCommand.runForbidden");
    case "command_not_runnable":
      return t("cards.terminalCommand.runHidden");
    case "enterprise_secret_needed":
      return sendFailureText(t, err as ApiError);
    default:
      return t("cards.terminalCommand.runFailed");
  }
}

export function AskAffordances({
  entry,
  isMobile,
  onFocusAgent,
}: {
  entry: AskMemberWire;
  isMobile: boolean;
  onFocusAgent?: (agentId: string) => void;
}) {
  const dispatch = useDispatch();
  const features = useFeatures();
  const { t } = useI18n();
  const { agents } = useAppState();
  // The member's Run (task c3b91695): the taps whose answer is due, and the
  // refusal of the last tap, per command, with its code.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [runErrors, setRunErrors] = useState<
    ReadonlyMap<string, { code: string | null; text: string }>
  >(new Map());
  const { agentId, editFiles, commands } = entry;
  if (!entry.readFiles && !editFiles && !commands) return null;
  const agent = agents.find((a) => a.id === agentId);
  // As the server: terminal panels on, an agent at Standard or above (one
  // below reads text from strangers), a command that shows as it runs.
  const canRun = (command: string) =>
    features.terminal &&
    !!agent &&
    !belowStandard(agentAccessOf(agent)) &&
    isRunnableCommand(command);
  // The server runs one command of an ask at a time (task 3b648009): while
  // one runs, or a tap's answer is due, the others' Run waits, and a refusal
  // for that reason goes once nothing runs.
  const anyRunning =
    pending.size > 0 || !!entry.runs?.some((r) => r.state === "running");
  const runErrorOf = (command: string) => {
    const err = runErrors.get(command);
    return !err || (err.code === "run_in_progress" && !anyRunning)
      ? null
      : err.text;
  };
  const runCommand = async (command: string) => {
    setPending((prev) => new Set(prev).add(command));
    setRunErrors((prev) => {
      const next = new Map(prev);
      next.delete(command);
      return next;
    });
    try {
      await apiFetch("POST", `/api/asks/${entry.id}/run`, { command });
    } catch (err) {
      setRunErrors((prev) =>
        new Map(prev).set(command, {
          code: err instanceof ApiError ? err.code : null,
          text: runErrorText(t, err),
        }),
      );
    } finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(command);
        return next;
      });
    }
  };
  // The prompt shows the files it places.
  const readFiles = entry.readFiles
    ? unplacedAskFiles(entry.prompt, entry.readFiles)
    : [];
  const openInEditor = (path: string) => {
    dispatch({ type: "open_in_editor", agentId, path });
    onFocusAgent?.(agentId);
  };
  const copyToTerminal = (command: string) => {
    dispatch({ type: "copy_to_terminal", agentId, command });
    onFocusAgent?.(agentId);
  };
  return (
    <div style={{ marginTop: 4 }}>
      {readFiles.length > 0 && (
        <FileViewCard
          attachments={readFiles}
          agentId={agentId}
          isMobile={isMobile}
          srcFor={askFileSrc(entry)}
        />
      )}
      {editFiles?.map((file, i) => (
        <div key={i} data-ask-edit-file={file.path}>
          {features.editor ? (
            <EditRequestCard payload={file} onOpen={openInEditor} />
          ) : (
            <PlainAffordance text={file.path} />
          )}
        </div>
      ))}
      {commands?.map((command, i) => (
        <div key={i} data-ask-command={command}>
          {features.terminal ? (
            <TerminalCommandCard
              payload={{ command }}
              onCopy={copyToTerminal}
              isMobile={isMobile}
              {...(canRun(command)
                ? {
                    onRun: (c: string) => void runCommand(c),
                    run: entry.runs?.find((r) => r.command === command),
                    runError: runErrorOf(command),
                    pending: pending.has(command),
                    blocked: anyRunning,
                  }
                : {})}
            />
          ) : (
            <PlainAffordance text={command} />
          )}
        </div>
      ))}
    </div>
  );
}
