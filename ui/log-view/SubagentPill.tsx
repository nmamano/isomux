// The mark on a card that a subagent made.
import { useContext } from "react";
import type { LogEntry, SubagentOrigin } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { ChatJump } from "./load-rest.ts";
import { jumpToLogEntry } from "./jump-to-entry.ts";
import type { DetachedSubagentStep } from "./tool-call-groups.ts";

/**
 * Subagent origin of a tool_call / tool_result row, when the agent's SUBAGENT
 * made the call rather than the agent itself. Written by backends that expose
 * subagents (see SubagentOrigin); absent on the agent's own calls and on older
 * entries.
 */
export function subagentOf(entry: LogEntry): SubagentOrigin | undefined {
  const origin = entry.metadata?.subagent as SubagentOrigin | undefined;
  return origin?.parentToolUseId ? origin : undefined;
}

/**
 * Marks a card as a subagent's work. A subagent (Claude's Agent/Task tool, or
 * a Codex collab child thread) runs its own tool calls surfaced on the
 * parent's stream, so without this the subagent's Bash/Read run reads as the
 * agent's own.
 */
export function SubagentPill({
  origin,
  isMobile,
  detached,
  ownLine,
}: {
  origin: SubagentOrigin;
  isMobile?: boolean;
  // Set for a step that sits after a later member message
  // (detachedSubagentSteps): the pill names the job, says when it runs in
  // the background, and is a button that jumps to the card that started it.
  // Never pass it to a pill inside another button.
  detached?: DetachedSubagentStep;
  // The detached pill has a line of its own, so it may take the full width.
  ownLine?: boolean;
}) {
  const { t } = useI18n();
  const chatJump = useContext(ChatJump);
  const { type, description } = origin;
  const background = detached?.background === true;
  // Both fields are model-authored, so the pill is bounded and ellipsized
  // rather than trusted to be short - the backend's 200-char cap still leaves
  // room for a label that would squeeze a mobile tool row. The full text lives
  // in the hover title, one whole key per combination (ruling 16) with the
  // model's own words as data.
  const title = background
    ? type
      ? description
        ? t("cards.subagent.titleBackgroundTypedDescribed", {
            type,
            description,
          })
        : t("cards.subagent.titleBackgroundTyped", { type })
      : description
        ? t("cards.subagent.titleBackgroundDescribed", { description })
        : t("cards.subagent.titleBackground")
    : type
      ? description
        ? t("cards.subagent.titleTypedDescribed", { type, description })
        : t("cards.subagent.titleTyped", { type })
      : description
        ? t("cards.subagent.titleDescribed", { description })
        : t("cards.subagent.title");
  // A detached step names its job (the description) rather than the
  // subagent's type, so it reads as part of that job.
  const label = background
    ? description
      ? t("cards.subagent.pillBackground", { description })
      : type
        ? t("cards.subagent.pillBackgroundTyped", { type })
        : t("cards.subagent.pillBackgroundPlain")
    : detached && description
      ? t("cards.subagent.pillDescribed", { description })
      : type
        ? t("cards.subagent.pillTyped", { type })
        : t("cards.subagent.pill");
  const style = {
    flexShrink: 0,
    maxWidth: isMobile ? 120 : 160,
    overflow: "hidden",
    textOverflow: "ellipsis",
    padding: "0 5px",
    borderRadius: 4,
    border: "1px solid var(--border-light)",
    background: "var(--bg-subtle)",
    color: "var(--text-dim)",
    fontSize: isMobile ? 11 : 10,
    fontWeight: 500,
    whiteSpace: "nowrap",
  } as const;
  if (!detached)
    return (
      <span title={title} data-subagent-pill="plain" style={style}>
        {label}
      </span>
    );
  return (
    <button
      type="button"
      title={`${title}\n${t("cards.subagent.jumpHint")}`}
      data-subagent-pill={background ? "background" : "detached"}
      data-jump-target={detached.target}
      onClick={(event) => {
        if (chatJump)
          chatJump({ entryId: detached.target }, event.currentTarget);
        else jumpToLogEntry(detached.target);
      }}
      style={{
        ...style,
        // Its text is the job's name, so it gets more room than the plain
        // pill: a line of its own where it has one, else room beside the card.
        maxWidth: ownLine ? "100%" : 280,
        fontFamily: "'JetBrains Mono',monospace",
        lineHeight: "inherit",
        cursor: "pointer",
      }}
    >
      {label}
    </button>
  );
}
