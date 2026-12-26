// A tool call and its result in a chat.
import { StatusShape } from "../components/StatusShape.tsx";
import { useState, useMemo } from "react";
import type {
  LogEntry,
  Attachment,
  SubagentOrigin,
} from "../../shared/types.ts";
import { useI18n, type UiTranslator } from "../i18n.tsx";
import { BASH_RAW_SUMMARY_CHARS } from "./isomux-curl-shell.ts";
import { IsomuxCurlHeader, IsomuxCurlFields } from "./IsomuxCurlSummary.tsx";
import {
  isomuxRequestForToolCall,
  type DetachedSubagentStep,
} from "./tool-call-groups.ts";
import { noTranslate } from "../no-translate.ts";
import { useRecordingRedactor } from "../recording-mode.ts";
import { shorten } from "../shorten.ts";
import { AttachmentDisplay } from "./AttachmentDisplay.tsx";
import { DetachedPillRow, TurnCopyButton } from "./bubble-corner.tsx";
import { subagentOf, SubagentPill } from "./SubagentPill.tsx";

function formatDuration(ms: number): string {
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const min = Math.floor(totalSec / 60);
  const sec = Math.floor(totalSec % 60);
  return `${min}:${sec.toString().padStart(2, "0")}`;
}

export function DurationLabel({
  ms,
  isMobile,
}: {
  ms: number;
  isMobile?: boolean;
}) {
  return (
    <span
      {...noTranslate()}
      style={{
        marginLeft: "auto",
        fontSize: isMobile ? 12 : 10,
        fontFamily: "var(--font-ui)",
        color: "var(--text-ghost)",
        flexShrink: 0,
      }}
    >
      {formatDuration(ms)}
    </span>
  );
}

export function ToolCall({
  name,
  input,
  hasResult,
  resultContent,
  resultIsError,
  pictures,
  agentId,
  inOpenRun,
  durationMs,
  subagent,
  detached,
  isLastInTurn,
  turnEntries,
  isMobile,
}: {
  name: string;
  input: unknown;
  hasResult?: boolean;
  resultContent?: string;
  resultIsError?: boolean;
  // What the engine showed the agent, such as a picture it opened. It shows
  // while the card or the folded line that holds it is open.
  pictures?: Attachment[];
  agentId: string;
  inOpenRun?: boolean;
  durationMs?: number;
  subagent?: SubagentOrigin;
  detached?: DetachedSubagentStep;
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
}) {
  const { t } = useI18n();
  // Re-render on a recording switch: the label is cut on the shown text.
  useRecordingRedactor();
  const [open, setOpen] = useState(false);
  const inputStr =
    typeof input === "string" ? input : JSON.stringify(input, null, 2);
  const summary = extractToolSummary(t, name, input);
  // Bash commands that curl the isomux API render as a structured summary
  // (method badge, route, payload fields) instead of raw shell text. The
  // expanded view still shows the raw command and output unchanged.
  const curlReq = useMemo(
    () => isomuxRequestForToolCall(name, input),
    [name, input],
  );
  // Isomux API cards get an accent tint so they read differently from
  // ordinary (green) tool calls; errors stay red either way. The tint uses
  // dedicated --isomux-card-* vars (not raw --accent-bg / --border) so light
  // themes can strengthen it - on white the plain accent tint was too faint
  // to distinguish from the green tool-call background.
  const borderColor = resultIsError
    ? "var(--red)"
    : curlReq
      ? "var(--isomux-card-border)"
      : "var(--green-border)";
  const bgColor = resultIsError
    ? "var(--red-bg)"
    : curlReq
      ? "var(--isomux-card-bg)"
      : "var(--tool-call-bg)";
  const textColor = resultIsError
    ? "var(--red-text)"
    : curlReq
      ? "var(--text-secondary)"
      : "var(--green-text)";
  const hasPictures = !!pictures && pictures.length > 0;
  // Errored results are folded (see isFoldedToolResult), so surface the
  // failure inline: first line of the result, attached to the card it
  // belongs to rather than floating at its stream position.
  const errorPreview =
    resultIsError && resultContent
      ? resultContent.trim().split("\n").slice(0, 2).join(" · ")
      : null;

  return (
    <div
      style={{
        margin: "2px 0",
        // Subagent calls step in behind a rule, so a run of them reads as one
        // block instead of as the agent's own work interleaved at top level.
        ...(subagent && {
          marginLeft: 12,
          paddingLeft: 8,
          borderLeft: "2px solid var(--border-light)",
        }),
      }}
    >
      {/* The turn's copy button centers on this row, not on what opens. */}
      <div style={{ position: "relative" }}>
        <DetachedPillRow
          subagent={subagent}
          detached={detached}
          isMobile={isMobile}
        >
          <button
            onClick={() => setOpen(!open)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "3px 10px",
              paddingRight: isLastInTurn ? 40 : 10,
              border: `1px solid ${borderColor}`,
              borderRadius: 6,
              background: bgColor,
              color: textColor,
              fontSize: isMobile ? 14 : 12,
              cursor: "pointer",
              fontFamily: "'JetBrains Mono',monospace",
              width: "100%",
              minWidth: 0,
              textAlign: "left",
              ...((curlReq || errorPreview) && { flexWrap: "wrap" as const }),
            }}
          >
            <span
              style={{
                transform: open ? "rotate(90deg)" : "rotate(0deg)",
                transition: "transform 0.15s",
                display: "inline-block",
                fontSize: 8,
              }}
            >
              <StatusShape kind="triangle" />
            </span>
            {subagent && !detached && (
              <SubagentPill origin={subagent} isMobile={isMobile} />
            )}
            {curlReq ? (
              <IsomuxCurlHeader req={curlReq} isMobile={isMobile} />
            ) : (
              <>
                <span style={{ fontWeight: 600 }}>{name}</span>
                {summary && (
                  <span
                    style={{
                      color: "var(--text-faint)",
                      marginLeft: 4,
                      fontSize: isMobile ? 13 : 11,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flex: 1,
                    }}
                  >
                    {summary}
                  </span>
                )}
              </>
            )}
            {durationMs != null && (
              <DurationLabel ms={durationMs} isMobile={isMobile} />
            )}
            {curlReq && <IsomuxCurlFields req={curlReq} isMobile={isMobile} />}
            {errorPreview && (
              <span
                style={{
                  flexBasis: "100%",
                  paddingLeft: 20,
                  marginTop: 2,
                  color: "var(--red-text)",
                  fontSize: isMobile ? 12 : 10,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {errorPreview}
              </span>
            )}
          </button>
        </DetachedPillRow>
        {isLastInTurn && <TurnCopyButton turnEntries={turnEntries} />}
      </div>
      {open && (
        <div
          style={{
            margin: "2px 0 2px 20px",
            padding: "8px 10px",
            borderRadius: 6,
            background: "var(--tool-open-bg)",
            fontSize: isMobile ? 13 : 11,
            fontFamily: "'JetBrains Mono',monospace",
            color: "var(--text-dim)",
            lineHeight: 1.5,
            maxHeight: 300,
            overflowY: "auto",
            overflowX: "auto",
            maxWidth: "100%",
          }}
        >
          <SectionLabel text={t("cards.toolCall.input")} isMobile={isMobile} />
          <div style={{ whiteSpace: "pre-wrap" }}>{inputStr}</div>
          {hasResult && (resultContent || !hasPictures) && (
            <>
              <SectionLabel
                text={t("cards.toolCall.output")}
                isMobile={isMobile}
                isError={resultIsError}
                marginTop={10}
              />
              {resultContent && resultContent.length > 0 ? (
                <div style={{ whiteSpace: "pre-wrap" }}>{resultContent}</div>
              ) : (
                <div
                  style={{ color: "var(--text-ghost)", fontStyle: "italic" }}
                >
                  {t("cards.tool.noOutput")}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {hasPictures && (open || inOpenRun) && (
        <div style={{ margin: "4px 0 4px 20px" }}>
          <AttachmentDisplay
            attachments={pictures}
            agentId={agentId}
            isMobile={isMobile}
          />
        </div>
      )}
    </div>
  );
}

function SectionLabel({
  text,
  isMobile,
  isError,
  marginTop,
}: {
  text: string;
  isMobile?: boolean;
  isError?: boolean;
  marginTop?: number;
}) {
  return (
    <div
      style={{
        fontSize: isMobile ? 11 : 10,
        fontWeight: 600,
        textTransform: "uppercase",
        letterSpacing: "0.05em",
        color: isError ? "var(--red-text)" : "var(--text-faint)",
        marginBottom: 4,
        marginTop: marginTop ?? 0,
      }}
    >
      {text}
    </div>
  );
}

export function ToolResult({
  entry,
  detached,
  isLastInTurn,
  turnEntries,
  isMobile,
}: {
  entry: LogEntry;
  detached?: DetachedSubagentStep;
  isLastInTurn?: boolean;
  turnEntries?: LogEntry[];
  isMobile?: boolean;
}) {
  const { t } = useI18n();
  // Re-render on a recording switch: the preview is cut on the shown text.
  useRecordingRedactor();
  const [open, setOpen] = useState(false);
  const content = entry.content;
  const isLong = content.length > 200;
  const preview = isLong ? shorten(content, 151) : content;
  const isError = entry.metadata?.isError === true;
  const borderColor = isError ? "var(--red)" : "var(--green-border)";
  const textColor = isError ? "var(--red-text)" : "var(--text-dim)";
  // Only unpaired results reach this branch; the rest fold into their
  // tool_call card, which carries the pill itself.
  const subagent = subagentOf(entry);

  return (
    <div
      style={{
        margin: "2px 0 8px 20px",
        padding: "6px 10px",
        borderRadius: 6,
        background: "var(--tool-result-bg)",
        borderLeft: `2px solid ${borderColor}`,
        fontSize: isMobile ? 13 : 11,
        fontFamily: "'JetBrains Mono',monospace",
        color: textColor,
        lineHeight: 1.5,
        position: "relative",
        // Line up under the indented subagent tool_call card above it.
        ...(subagent && { marginLeft: 32 }),
      }}
    >
      {subagent && (
        <div style={{ marginBottom: 4 }}>
          <SubagentPill
            origin={subagent}
            isMobile={isMobile}
            detached={detached}
            ownLine
          />
        </div>
      )}
      {content && (
        <div
          style={{
            whiteSpace: "pre-wrap",
            overflowX: "auto",
            maxWidth: "100%",
          }}
        >
          {open ? content : preview}
        </div>
      )}
      {isLong && (
        <button
          onClick={() => setOpen(!open)}
          style={{
            marginTop: 4,
            padding: "2px 6px",
            border: "none",
            background: "var(--expand-btn)",
            borderRadius: 4,
            color: "var(--text-faint)",
            fontSize: isMobile ? 12 : 10,
            cursor: "pointer",
          }}
        >
          {open
            ? t("cards.toolResult.showLess")
            : t("cards.toolResult.showMore")}
        </button>
      )}
      {entry.attachments && entry.attachments.length > 0 && (
        <AttachmentDisplay
          attachments={entry.attachments}
          agentId={entry.agentId}
          isMobile={isMobile}
          hasContent={!!content}
        />
      )}
      {isLastInTurn && <TurnCopyButton turnEntries={turnEntries} />}
    </div>
  );
}

function extractToolSummary(
  t: UiTranslator["t"],
  toolName: string,
  input: unknown,
): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  switch (toolName) {
    case "Bash":
      // Isomux curl cards are bounded against this budget so a card never
      // conceals more of a command than this row would - see MAX_TAIL_DISPLAY
      // in isomux-curl-shell.ts before changing it.
      return typeof obj.command === "string"
        ? shorten(obj.command, BASH_RAW_SUMMARY_CHARS, { mark: "" })
        : "";
    case "Read":
      return typeof obj.file_path === "string" ? obj.file_path : "";
    case "Write":
    case "Edit":
      return typeof obj.file_path === "string"
        ? obj.file_path
        : extractChangePaths(t, obj.changes);
    case "Glob":
      return typeof obj.pattern === "string" ? obj.pattern : "";
    case "Grep":
      return typeof obj.pattern === "string" ? obj.pattern : "";
    case "WebSearch":
      return typeof obj.query === "string" ? obj.query : "";
    default:
      return typeof obj.description === "string"
        ? shorten(obj.description, 60, { mark: "" })
        : "";
  }
}

function extractChangePaths(t: UiTranslator["t"], changes: unknown): string {
  if (!Array.isArray(changes)) return "";
  const paths = changes
    .map((change) => {
      if (!change || typeof change !== "object") return "";
      const path = (change as { path?: unknown }).path;
      return typeof path === "string" ? path : "";
    })
    .filter(Boolean);
  if (paths.length === 0) return "";
  const first = paths[0];
  return paths.length === 1
    ? first
    : t("cards.tool.morePaths", { path: first, count: paths.length - 1 });
}
