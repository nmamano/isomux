// The ask pinned above the Asks list (task 84aadfab): the one an ask chip or
// the /inbox/asks/<askId> address names. An open ask the member answers is its
// AskCard; any other ask (closed, or open for another member) is read from
// GET /api/asks/:askId and drawn read-only, a closed one with how it closed.
// A secret request never shows an answer, whatever the record holds.
// While the card's answer waits in its Undo time, the frame's close is hidden
// and keeps its place: the Undo line's × is the one ×.

import { useContext, useEffect, useState, type ReactNode } from "react";
import { apiFetch } from "../api.ts";
import { useI18n, type UiTranslator } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { Data } from "./Data.tsx";
import { useAppState } from "../store.tsx";
import { AskCard } from "../log-view/AskCard.tsx";
import { AskPrompt } from "../log-view/AskPrompt.tsx";
import { AskQuestion, promptBesideQuestion } from "../log-view/AskQuestion.tsx";
import { RecommendedStar } from "../log-view/recommended-star.tsx";
import { TaskChip, TaskOpener } from "../log-view/task-links.tsx";
import { lookUpTaskIds } from "../task-lookup.ts";
import type {
  AskAgentWire,
  AskClosedWire,
} from "../../shared/contract-shapes.ts";
import type { AskMemberWire } from "../../shared/types.ts";

type ReadAsk = AskAgentWire | AskClosedWire;

// The read: null while it runs, "missing" for a 404, a 403 or an error.
type ReadState = { id: string; ask: ReadAsk | "missing" } | null;

function outcomeText(
  { t, rich }: Pick<UiTranslator, "t" | "rich">,
  ask: AskClosedWire,
  taskChip: (id: string) => ReactNode,
): ReactNode {
  const { outcome, taskId } = ask.closed;
  // A secret request's record has no value, and the card shows none anyway.
  const answer = ask.secret ? undefined : ask.closed.answer;
  const words = (text: string) => <span {...noTranslate()}>{text}</span>;
  switch (outcome) {
    case "replied":
      return rich("asks.replied", { reply: words(answer ?? "") });
    case "dismissed":
      return answer
        ? rich("asks.dismissedReason", { reason: words(answer) })
        : t("asks.dismissed");
    case "postponed":
      return answer
        ? rich("asks.postponedNote", { note: words(answer) })
        : t("asks.postponed");
    case "filed":
      return answer
        ? rich("asks.filedAsTaskNote", {
            task: taskChip(taskId ?? ""),
            note: words(answer),
          })
        : rich("asks.filedAsTask", { task: taskChip(taskId ?? "") });
    case "withdrawn":
      return ask.closed.app
        ? rich("asks.closedWithdrawnApp", {
            app: <Data>{ask.closed.app}</Data>,
          })
        : t("asks.closedWithdrawn");
    case "done":
      return t("asks.closedDone");
    case "saved":
      return t("asks.closedSaved");
    case "declined":
      return ask.sudo ? t("asks.closedSudoDeclined") : t("asks.closedDeclined");
    case "ran":
      return t("asks.closedSudoRan");
    case "refused":
      return t("asks.closedSudoRefused");
    case "agent_removed":
      return t("asks.closedAgentRemoved");
    // A computer prompt card (task 1557fc23): a member on the card, or
    // nobody (the answer at the computer).
    case "computer_answered": {
      const here = ask.closed.by === null;
      if (answer === "always")
        return t(
          here
            ? "asks.closedComputerAtComputerAlways"
            : "asks.closedComputerAlways",
        );
      if (answer === "session")
        return t(
          here
            ? "asks.closedComputerAtComputerSession"
            : "asks.closedComputerSession",
        );
      return t(
        here ? "asks.closedComputerAtComputerDeny" : "asks.closedComputerDeny",
      );
    }
    case "computer_expired":
      return t("asks.closedComputerExpired");
    case "computer_offline":
      return t("asks.closedComputerOffline");
  }
}

function ReadOnlyAsk({ ask, isMobile }: { ask: ReadAsk; isMobile: boolean }) {
  const i18n = useI18n();
  const { t, rich } = i18n;
  const { agents, tasks } = useAppState();
  const openTask = useContext(TaskOpener);
  // A filed ask's task can be closed, so not on the summary board (task
  // 9ebe887d): read it.
  const filedTaskId =
    "closed" in ask && ask.closed.outcome === "filed" ? ask.closed.taskId : "";
  const filedTaskHeld = tasks.some((x) => x.id === filedTaskId);
  useEffect(() => {
    if (filedTaskId && !filedTaskHeld) lookUpTaskIds([filedTaskId]);
  }, [filedTaskId, filedTaskHeld]);
  // The task a filed ask became: its chip when the member sees the task.
  const taskChip = (id: string): ReactNode => {
    const task = tasks.find((x) => x.id === id);
    return task && openTask ? (
      <TaskChip task={task} onOpen={openTask} />
    ) : (
      <span {...noTranslate()}>{id}</span>
    );
  };
  // An ask with no agent is named for its office feature or app.
  const agentName =
    agents.find((a) => a.id === ask.agentId)?.name ??
    ask.office?.name ??
    (ask.agentId === "" ? ask.app?.name : undefined);
  const closed = "closed" in ask ? ask : null;
  const small = { color: "var(--text-ghost)", fontSize: isMobile ? 12 : 11 };
  return (
    <div
      data-ask-readonly={ask.id}
      style={{
        padding: isMobile ? "9px 10px 10px 11px" : "8px 10px 9px 11px",
        borderRadius: 8,
        background: "var(--bg-subtle)",
        border: "1px solid var(--border-light)",
        borderLeft: "3px solid var(--border-medium)",
        fontFamily: "var(--font-ui)",
      }}
    >
      {agentName && (
        <div
          {...noTranslate()}
          style={{
            color: "var(--accent-text)",
            fontSize: isMobile ? 14 : 13,
            fontWeight: 600,
          }}
        >
          {agentName}
        </div>
      )}
      {ask.member && (
        <div style={small}>
          {rich("asks.forMember", {
            member: <Data>{ask.member}</Data>,
          })}
        </div>
      )}
      <div
        {...noTranslate()}
        style={{
          color: "var(--text-primary)",
          fontSize: isMobile ? 14 : 13,
          lineHeight: 1.5,
          overflowWrap: "break-word",
        }}
      >
        <AskPrompt
          content={promptBesideQuestion(ask)}
          draftApp={ask.messaging?.app}
        />
      </div>
      <AskQuestion messaging={ask.messaging} isMobile={isMobile} />
      {ask.options && ask.options.length > 0 && (
        <div
          style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 7 }}
        >
          {ask.options.map((option, i) => (
            <span
              key={i}
              style={{
                padding: "3px 9px",
                borderRadius: 8,
                border: "1px solid var(--border-medium)",
                color: "var(--text-dim)",
                fontSize: isMobile ? 13 : 12,
                overflowWrap: "anywhere",
              }}
            >
              {option === ask.recommended && (
                <RecommendedStar size={isMobile ? 13 : 11} />
              )}
              <span {...noTranslate()}>{option}</span>
            </span>
          ))}
        </div>
      )}
      <div
        data-ask-outcome={closed ? closed.closed.outcome : "open"}
        style={{
          marginTop: 8,
          color: "var(--text-primary)",
          fontSize: isMobile ? 14 : 13,
          fontWeight: 600,
          overflowWrap: "break-word",
          whiteSpace: "pre-wrap",
        }}
      >
        {closed ? outcomeText(i18n, closed, taskChip) : t("asks.stillOpen")}
      </div>
      {/* "... and automate" (task 33891b5b): the member's words for the
          rule, or none when the agent proposes it. */}
      {closed?.closed.automate !== undefined && (
        <div
          data-ask-closed-automate=""
          style={{ ...small, whiteSpace: "pre-wrap" }}
        >
          {closed.closed.automate.trim() === ""
            ? t("asks.automateLineBare")
            : rich("asks.automateLine", {
                rule: (
                  <span {...noTranslate()}>
                    {closed.closed.automate.trim()}
                  </span>
                ),
              })}
        </div>
      )}
      {/* The instructions line the member saved for it (task 1b4dfa91). */}
      {closed?.closed.rule !== undefined && (
        <div
          data-ask-closed-rule=""
          style={{ ...small, whiteSpace: "pre-wrap" }}
        >
          {rich("asks.rule.saved", {
            rule: <span {...noTranslate()}>{closed.closed.rule}</span>,
          })}
        </div>
      )}
      {closed?.closed.by && (
        <div style={small}>
          {rich("asks.answeredBy", {
            member: <Data>{closed.closed.by}</Data>,
          })}
        </div>
      )}
    </div>
  );
}

export function PinnedAsk({
  id,
  entry,
  inStore,
  isMobile,
  undoMs,
  promptLines,
  onFocusAgent,
  onChatAgent,
  onClose,
}: {
  id: string;
  // The open ask as the member answers it, or undefined to read it.
  entry: AskMemberWire | undefined;
  // The id is in the store's open asks: a change re-reads it, so an ask
  // answered on another device shows closed.
  inStore: boolean;
  isMobile: boolean;
  undoMs: number;
  promptLines: number;
  onFocusAgent: (agentId: string) => void;
  onChatAgent?: (agentId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { answeredAsks } = useAppState();
  const held = entry !== undefined && answeredAsks.get(id) === "undo";
  const [read, setRead] = useState<ReadState>(null);
  const needsRead = entry === undefined && !inStore;
  useEffect(() => {
    if (!needsRead) return;
    let live = true;
    apiFetch<ReadAsk>("GET", `/api/asks/${id}`).then(
      (ask) => live && setRead({ id, ask }),
      () => live && setRead({ id, ask: "missing" }),
    );
    return () => {
      live = false;
    };
  }, [id, needsRead]);
  const shown = read && read.id === id && needsRead ? read.ask : null;
  return (
    <div
      data-asks-pinned={id}
      style={{
        marginBottom: isMobile ? 16 : 20,
        padding: 8,
        borderRadius: 10,
        outline: "2px solid var(--accent)",
      }}
    >
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          data-asks-pinned-close=""
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
          style={{
            background: "none",
            border: "none",
            padding: "0 4px",
            color: "var(--text-dim)",
            fontSize: isMobile ? 18 : 16,
            lineHeight: 1,
            cursor: "pointer",
            visibility: held ? "hidden" : undefined,
          }}
        >
          ×
        </button>
      </div>
      {entry ? (
        <AskCard
          entry={entry}
          isMobile={isMobile}
          onFocusAgent={onFocusAgent}
          onChatAgent={onChatAgent}
          undoMs={undoMs}
          promptLines={promptLines}
        />
      ) : shown === "missing" ? (
        <div
          data-asks-pinned-missing=""
          style={{
            padding: "8px 4px",
            color: "var(--text-muted)",
            fontSize: 13,
            fontFamily: "var(--font-ui)",
          }}
        >
          {t("asks.pinnedMissing")}
        </div>
      ) : shown ? (
        <ReadOnlyAsk ask={shown} isMobile={isMobile} />
      ) : null}
    </div>
  );
}
