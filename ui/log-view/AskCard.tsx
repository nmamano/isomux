// One open ask: the agent's prompt, its age, a reply field with its send
// button, and the tags Dismiss, Postpone and Rewrite; a secret request has
// its masked form instead (SecretAskCard). The asks stack above
// the chat input and the Asks page both draw it, so a new kind of ask shows
// on both. The card goes when the server accepts the answer, without waiting
// for ask_removed. An ask with a link to an office page or an agent's chat has a
// button that opens it (ui/office-link.tsx); the ask stays open. An action ask
// shows its action with Apply instead (AskActionBlock). Every ask
// has a "Discuss in chat" button (AskAboutButton), last in the bottom row,
// that starts a chat message about it, and the ask stays open too.
//
// Tags (task 1466ea8b): a row under the options with Dismiss, Postpone and
// Rewrite, the answers every ask takes. A tap puts the tag on the reply
// field as a chip at its start (× or Backspace at the field's start takes
// it off); the send button takes its name and the tag's button sends, as an
// option's does. At most one tag; a tap on an option takes it off. A tag tap
// keeps the member's text (task 9429915c), but an untouched field holds no
// default under a tag, only the agent's words for its own tag (task
// 52ebeb9a), and the field goes with the tag as it is (blank = no words).
// Postpone and Rewrite show suggestions above the field, whose words replace
// the field's ("File as a task" too: the agent files it); a tap on the one the
// field holds sends it, as an option's does, except a suggestion that asks for
// words after it (task 6439c0f5). A suggestion tap that erases the member's own words shows
// a line with Undo (task 9d79a544). The
// agent can recommend a tag with words (recommendedTag): an untouched card
// starts with it, so Enter sends it. Rewrite asks the agent to rewrite the
// ask as the field says: the ask stays open, and until the agent changes it
// the options and the reply area go, and an "Updating" banner on top, with
// Undo, which withdraws the request, freezes the rest of the card (see
// updateWait for a rewrite that never lands); then the card keeps the first
// prompt behind "Show original". An ask with options has a button for
// each. A tap on the option the reply field holds sends it; a tap on any other
// option puts it in the field (focused with a mouse; on a touch screen the
// keyboard would move the buttons), and the button now sends. The button
// that sends is filled, with a send arrow; the others are outlined, with a
// pencil of the same size, so a fill moves no button. The field starts
// with the option the agent recommends (marked on its button), with the
// only option of a one-option ask, empty for other options, and with the
// catalog's "done" for an ask without options. An ask's files, editor files and commands are the
// chat's own cards, in that order, except that a file a reference line of the
// prompt names shows there (ui/log-view/ask-prompt-diff.ts); their buttons open this agent's panel
// through the store, as in chat (on the Inbox they also open the agent's
// chat), and answer nothing.
//
// The reply draft lives in the store per ask (askDrafts), so it outlives the
// card, and an untouched field follows an edit of the ask. While the field
// holds the untouched default, focus selects it (a tap on the focused field
// places the caret). The tag lives in the store too (askTags). The field
// grows with its text (fitComposer).
// Enter sends with a mouse and Shift+Enter is a new line; on a touch screen
// Enter is a new line and Reply sends. Tab and Shift+Tab move
// between the reply fields inside the list that draws the cards
// ([data-asks-list]); at either end the browser's order goes on.
//
// With `undoMs` (the Inbox), an answer is held that long first: the card turns
// into a line with what was chosen, Undo, which brings the card back with
// the draft, and a ×, which sends the answer at once. While held and while
// sent, the ask is answered in the store (answeredAsks), so the counts, the
// desk dots and the chat's ask stack leave it out at once; once sent, the
// Inbox drops the line too. Inside an
// AskUndoHost (the Inbox's list) the line is a toast in the host, over the
// list, and the card leaves the list at once: what the member reads next does
// not move when the line goes (task 02274529). When the card's place starts
// above the view (a tall card answered at its foot), the list scrolls it to
// the top, so the next ask starts in view. An answer with automate is held
// on the card instead: it stays in place, frozen at the rule stage, with Undo
// on its banner (task 2b814eda). A held answer is
// sent at once when the card unmounts (the member leaves the Inbox) and when
// the page is hidden or closes, with keepalive so the request outlives the
// page. A send that fails brings the ask back everywhere, with the error
// (askErrors, kept in the store so it outlives this card).
//
// Another member's ask, shown to an office owner on the Inbox, names the
// member it is for; the owner answers it as their own.
//
// Selecting text in the prompt shows the chat's Cite pill where the chat has
// one (task ad4b51ac): it puts the selection into the agent's chat draft as a
// cite block, as Discuss in chat does (AskCitePill; task d9a347a6).

import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { apiFetch, ApiError } from "../api.ts";
import { sendFailureText } from "../send-failure.ts";
import { sendFailureNode } from "../send-failure-node.tsx";
import { useAsksClosedHere } from "../ask-closed.ts";
import { useAppState, useDispatch, useFeatures } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { getDevice } from "../device-settings.ts";
import { timeSince } from "../../shared/i18n/time.ts";
import {
  ASK_TAGS,
  automateOffered,
  isActionStep,
  type AgentState,
  type AskAutomateAnswer,
  type AskMemberWire,
  type AskReadFile,
  type AskRuleSave,
  type AskTag,
  type TaskPriority,
} from "../../shared/types.ts";
import type {
  AskDismissReq,
  AskPostponeReq,
  AskReplyReq,
  AskRewriteReq,
  AskSetPriorityReq,
  AskSimplifyReq,
} from "../../shared/contract-shapes.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { AskPrompt } from "./AskPrompt.tsx";
import { unplacedAskFiles } from "./ask-prompt-diff.ts";
import { noTranslate } from "../no-translate.ts";
import { Data } from "../components/Data.tsx";
import { RecommendedStar } from "./recommended-star.tsx";
import { SudoAskCard } from "./SudoAskCard.tsx";
import { ComputerAskCard } from "./ComputerAskCard.tsx";
import { SecretAskCard } from "./SecretAskCard.tsx";
import { askLinkFor, outsideLinkFor } from "../../shared/office-links.ts";
import { OutsideLinkButton } from "./OutsideLink.tsx";
import { OfficeLinkOpener, officeLinkLabel } from "../office-link.tsx";
import { FileViewCard } from "./FileViewCard.tsx";
import { EditRequestCard } from "./EditRequestCard.tsx";
import { TerminalCommandCard } from "./TerminalCommandCard.tsx";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import { isRunnableCommand } from "../../shared/runnable-command.ts";
import { AskAboutButton } from "./AskAboutButton.tsx";
import { AskActionBlock } from "./AskActionBlock.tsx";
import { AskRenewLinkBlock } from "./AskRenewLinkBlock.tsx";
import {
  UnknownEmailAddPicker,
  UnknownEmailAddressLine,
  UnknownEmailCreateButton,
  useUnknownEmailAddress,
} from "./AskUnknownEmailBlock.tsx";
import { AskStepBlock, useStepView } from "./AskStepBlock.tsx";
import { AskIdChip } from "./AskIdChip.tsx";
import { AskPageLine } from "./AskPageLine.tsx";
import { PRIORITY_COLORS, PRIORITY_ORDER } from "../task-priority.ts";
import { fitComposer, placeComposerCaret } from "../composer-height.ts";
import { citationBlock, insertCite } from "./cite.ts";
import { AskCitePill } from "./AskCitePill.tsx";
import { citeModeHere } from "./cite-mode.ts";
import { useSelectionCite } from "./useSelectionCite.ts";
import { isTouchPrimary } from "../touch-primary.ts";
import { filledSecondaryBtn } from "../components/dialog-styles.ts";
import { NoticeCloseButton } from "../components/NoticeCloseButton.tsx";
import { useComposerVoice } from "../hooks/useComposerVoice.ts";
import { MicIcon } from "../components/MicIcon.tsx";
import { VoiceInputAlert } from "./VoiceInputAlert.tsx";

const PROMPT_LINES = 3;

// keepalive's body limit is 64 KiB over all of a page's keepalive requests
// in flight; fetch refuses a larger body at once. Over this, an answer goes
// without keepalive.
const KEEPALIVE_MAX_BYTES = 60_000;

type AnswerKind = "reply" | "dismiss" | "postpone";
type AnswerBody = AskReplyReq | (AskDismissReq & AskPostponeReq);

// Each tag's name, on its button, its chip and the send button.
const TAG_LABEL: Record<AskTag, PlainMessageKey> = {
  dismiss: "asks.tag.dismiss",
  postpone: "asks.tag.postpone",
  rewrite: "asks.tag.rewrite",
};
// Each tag's own hue (themes.ts): its button, its suggestions, its chip and
// the send button it names take it, so each group reads as downstream of
// its tag. `text` is the text strength; `tint` the 14% wash behind it.
const tagHue = (tag: AskTag) => ({
  text: `var(--ask-${tag}-text)`,
  tint: `color-mix(in srgb, var(--ask-${tag}) 14%, transparent)`,
});
// The suggestions above the field: a tap puts their words in the field in
// place of what it held, and a tap on the one the field holds sends it, as
// an option's does (task 6439c0f5). "File as a task" is words too: the agent
// files it. An `open` suggestion asks for words after it, so it never sends.
// They depend on the tag only, never on the ask (Nil, 2026-12-02): every ask
// that takes a tag shows all of that tag's suggestions. AskSuggestions takes
// no ask, so it cannot filter them for one kind of ask.
type SuggestedTag = "postpone" | "rewrite";
const SUGGESTIONS: Record<
  SuggestedTag,
  readonly { name: string; label: PlainMessageKey; open?: true }[]
> = {
  postpone: [
    { name: "file", label: "asks.suggest.file" },
    { name: "circle-back", label: "asks.suggest.circleBack", open: true },
  ],
  rewrite: [
    { name: "simplify", label: "asks.suggest.simplify" },
    { name: "context", label: "asks.suggest.context" },
    { name: "visuals", label: "asks.suggest.visuals" },
    { name: "answer", label: "asks.suggest.answer", open: true },
  ],
};
const hasSuggestions = (tag: AskTag | null): tag is SuggestedTag =>
  tag !== null && tag in SUGGESTIONS;

// "... and automate" (task 33891b5b): the opener and the section's send
// button, named after what the card sends.
const AUTOMATE_LABEL: Record<AskTag | "reply", PlainMessageKey> = {
  reply: "asks.automateAs.reply",
  dismiss: "asks.automateAs.dismiss",
  postpone: "asks.automateAs.postpone",
  rewrite: "asks.automateAs.rewrite",
};
// While the section is open, the opener and the first send button are
// disabled and faded. The fade is Nil's sign-off call (task 62b4c430): he
// asked for this greyed look over disabledLook alone, which did not read as
// disabled beside the section.
const AUTOMATE_FADED: React.CSSProperties = { opacity: 0.55 };

// A replacing tap's Undo (task 9d79a544): what the reply field held before
// the first tap that erased the member's words, and what the taps left. A
// tap while the line shows keeps the first `before`, so Undo brings back the
// member's words after a chain of taps.
type Replaced<B, A> = { before: B; after: A };
function afterReplacingTap<B, A>(
  shown: Replaced<B, A> | null,
  erases: boolean,
  before: B,
  after: A,
): Replaced<B, A> | null {
  return shown
    ? { before: shown.before, after }
    : erases
      ? { before, after }
      : null;
}

// The line under the reply field when a tap replaced its words, with Undo.
function ReplacedLine({
  disabled,
  isMobile,
  onUndo,
}: {
  disabled: boolean;
  isMobile: boolean;
  onUndo: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-ask-replaced=""
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        color: "var(--text-dim)",
        fontSize: isMobile ? 12 : 11,
      }}
    >
      {t("asks.textReplaced")}
      <button
        type="button"
        data-ask-replaced-undo=""
        disabled={disabled}
        onClick={onUndo}
        style={{
          padding: 0,
          border: "none",
          background: "none",
          color: "var(--accent-text)",
          fontFamily: "var(--font-ui)",
          fontSize: "inherit",
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {t("asks.undo")}
      </button>
    </div>
  );
}

// Where a held answer's Undo line goes: a toast over the list, or, with no
// host, the card's own place.
export const AskUndoHost = createContext<HTMLElement | null>(null);

// An answer the card holds for the undo window. `shown` is the reply, or the
// note that goes with a dismiss or a filing (null for none); `toRule`,
// whether it goes to the rule stage (toRuleStage).
interface HeldAnswer {
  kind: AnswerKind;
  shown: string | null;
  toRule: boolean;
  body: AnswerBody;
  timer: ReturnType<typeof setTimeout>;
}

// An answer with automate as the rule stage shows it, from the tap until the
// server's comes (askSentAnswers). `shown`: the reply or the note, if any.
function sentAnswerOf(
  kind: AnswerKind,
  shown: string | null,
): AskAutomateAnswer {
  return {
    outcome:
      kind === "reply"
        ? "replied"
        : kind === "dismiss"
          ? "dismissed"
          : "postponed",
    ...(shown !== null ? { text: shown } : {}),
    at: Date.now(),
  };
}

// Tab and Shift+Tab to the next or previous reply field of the list. No move
// past either end, so focus is never trapped.
function tabToReplyField(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.nativeEvent.isComposing) return;
  const list = e.currentTarget.closest("[data-asks-list]");
  if (!list) return;
  const fields = [
    ...list.querySelectorAll<HTMLTextAreaElement>(
      "textarea[data-ask-reply-input]",
    ),
  ].filter((f) => !f.disabled);
  const at = fields.indexOf(e.currentTarget);
  if (at === -1) return;
  const next = fields[at + (e.shiftKey ? -1 : 1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

// What an option button does: a send arrow on the option the reply field
// holds, a pencil on the others (a tap puts the option in the field to
// edit). One size for both, so a fill moves no button. SVG, not a glyph: iOS Safari draws arrows through the
// emoji font. The button's text says the option; the mark is decoration.
function OptionMark({ sends, size }: { sends: boolean; size: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0, display: "block" }}
    >
      {sends ? (
        <path d="M4 12h15M13 6l6 6-6 6" />
      ) : (
        <path d="M4 20h4L20 8l-4-4L4 16v4zM14 6l4 4" />
      )}
    </svg>
  );
}

// The row of a tag's suggestions, in the tag's hue. The one the field holds
// sends (onSend), filled as the tag that sends; a tap on another gives its
// words (onWords), with a space after a label that ends with a colon.
function AskSuggestions({
  tag,
  reply,
  automateOpen,
  disabled,
  sendBusy,
  isMobile,
  fontSize,
  onSend,
  onWords,
}: {
  tag: SuggestedTag;
  reply: string;
  automateOpen: boolean;
  disabled: boolean;
  sendBusy: boolean;
  isMobile: boolean;
  fontSize: number;
  onSend: () => void;
  onWords: (words: string) => void;
}) {
  const { t } = useI18n();
  const hue = tagHue(tag);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
      {SUGGESTIONS[tag].map(({ name, label, open }) => {
        const words = t(label);
        const sends = !automateOpen && !open && reply.trim() === words.trim();
        return (
          <button
            key={name}
            type="button"
            data-ask-suggestion={name}
            {...(sends ? { "data-ask-suggestion-sends": "" } : {})}
            disabled={disabled || (sends && sendBusy)}
            onClick={() =>
              sends
                ? onSend()
                : // A label that ends with a colon asks for words after it.
                  onWords(words.endsWith(":") ? `${words} ` : words)
            }
            style={{
              // The tag's hue: a suggestion belongs to the tag above it,
              // not to the options.
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: isMobile ? "4px 9px" : "2px 8px",
              borderRadius: 4,
              border: `1px solid ${hue.text}`,
              background: sends ? hue.text : hue.tint,
              color: sends ? "var(--bg-base)" : hue.text,
              fontFamily: "var(--font-ui)",
              fontSize,
              cursor: "pointer",
            }}
          >
            <span>{words}</span>
            <OptionMark sends={sends} size={11} />
          </button>
        );
      })}
    </div>
  );
}

// The reply field's starting value. A mark that names no option is ignored.
// The only option of a one-option ask ("do this, then tell me") starts there,
// so one tap sends it. An action ask starts empty: Apply makes the change, and
// a "done" sent as it stands would close the ask with nothing changed.
function replyDefault(entry: AskMemberWire, done: string): string {
  if (!entry.options?.length)
    return entry.step && isActionStep(entry.step) ? "" : done;
  if (
    entry.recommended !== undefined &&
    entry.options.includes(entry.recommended)
  )
    return entry.recommended;
  return entry.options.length === 1 ? entry.options[0] : "";
}

// One ask, of either kind. `onFocusAgent` is set where the ask's chat is not
// on screen (the Inbox): a click on a terminal or editor card opens it.
export function AskCard({
  entry,
  isMobile,
  onFocusAgent,
  onChatAgent,
  undoMs,
  promptLines,
}: {
  // `member`, set on another member's ask only, is the member it is for.
  entry: AskMemberWire & { member?: string | null };
  isMobile: boolean;
  onFocusAgent?: (agentId: string) => void;
  // Set on the Inbox: Discuss in chat opens the in-place chat panel.
  onChatAgent?: (agentId: string) => void;
  undoMs?: number;
  // The prompt's lines before Show more.
  promptLines?: number;
}) {
  return entry.secret ? (
    <SecretAskCard
      entry={entry}
      secret={entry.secret}
      isMobile={isMobile}
      onFocusAgent={onFocusAgent}
      onChatAgent={onChatAgent}
    />
  ) : entry.computer ? (
    <ComputerAskCard
      entry={entry}
      computer={entry.computer}
      isMobile={isMobile}
      onFocusAgent={onFocusAgent}
      onChatAgent={onChatAgent}
    />
  ) : entry.sudo ? (
    <SudoAskCard
      entry={entry}
      sudo={entry.sudo}
      isMobile={isMobile}
      onFocusAgent={onFocusAgent}
      onChatAgent={onChatAgent}
    />
  ) : (
    <ReplyAskCard
      entry={entry}
      isMobile={isMobile}
      onFocusAgent={onFocusAgent}
      onChatAgent={onChatAgent}
      undoMs={undoMs}
      promptLines={promptLines}
    />
  );
}

// Where an ask's read file is served from: a reference by the ask's own route,
// a copy from the agent's files dir.
function askFileSrc(entry: AskMemberWire) {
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

// A card that waits for the agent's edit in place (a rewrite, or the rule at
// the rule stage) shows "Updating" and is frozen. A minute after the request,
// while the asking agent is not working, the wait is stalled: the update may
// never land, so the banner says it has not come and the card is unfrozen;
// the banner keeps Undo and Don't save, the member's way out. An agent the store
// does not have counts as not working; nothing is stalled while the store is
// disconnected.
const UPDATE_STALL_MS = 60_000;
type UpdateWait = "none" | "updating" | "stalled";
function updateWait(
  waiting: boolean,
  pastMark: boolean,
  agentState: AgentState | undefined,
  connected: boolean,
): UpdateWait {
  if (!waiting) return "none";
  const working = agentState === "thinking" || agentState === "tool_executing";
  return pastMark && connected && !working ? "stalled" : "updating";
}

// The member's own Rewrite or answer with automate, sent from the bottom of
// a long card, brings the banner at its top: the banner is scrolled into view
// once (task d6f3d315). Not for a banner another device or tab brought. The
// arm is kept by ask id, not in the card: the card that draws the banner may
// not be the one that sent (the Inbox's pin closed while its answer was
// held). An arm older than the stall mark is dropped.
const bannerArms = new Map<string, number>();
function armBannerFor(askId: string) {
  bannerArms.set(askId, Date.now());
}
function takeBannerArm(askId: string): boolean {
  const at = bannerArms.get(askId);
  if (at === undefined) return false;
  bannerArms.delete(askId);
  return Date.now() - at <= UPDATE_STALL_MS;
}

function AskAffordances({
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

function ReplyAskCard({
  entry,
  isMobile,
  onFocusAgent,
  onChatAgent,
  undoMs,
  promptLines = PROMPT_LINES,
}: {
  entry: AskMemberWire & { member?: string | null };
  isMobile: boolean;
  onFocusAgent?: (agentId: string) => void;
  onChatAgent?: (agentId: string) => void;
  undoMs?: number;
  promptLines?: number;
}) {
  const { t, rich, language } = useI18n();
  const dispatch = useDispatch();
  const {
    askDrafts,
    askTags,
    askAutomate,
    askErrors,
    askSentAnswers,
    agents,
    rooms,
    allRooms,
    users,
    sessionContext,
    drafts,
    connected,
  } = useAppState();
  const closedHere = useAsksClosedHere();
  const draft = askDrafts.get(entry.id);
  const untouched = draft === undefined;
  // An ask with no agent: a page from the office or an app (task 74e8fc07).
  const noAgent = entry.agentId === "";
  // The tags this ask takes: none with no agent (it has its own Dismiss).
  // A reply draft to a messaging contact takes the three, with the same
  // suggestions: Postpone and Rewrite close it unsent, and on a Rewrite the
  // agent drafts again.
  const offered: readonly AskTag[] = noAgent ? [] : ASK_TAGS;
  // The agent's tag, when this card offers it; a later release's is ignored.
  const recommendedTag =
    offered.find((tag) => tag === entry.recommendedTag) ?? null;
  const storedTag = askTags.get(entry.id);
  // No stored tag: the card is untouched and shows the agent's.
  const tag: AskTag | null =
    storedTag === undefined ? recommendedTag : storedTag;
  // An untouched field under a tag holds the agent's words for that tag, or
  // nothing: a tag tap erases the default answer (task 52ebeb9a).
  const fallback =
    untouched && tag !== null
      ? tag === recommendedTag
        ? (entry.recommendedText ?? "")
        : ""
      : replyDefault(entry, t("asks.replyDefault"));
  const reply = draft ?? fallback;
  // The field and tag before a tap replaced the member's words, and what the
  // taps left (replaceWords).
  const [replaced, setReplaced] = useState<Replaced<
    { draft: string | undefined; tag: AskTag | null | undefined },
    { text: string; tag: AskTag | null }
  > | null>(null);
  const replacedShown =
    replaced !== null &&
    reply === replaced.after.text &&
    tag === replaced.after.tag;
  // "... and automate" (task 33891b5b): open, the section's send is the
  // card's one send. Its words start as the agent's automateText.
  const automateDraft = askAutomate.get(entry.id);
  const automateWords = automateDraft?.text ?? entry.automateText ?? "";
  // Focus follows the section: into its box when it opens (not on a touch
  // screen, where focus raises the keyboard), back to the opener when x
  // closes it. The opener is disabled while the section is open.
  const automateBoxRef = useRef<HTMLTextAreaElement>(null);
  const automateOpenerRef = useRef<HTMLButtonElement>(null);
  const pendingAutomateFocus = useRef<"box" | "opener" | null>(null);
  const [busy, setBusy] = useState(false);
  // One answer at a time: a second submit in the same frame still sees busy
  // false.
  const sending = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Set by a pointerdown on a field without focus: only the tap that focuses
  // the field selects the default, so a later tap places the caret.
  const clickFocuses = useRef(false);
  // The input device, not viewport `isMobile`, as the chat input
  // does: Enter sends only with a mouse.
  const touchPrimary = useMemo(() => isTouchPrimary(), []);
  // Set by an option tap; the next commit focuses the field. No deps: a tap
  // on the option the field already holds leaves the draft the same.
  const pendingFocus = useRef(false);
  const error = askErrors.get(entry.id);
  // The held answer: the ref for the timer and the page events, the state to
  // draw the line.
  const heldRef = useRef<HeldAnswer | null>(null);
  const [held, setHeld] = useState<HeldAnswer | null>(null);
  const heldLineRef = useRef<HTMLDivElement>(null);
  // The update banner, scrolled into view once after this client's own
  // request (bannerArms): when it mounts, or at once when the push came
  // before the request's reply.
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const askId = entry.id;
  const revealBanner = useCallback(() => {
    const el = bannerRef.current;
    if (el && takeBannerArm(askId)) el.scrollIntoView?.({ block: "nearest" });
  }, [askId]);
  const setBannerEl = useCallback(
    (el: HTMLDivElement | null) => {
      bannerRef.current = el;
      revealBanner();
    },
    [revealBanner],
  );
  function armBanner() {
    armBannerFor(entry.id);
    revealBanner();
  }
  const undoHost = useContext(AskUndoHost);
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  // A rewrite request in flight, its refusal, and the original prompt shown.
  const [simplifying, setSimplifying] = useState(false);
  const [simplifyError, setSimplifyError] = useState<string | null>(null);
  const [undoingSimplify, setUndoingSimplify] = useState(false);
  // The rule stage's Change box (task 1b4dfa91).
  const [ruleWords, setRuleWords] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  // A paged ask's ack in flight, and its refusal.
  const [acking, setAcking] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  // The member's priority pick in flight (task a3c2da07), and its refusal.
  const [pickedPriority, setPickedPriority] = useState<TaskPriority | null>(
    null,
  );
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  const openLink = useContext(OfficeLinkOpener);
  // An unknown-email card's address (undefined while the read is out, null
  // when refused); no read for any other ask.
  const unknownEmailAddress = useUnknownEmailAddress(
    entry.unknownEmailCard ? entry.id : null,
  );
  // A link this UI does not know is not drawn, nor one to an agent the store
  // does not have. A step on the Integrations page that the card draws
  // (AskStepBlock) is done there, so its link, kept for older clients, is
  // not drawn.
  const stepView = useStepView(entry.step, entry.memberUserId);
  const link = stepView ? null : askLinkFor(entry.link);
  // An outside page opens in a new tab and needs no office opener.
  const outside = !stepView && outsideLinkFor(entry.link) !== null;
  // Who else a shared ask is for (task 9461c464): the other members by name,
  // or the agent's room. Another member's ask names them all. Each name is
  // its own data chip; the list words between them stay translatable text.
  const names = (list: string[]) =>
    new Intl.ListFormat(language, { type: "conjunction" })
      .formatToParts(list)
      .map((part, i) =>
        part.type === "element" ? (
          <Data key={i}>{part.value}</Data>
        ) : (
          <Fragment key={i}>{part.value}</Fragment>
        ),
      );
  const viewer = sessionContext?.username?.toLowerCase();
  const otherMembers = (entry.members ?? []).filter(
    (name) => name.toLowerCase() !== viewer,
  );
  const askRoom = entry.room
    ? rooms.find(
        (r) => r.id === agents.find((a) => a.id === entry.agentId)?.roomId,
      )
    : undefined;
  const sharedLine = entry.member
    ? null
    : entry.room
      ? askRoom
        ? rich("asks.forRoom", {
            room: <Data>{askRoom.name}</Data>,
          })
        : null
      : otherMembers.length > 0
        ? rich("asks.alsoFor", { members: names(otherMembers) })
        : null;
  const linkLabel = !link
    ? null
    : "agentId" in link
      ? (agents.find((a) => a.id === link.agentId)?.name ?? null)
      : t(officeLinkLabel(link));

  // The composer's mic on the reply field. No Ctrl+Space: that stays the
  // chat composer's. No dictated write lands while the card holds or sends
  // its answer, so Undo brings back the sent words.
  const voice = useComposerVoice({
    keywords: agents.map((a) => a.name),
    draft: () => draft ?? "",
    setDraft: (text) => {
      if (sending.current) return;
      setReplaced(null);
      dispatch({ type: "set_ask_draft", askId: entry.id, text });
    },
    send: ({ text }) => {
      if (
        sending.current ||
        automateOpen ||
        (tag === null && text.trim() === "")
      )
        return false;
      dispatch({ type: "set_ask_draft", askId: entry.id, text });
      commitTagged(text);
      return true;
    },
    onDictated: () => {
      const el = inputRef.current;
      if (!el) return;
      fitComposer(el, isMobile);
      el.scrollTop = el.scrollHeight;
    },
    pushToTalk: false,
  });
  const voiceHolds =
    voice.voiceInput === "openai" && (voice.listening || voice.transcribing);
  const answerOff = busy || voiceHolds;

  // On a touch screen the focus opens the keyboard, which moves the option
  // the member taps next to send. An option takes the tag off.
  function fillOption(option: string) {
    if (!touchPrimary) pendingFocus.current = true;
    dispatch({ type: "set_ask_draft", askId: entry.id, text: option });
    if (tag !== null)
      dispatch({ type: "set_ask_tag", askId: entry.id, tag: null });
  }

  // A tag tap puts the tag on and writes no draft, so an untouched field
  // stays untouched and shows the tag's fallback (task 52ebeb9a). It erases
  // none of the member's words, so it ends a suggestion's Undo line.
  function applyTag(name: AskTag) {
    setReplaced(null);
    dispatch({ type: "set_ask_tag", askId: entry.id, tag: name });
    if (!touchPrimary) pendingFocus.current = true;
  }

  // A suggestion tap puts its words in place of the field's (task 9d79a544).
  // When that erases the member's own words, a line under the field offers
  // Undo, which brings back the words and the tag from before the first such
  // tap. It shows while the field still holds what the taps left.
  function replaceWords(text: string) {
    const erases = !untouched && reply.trim() !== "" && reply !== text;
    setReplaced(
      afterReplacingTap(
        replacedShown ? replaced : null,
        erases,
        { draft, tag: storedTag },
        { text, tag },
      ),
    );
    dispatch({ type: "set_ask_draft", askId: entry.id, text });
    dispatch({ type: "set_ask_tag", askId: entry.id, tag });
    if (!touchPrimary) pendingFocus.current = true;
  }

  // × and Backspace take the tag off and keep the words.
  function removeTag() {
    if (untouched)
      dispatch({ type: "set_ask_draft", askId: entry.id, text: reply });
    dispatch({ type: "set_ask_tag", askId: entry.id, tag: null });
    if (!touchPrimary) pendingFocus.current = true;
  }

  function undoReplace() {
    if (!replaced) return;
    dispatch({
      type: "set_ask_draft",
      askId: entry.id,
      text: replaced.before.draft ?? null,
    });
    dispatch({
      type: "set_ask_tag",
      askId: entry.id,
      tag: replaced.before.tag,
    });
    setReplaced(null);
    if (!touchPrimary) pendingFocus.current = true;
  }

  // The automate section (task 33891b5b): open or closed, and its words.
  function setAutomate(open: boolean, text?: string) {
    dispatch({
      type: "set_ask_automate",
      askId: entry.id,
      automate: {
        open,
        ...(text !== undefined
          ? { text }
          : automateDraft?.text !== undefined
            ? { text: automateDraft.text }
            : {}),
      },
    });
  }

  // The field grows with its text, an option tap, a restored draft and Undo
  // too.
  useLayoutEffect(() => {
    if (inputRef.current) fitComposer(inputRef.current, isMobile);
  }, [reply, isMobile, held]);

  // The automate section's focus move, once it is drawn or gone.
  useLayoutEffect(() => {
    const target = pendingAutomateFocus.current;
    if (!target) return;
    pendingAutomateFocus.current = null;
    (target === "box"
      ? automateBoxRef.current
      : automateOpenerRef.current
    )?.focus();
  });

  // Keep this after the fit effect: layout effects run in order, and the fit
  // scrolls the field back to the top.
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    const el = inputRef.current;
    if (!el) return;
    placeComposerCaret(el, el.value.length, isMobile);
  });

  // Show more only when the clamp cuts the prompt. A file placed in the
  // prompt has no height until it loads, so each load measures again.
  useLayoutEffect(() => {
    const el = promptRef.current;
    if (!el || expanded) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    // Load events do not bubble: listen in the capture phase.
    el.addEventListener("load", measure, true);
    el.addEventListener("loadedmetadata", measure, true);
    return () => {
      el.removeEventListener("load", measure, true);
      el.removeEventListener("loadedmetadata", measure, true);
    };
  }, [entry.prompt, expanded, promptLines]);

  const since = timeSince(language, entry.createdAt);
  const age = since.kind === "now" ? t("common.justNow") : since.text;
  const fontSize = isMobile ? 14 : 13;

  // While the field holds the untouched default, typing replaces it.
  function selectDefault(el: HTMLTextAreaElement) {
    if (untouched) el.setSelectionRange(0, el.value.length);
  }

  // A rewrite is pending: the banner takes the place of the reply area.
  const rewriting = entry.simplifyRequestedAt !== undefined;
  // "... and automate" in the same ask (task 1b4dfa91): at the rule stage
  // the member has answered and only the rule is open, so the answer
  // controls go. Only the server's answer opens what posts at the rule stage
  // (Don't save, Change, the rule's step).
  const ruleStage = entry.automateRequest?.answer !== undefined;
  // The answer with automate this tab holds or sent, until the push carries
  // the server's (task 2b814eda): the card shows the rule stage's frozen look
  // from the tap, whichever card draws the ask.
  const sentAnswer =
    entry.automateRequest?.answer ?? askSentAnswers.get(entry.id);
  const answered = sentAnswer !== undefined;
  // An answer goes to the rule stage with automate, or after a "Rewrite and
  // automate" that waits for it (the server carries its words).
  function toRuleStage(automate: string | undefined): boolean {
    return (
      automate !== undefined ||
      (entry.automateRequest !== undefined &&
        entry.automateRequest.answer === undefined)
    );
  }
  const hideAnswer = rewriting || answered;
  // The edit the card waits for, from the request's time (updateWait).
  const waitSince = rewriting
    ? entry.simplifyRequestedAt
    : answered && entry.step?.kind !== "instructions-line"
      ? sentAnswer.at
      : undefined;
  // One timer to the stall mark: it records the request whose mark passed.
  const [markPassed, setMarkPassed] = useState<number | null>(null);
  useEffect(() => {
    if (waitSince === undefined) return;
    const left = waitSince + UPDATE_STALL_MS - Date.now();
    const timer = setTimeout(() => setMarkPassed(waitSince), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [waitSince]);
  const wait = updateWait(
    waitSince !== undefined,
    waitSince !== undefined && markPassed === waitSince,
    agents.find((a) => a.id === entry.agentId)?.state,
    connected,
  );
  // An action that runs freezes the card too (task 895baf2a). The main
  // action block and the rule stage's never show together, so one flag.
  const [actionRunning, setActionRunning] = useState(false);
  const frozen = wait === "updating" || actionRunning;
  // "... and automate" only where the agent could decide asks like this
  // alone (automateOffered), not while a rewrite is pending, and not once
  // asked (a "Rewrite and automate" keeps its words for the answer). While
  // the section is open, its button is the card's one send.
  const automateShown =
    !noAgent &&
    !hideAnswer &&
    entry.automateRequest === undefined &&
    automateOffered(entry);
  const automateOpen = automateShown && automateDraft?.open === true;
  // The agent's suggested rule (task 4898c572): one tap answers and saves
  // it, for a member who may write those instructions (the wire's savers).
  // Not while the automate section is open, nor under Rewrite.
  const ruleOffer = entry.automateRule;
  const ruleShown =
    automateShown &&
    !automateOpen &&
    tag !== "rewrite" &&
    ruleOffer !== undefined &&
    entry.automateText !== undefined &&
    ruleOffer.savers.some((name) => name.toLowerCase() === viewer);

  // Cite (task ad4b51ac): a selection inside the prompt shows the chat's
  // Cite pill (AskCitePill). It puts the selection into the agent's chat
  // draft, not the reply field, as Discuss in chat does: a member cites a
  // part they still have questions about (Nil, 2026-11-14; task d9a347a6).
  // Off where the chat has no Cite (citeMode).
  // The card as state, not a ref: the pill reads its box while it renders.
  const [cardEl, setCardEl] = useState<HTMLDivElement | null>(null);
  const citeMode = useMemo(() => citeModeHere(), []);
  const citeEnabled =
    citeMode !== null && !noAgent && !rewriting && !held && !busy;
  const { cite, clearCite } = useSelectionCite(promptRef, citeEnabled);
  function handleCite(text: string) {
    const { draft: next, caret } = insertCite(
      drafts.get(entry.agentId) ?? "",
      citationBlock(text),
    );
    dispatch({
      type: "set_draft",
      agentId: entry.agentId,
      text: next,
      focusCaret: caret,
    });
    (onChatAgent ?? onFocusAgent)?.(entry.agentId);
    clearCite();
    window.getSelection()?.removeAllRanges();
  }

  // Plain Enter sends with a mouse; a modifier, an IME or a touch screen
  // keeps the browser's Enter.
  function onReplyKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    tabToReplyField(e);
    // Backspace at the field's start, with nothing selected, takes the tag
    // off; over selected words it deletes them.
    if (
      e.key === "Backspace" &&
      tag !== null &&
      e.currentTarget.selectionStart === 0 &&
      e.currentTarget.selectionEnd === 0
    ) {
      e.preventDefault();
      removeTag();
      return;
    }
    if (e.key !== "Enter" || touchPrimary || e.nativeEvent.isComposing) return;
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    // The automate section's button is the one send while it is open.
    if (automateOpen) return;
    e.currentTarget.form?.requestSubmit();
  }

  // Enter in the automate box sends with automate, as the field's Enter.
  function onAutomateKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || touchPrimary || e.nativeEvent.isComposing) return;
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (automateSendOff) return;
    sendTagged(reply, automateWords);
  }

  // fetch() is reached in the same task as the call: a page event must start
  // the request before the page goes.
  async function send(kind: AnswerKind, body: AnswerBody, keepalive: boolean) {
    try {
      await apiFetch(
        "POST",
        `/api/asks/${entry.id}/${kind}`,
        body,
        keepalive &&
          new TextEncoder().encode(JSON.stringify(body)).length <=
            KEEPALIVE_MAX_BYTES
          ? { keepalive: true }
          : undefined,
      );
      // To the rule stage, the ask stays open for its rule (task 1b4dfa91):
      // the card stays, whether the server's push came first or comes later.
      if (!toRuleStage(body.automate)) {
        dispatch({ type: "ask_removed", id: entry.id });
        return;
      }
      sending.current = false;
      setBusy(false);
      setHeld(null);
      dispatch({ type: "set_ask_draft", askId: entry.id, text: null });
      dispatch({ type: "set_ask_tag", askId: entry.id, tag: undefined });
      dispatch({
        type: "set_ask_automate",
        askId: entry.id,
        automate: undefined,
      });
      dispatch({ type: "ask_undone", id: entry.id });
    } catch (err) {
      sending.current = false;
      setBusy(false);
      // Another member answered first (task 9461c464): the ask is closed,
      // and the notice names them.
      const by = err instanceof ApiError ? err.detail?.by : undefined;
      if (
        err instanceof ApiError &&
        err.code === "ask_closed" &&
        typeof by === "string"
      ) {
        dispatch({ type: "ask_removed", id: entry.id, by });
        return;
      }
      dispatch({
        type: "ask_answer_failed",
        id: entry.id,
        error: err instanceof ApiError ? sendFailureText(t, err) : String(err),
        ...(err instanceof ApiError && err.code ? { code: err.code } : {}),
      });
    }
  }

  // `text` is a reply other than the field's, as the option a tap sends.
  // While an OpenAI clip records or transcribes, the card does not answer:
  // the spoken words are not in the field yet.
  function answer(kind: AnswerKind, text: string = reply) {
    if (voiceHolds) return;
    commit(kind, text);
  }

  // The field with its tag: the answer the send button names. Not while an
  // OpenAI clip records or transcribes, as answer.
  // `automate`: the automate box's words, with "... and automate".
  // `rule`: the agent's suggested rule, saved with the answer (task
  // 4898c572).
  function sendTagged(
    text: string = reply,
    automate?: string,
    rule?: AskRuleSave,
  ) {
    if (voiceHolds) return;
    commitTagged(text, automate, rule);
  }

  // A spoken submit sends from inside the clip's end.
  function commitTagged(text: string, automate?: string, rule?: AskRuleSave) {
    if (tag === "rewrite") {
      void rewrite(text, automate);
      return;
    }
    commit(
      tag === null ? "reply" : tag === "postpone" ? "postpone" : "dismiss",
      text,
      automate,
      rule,
    );
  }

  function commit(
    kind: AnswerKind,
    text: string,
    automate?: string,
    rule?: AskRuleSave,
  ) {
    if (sending.current) return;
    if (kind === "reply" && text.trim() === "") return;
    // The browser recognizer stops and drops its pending words, which would
    // otherwise land on the answered card.
    voice.stop(true);
    sending.current = true;
    setReplaced(null);
    dispatch({ type: "ask_answer_started", id: entry.id });
    const device = getDevice() || undefined;
    // The field goes with a tag as it is; blank is no words.
    const reason = kind === "reply" || text.trim() === "" ? null : text;
    const withAutomate = {
      ...(automate !== undefined ? { automate } : {}),
      ...(rule !== undefined ? { rule } : {}),
    };
    // The version the card shows: the server refuses the answer if the ask
    // changed before the held answer posts (task 41d23a98).
    const updatedAt = entry.updatedAt;
    const body: AnswerBody =
      kind === "reply"
        ? { text, ...(device ? { device } : {}), ...withAutomate, updatedAt }
        : {
            ...(reason !== null ? { text: reason } : {}),
            ...(device ? { device } : {}),
            ...withAutomate,
            updatedAt,
          };
    // To the rule stage the card goes straight to its frozen look and stays
    // in place; the banner is scrolled into view as it mounts.
    const toRule = toRuleStage(automate);
    if (toRule) {
      dispatch({
        type: "ask_sent_answer",
        id: entry.id,
        answer: sentAnswerOf(kind, kind === "reply" ? text : reason),
      });
      armBanner();
    }
    if (undoMs === undefined) {
      setBusy(true);
      void send(kind, body, false);
      return;
    }
    const pending: HeldAnswer = {
      kind,
      shown: kind === "reply" ? text : reason,
      toRule,
      body,
      timer: setTimeout(() => flushRef.current(false), undoMs),
    };
    heldRef.current = pending;
    setHeld(pending);
    dispatch({
      type: "ask_answered",
      id: entry.id,
      phase: toRule ? "kept" : "undo",
    });
  }

  // Asks the agent to rewrite the ask as the field says, in plain words when
  // it is blank. Sent at once, with no Undo hold: the ask stays, the pushed
  // ask brings the pending banner (with its own Undo), and later the
  // rewrite. Once sent, the field and its tag start again. A reply draft to
  // a messaging contact closes instead, and its card goes.
  async function rewrite(text: string, automate?: string): Promise<boolean> {
    if (simplifying || sending.current) return false;
    setSimplifying(true);
    setSimplifyError(null);
    voice.stop(true);
    const device = getDevice() || undefined;
    const body: AskRewriteReq = {
      ...(text.trim() !== "" ? { text } : {}),
      ...(device ? { device } : {}),
      ...(automate !== undefined ? { automate } : {}),
      updatedAt: entry.updatedAt,
    };
    try {
      await apiFetch("POST", `/api/asks/${entry.id}/rewrite`, body);
      // A reply draft closes on a rewrite: the agent drafts again.
      if (entry.messaging) {
        dispatch({ type: "ask_removed", id: entry.id });
        return true;
      }
      dispatch({ type: "set_ask_draft", askId: entry.id, text: null });
      dispatch({ type: "set_ask_tag", askId: entry.id, tag: undefined });
      setReplaced(null);
      dispatch({
        type: "set_ask_automate",
        askId: entry.id,
        automate: undefined,
      });
      armBanner();
      return true;
    } catch (err) {
      setSimplifyError(
        err instanceof ApiError ? sendFailureText(t, err) : String(err),
      );
      return false;
    } finally {
      setSimplifying(false);
    }
  }

  // Acks a paged ask: its alerts stop and the card stays. The pushed ask
  // brings the acked state.
  async function ackPage() {
    if (acking) return;
    setAcking(true);
    setAckError(null);
    try {
      await apiFetch("POST", `/api/asks/${entry.id}/ack`);
    } catch (err) {
      setAckError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setAcking(false);
    }
  }

  // Changes the ask's priority. The pick shows until the post settles; the
  // pushed ask brings the server's value, which a refusal shows.
  async function pickPriority(priority: TaskPriority) {
    setPickedPriority(priority);
    setPriorityError(null);
    const body: AskSetPriorityReq = { priority };
    try {
      await apiFetch("POST", `/api/asks/${entry.id}/priority`, body);
    } catch (err) {
      setPriorityError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPickedPriority(null);
    }
  }

  // Withdraws the simplify request. The banner stays until the pushed ask
  // clears the mark.
  async function undoSimplify() {
    if (undoingSimplify) return;
    setUndoingSimplify(true);
    setSimplifyError(null);
    const device = getDevice() || undefined;
    const body: AskSimplifyReq = device ? { device } : {};
    try {
      await apiFetch("POST", `/api/asks/${entry.id}/simplify/undo`, body);
    } catch (err) {
      setSimplifyError(
        err instanceof ApiError ? sendFailureText(t, err) : String(err),
      );
    } finally {
      setUndoingSimplify(false);
    }
  }

  // Sends the held answer now, at most once. The Inbox drops the card as the
  // ask turns "sending", so the line goes straight to nothing.
  function flush(keepalive: boolean) {
    const pending = heldRef.current;
    if (!pending) return;
    heldRef.current = null;
    clearTimeout(pending.timer);
    // The ask closed while held, as another member answered it: nothing to
    // send.
    if (closedHere.has(entry.id)) return;
    // An answer to the rule stage keeps its card ("kept"); the banner's Undo
    // goes.
    if (pending.toRule) setHeld(null);
    else dispatch({ type: "ask_answered", id: entry.id, phase: "sending" });
    void send(pending.kind, pending.body, keepalive);
  }

  function undo() {
    const pending = heldRef.current;
    if (!pending) return;
    heldRef.current = null;
    clearTimeout(pending.timer);
    sending.current = false;
    pendingFocus.current = true;
    setHeld(null);
    if (pending.toRule)
      dispatch({ type: "ask_sent_answer", id: entry.id, answer: null });
    dispatch({ type: "ask_undone", id: entry.id });
  }

  // Bring the Undo line, or the card's empty place, into view when it
  // replaces the card, so the next ask starts under it.
  useLayoutEffect(() => {
    if (!held || held.toRule) return;
    heldLineRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [held]);

  // The page events and the unmount reach the latest flush.
  const flushRef = useRef(flush);
  useLayoutEffect(() => {
    flushRef.current = flush;
  });
  useEffect(() => {
    if (undoMs === undefined) return;
    const onPageHide = () => flushRef.current(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushRef.current(true);
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      flushRef.current(false);
    };
  }, [undoMs]);

  // One text size for every button on the card, on phone and desktop:
  // the buttons above the field are the size of Reply under it.
  const buttonFont = 12;
  const buttonPad = isMobile ? "6px 12px" : "5px 14px";
  // A recommended button: tight space on the star's left, as on its right.
  // One shorthand either way: a longhand that comes and goes beside it is
  // cleared to 0 when it goes, so the button that loses the star would keep
  // no left padding.
  const markedPad = isMobile ? "6px 12px 6px 8px" : "5px 14px 5px 10px";
  // Filled, as on other cards: a transparent fill reads as plain text here.
  const secondaryButton = {
    padding: buttonPad,
    borderRadius: 8,
    border: filledSecondaryBtn.border,
    background: filledSecondaryBtn.background,
    color: filledSecondaryBtn.color,
    fontSize: buttonFont,
    cursor: "pointer",
    flexShrink: 0,
  } as const;
  // Show original, a link under the prompt as the office link is.
  const linkButton = {
    background: "none",
    border: "none",
    padding: 0,
    color: "var(--accent-text)",
    fontSize: isMobile ? 13 : 12,
    fontWeight: 600,
    cursor: "pointer",
  } as const;
  // An answer's refusal, else a rewrite request's, else an ack's, else a
  // priority pick's. A Send that
  // went out while its agent could not be told shows the server's words
  // alone: the "Not sent" frame would contradict them (task 8f46c893).
  const failure = error?.text ?? simplifyError ?? ackError ?? priorityError;
  const cardBox = {
    padding: isMobile ? "9px 10px 10px 11px" : "8px 10px 9px 11px",
    borderRadius: 8,
    background: "var(--bg-subtle)",
    border: "1px solid var(--border-light)",
    borderLeft: "3px solid var(--orange)",
    marginBottom: 6,
    fontFamily: "var(--font-ui)",
  } as const;
  // An answer to the rule stage is held on the card itself, Undo on its
  // banner.
  if (held && !held.toRule) {
    const shown =
      held.shown === null ? null : <span {...noTranslate()}>{held.shown}</span>;
    const toastBox = {
      width: "100%",
      maxWidth: 760,
      boxSizing: "border-box",
      marginBottom: 0,
      background: "var(--bg-surface-solid)",
      boxShadow: "0 4px 16px var(--shadow-heavy)",
      pointerEvents: "auto",
    } as const;
    const line = (
      <div
        ref={undoHost ? undefined : heldLineRef}
        data-ask={entry.id}
        data-ask-pending={held.kind}
        style={{
          ...cardBox,
          ...(undoHost ? toastBox : {}),
          display: "flex",
          alignItems: "center",
          gap: 10,
        }}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: "var(--text-dim)",
            fontSize,
          }}
        >
          {held.kind === "reply"
            ? rich("asks.replied", { reply: shown })
            : held.kind === "dismiss"
              ? shown === null
                ? t("asks.dismissed")
                : rich("asks.dismissedReason", { reason: shown })
              : held.kind === "postpone"
                ? shown === null
                  ? t("asks.postponed")
                  : rich("asks.postponedNote", { note: shown })
                : shown === null
                  ? t("asks.filedAsTaskPending")
                  : rich("asks.filedAsTaskPendingNote", { note: shown })}
        </span>
        <button
          type="button"
          data-ask-undo=""
          onClick={undo}
          style={secondaryButton}
        >
          {t("asks.undo")}
        </button>
        <NoticeCloseButton
          type="button"
          data-ask-send-now=""
          aria-label={t("asks.sendNow")}
          title={t("asks.sendNow")}
          onClick={() => flushRef.current(false)}
        />
      </div>
    );
    if (!undoHost) return line;
    // The card's place keeps no height; the line is in the host.
    return (
      <>
        <div ref={heldLineRef} data-ask-place={entry.id} />
        {createPortal(line, undoHost)}
      </>
    );
  }
  // An ask with no agent: Dismiss is its one answer, with no words.
  const dismissButton = (
    <button
      type="button"
      data-ask-dismiss=""
      disabled={answerOff}
      onClick={() => answer("dismiss", "")}
      style={secondaryButton}
    >
      {t("asks.dismiss")}
    </button>
  );
  // The answer the send button names: Reply, or the tag on the field.
  const sendKind = tag ?? "reply";
  // The automate send: the card's answer, as the send button's rule.
  const automateSendOff =
    answerOff ||
    (tag === "rewrite" && simplifying) ||
    (tag === null && reply.trim() === "");
  // The send button and Discuss in chat: one group that wraps, under the
  // field, which takes the card's width. Reply needs words; a tag does not.
  const replyButtons = (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      <button
        type="submit"
        data-ask-send={sendKind}
        disabled={automateOpen || automateSendOff}
        style={{
          padding: buttonPad,
          borderRadius: 8,
          border: "none",
          background: tag === null ? "var(--accent-text)" : tagHue(tag).text,
          color: "var(--bg-base)",
          fontSize: buttonFont,
          fontWeight: 600,
          cursor: "pointer",
          flexShrink: 0,
          ...(automateOpen ? AUTOMATE_FADED : {}),
        }}
      >
        {tag === null ? t("asks.reply") : t(TAG_LABEL[tag])}
      </button>
      {automateShown && (
        <button
          ref={automateOpenerRef}
          type="button"
          data-ask-automate-open={sendKind}
          aria-expanded={automateOpen}
          disabled={automateOpen || busy}
          onClick={() => {
            if (!touchPrimary) pendingAutomateFocus.current = "box";
            setAutomate(true);
          }}
          style={{
            ...secondaryButton,
            ...(automateOpen ? AUTOMATE_FADED : {}),
          }}
        >
          {t(AUTOMATE_LABEL[sendKind])}
        </button>
      )}
      <AskAboutButton
        entry={entry}
        style={secondaryButton}
        disabled={busy}
        onFocusAgent={onFocusAgent}
        onChatAgent={onChatAgent}
      />
    </div>
  );
  // The agent's suggested rule (task 4898c572): what one tap sends, where the
  // line goes and the line, then the tap and Change rule, which opens the
  // automate section with the line in its box.
  const ruleKind: Exclude<AskTag, "rewrite"> | "reply" =
    tag === null || tag === "rewrite" ? "reply" : tag;
  // The answer and the owner of the instructions are plain bold text, not a
  // Data chip: the chip's padding leaves a gap before "'s" (Nil, task
  // f80adc3b).
  const ruleValueStyle: React.CSSProperties = {
    color: "var(--text-primary)",
    overflowWrap: "anywhere",
  };
  const ruleOwner = (name: string) => (
    <b {...noTranslate()} style={ruleValueStyle}>
      {name}
    </b>
  );
  const ruleWhere = (() => {
    if (!ruleOffer) return null;
    const { scope, targetId } = ruleOffer;
    if (scope === "agent")
      return rich("asks.ruleWhere.agent", {
        agent: ruleOwner(
          agents.find((a) => a.id === targetId)?.name ?? targetId,
        ),
      });
    if (scope === "room")
      return rich("asks.ruleWhere.room", {
        room: ruleOwner(
          (
            rooms.find((r) => r.id === targetId) ??
            allRooms.find((r) => r.id === targetId)
          )?.name ?? targetId,
        ),
      });
    if (targetId === sessionContext?.userId) return t("asks.ruleWhere.yours");
    return rich("asks.ruleWhere.member", {
      member: ruleOwner(
        [...users.values()].find((u) => u.id === targetId)?.name ?? targetId,
      ),
    });
  })();
  const ruleAnswer = reply.trim();
  const ruleBlock = ruleShown && ruleOffer && (
    <div
      data-ask-rule=""
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: isMobile ? "8px 10px" : "6px 10px",
        border: "1px dashed var(--border-light)",
        borderRadius: 8,
        color: "var(--text-dim)",
        fontSize: isMobile ? 13 : 12,
        lineHeight: 1.45,
      }}
    >
      <span>
        {ruleAnswer === ""
          ? rich(`asks.ruleOffer.${ruleKind}Bare`, { where: ruleWhere })
          : rich(`asks.ruleOffer.${ruleKind}`, {
              answer: <b style={ruleValueStyle}>{ruleAnswer}</b>,
              where: ruleWhere,
            })}
      </span>
      <div
        {...noTranslate()}
        style={{
          paddingLeft: 8,
          borderLeft: "2px solid var(--border-light)",
          color: "var(--text-primary)",
          overflowWrap: "anywhere",
        }}
      >
        {entry.automateText}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        <button
          type="button"
          data-ask-rule-save={ruleKind}
          disabled={automateSendOff}
          onClick={() =>
            sendTagged(reply, undefined, {
              scope: ruleOffer.scope,
              targetId: ruleOffer.targetId,
              line: entry.automateText!,
            })
          }
          style={{
            padding: buttonPad,
            borderRadius: 8,
            border: "none",
            background: tag === null ? "var(--accent-text)" : tagHue(tag).text,
            color: "var(--bg-base)",
            fontSize: buttonFont,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {t(`asks.ruleSave.${ruleKind}`)}
        </button>
        <button
          type="button"
          data-ask-rule-change=""
          disabled={busy}
          onClick={() => {
            if (!touchPrimary) pendingAutomateFocus.current = "box";
            setAutomate(true);
          }}
          style={secondaryButton}
        >
          {t("asks.ruleChangeOpen")}
        </button>
      </div>
    </div>
  );
  // The rule stage (task 1b4dfa91): what the member sent, then (once the
  // agent has proposed it, and not while it changes it: the update banner
  // waits then) the rule with Apply, a Change box (a rewrite request in the
  // member's words) and Don't save (a dismiss, which closes the ask without
  // the rule).
  const ruleStep =
    ruleStage && entry.step?.kind === "instructions-line"
      ? entry.step
      : undefined;
  const declineButton = (
    <button
      type="button"
      data-ask-rule-decline=""
      disabled={busy}
      onClick={() => answer("dismiss", "")}
      style={secondaryButton}
    >
      {t("asks.rule.decline")}
    </button>
  );
  const ruleSection = sentAnswer && (
    <div
      data-ask-rule-stage=""
      style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 7 }}
    >
      <div
        data-ask-answer-sent=""
        style={{ color: "var(--text-dim)", fontSize, overflowWrap: "anywhere" }}
      >
        {sentAnswer.outcome === "replied"
          ? rich("asks.replied", { reply: sentAnswer.text ?? "" })
          : sentAnswer.outcome === "dismissed"
            ? sentAnswer.text === undefined
              ? t("asks.dismissed")
              : rich("asks.dismissedReason", { reason: sentAnswer.text })
            : sentAnswer.text === undefined
              ? t("asks.postponed")
              : rich("asks.postponedNote", { note: sentAnswer.text })}
      </div>
      {ruleStep && !rewriting && (
        <AskActionBlock
          askId={entry.id}
          askingAgentId={entry.agentId}
          memberUserId={entry.memberUserId}
          step={ruleStep}
          isMobile={isMobile}
          onRunning={setActionRunning}
        />
      )}
      {ruleStage && wait === "none" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ruleWords.trim() === "") return;
            void rewrite(ruleWords).then((sent) => {
              if (sent) setRuleWords("");
            });
          }}
          style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
        >
          <textarea
            value={ruleWords}
            rows={1}
            disabled={busy || simplifying}
            data-ask-rule-change-input=""
            placeholder={t("asks.rule.changeBox")}
            aria-label={t("asks.rule.changeBox")}
            onChange={(e) => setRuleWords(e.target.value)}
            style={{
              flex: "1 1 12em",
              minWidth: 0,
              boxSizing: "border-box",
              padding: isMobile ? "8px 10px" : "5px 10px",
              background: "var(--bg-input)",
              border: "1px solid var(--border-light)",
              borderRadius: 8,
              color: "var(--text-primary)",
              fontSize,
              fontFamily: "inherit",
              resize: "vertical",
            }}
          />
          <button
            type="submit"
            data-ask-rule-change=""
            disabled={busy || simplifying || ruleWords.trim() === ""}
            style={secondaryButton}
          >
            {t("asks.rule.change")}
          </button>
          {declineButton}
        </form>
      )}
    </div>
  );
  // Each tag in its own hue (tagHue), so the tags read as answers apart
  // from the agent's options and from each other, and never as greyed out;
  // filled with the send arrow on the tag that sends.
  const tagRow = offered.length > 0 && (
    <div
      data-ask-tags=""
      style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 7 }}
    >
      {offered.map((name) => {
        const sends = !automateOpen && tag === name;
        const recommended = name === recommendedTag;
        const hue = tagHue(name);
        return (
          <button
            key={name}
            type="button"
            data-ask-tag={name}
            {...(sends ? { "data-ask-tag-sends": "" } : {})}
            {...(recommended
              ? {
                  "data-ask-tag-recommended": "",
                  title: t("asks.recommended"),
                }
              : {})}
            disabled={answerOff || (name === "rewrite" && simplifying)}
            onClick={() => (sends ? sendTagged() : applyTag(name))}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: recommended ? markedPad : buttonPad,
              borderRadius: 8,
              border: `1px solid ${hue.text}`,
              // Filled as the options are: the text colour as the fill and
              // the page's ground as the text, readable in every theme.
              background: sends ? hue.text : hue.tint,
              color: sends ? "var(--bg-base)" : hue.text,
              fontFamily: "var(--font-ui)",
              fontSize: buttonFont,
              fontWeight: 600,
              lineHeight: 1.35,
              cursor: "pointer",
            }}
          >
            <span>
              {recommended && <RecommendedStar size={11} />}
              {t(TAG_LABEL[name])}
            </span>
            <OptionMark sends={sends} size={12} />
          </button>
        );
      })}
    </div>
  );
  const suggestionRow = hasSuggestions(tag) && (
    <AskSuggestions
      tag={tag}
      reply={reply}
      automateOpen={automateOpen}
      disabled={answerOff}
      sendBusy={tag === "rewrite" && simplifying}
      isMobile={isMobile}
      fontSize={buttonFont}
      onSend={() => sendTagged()}
      onWords={(words) => replaceWords(words)}
    />
  );

  // While the card waits for the agent's edit, this banner on top says so,
  // with the Undo of a rewrite and the rule stage's Don't save, and the rest
  // of the card is frozen (greyed and inert). A stalled wait says the update
  // has not come, and the card is unfrozen (updateWait). While an action
  // runs (and no wait), the banner only says Updating (task 30e1bf46).
  const stalled = wait === "stalled";
  // The banner's Undo: a rewrite's, or a held answer's to the rule stage.
  const bannerUndoButton = {
    ...secondaryButton,
    color: "var(--accent-text)",
    border: "1px solid var(--accent-text)",
    fontWeight: 600,
  } as const;
  const actionBanner = wait === "none" && actionRunning;
  const updateBanner = (wait !== "none" || actionRunning) && (
    <div
      ref={setBannerEl}
      role="status"
      data-ask-updating=""
      {...(actionBanner
        ? { "data-ask-action-running": "" }
        : answered
          ? { "data-ask-rule-pending": "" }
          : { "data-ask-simplify-pending": "" })}
      {...(stalled ? { "data-ask-update-stalled": "" } : {})}
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 10,
        marginBottom: 7,
        padding: isMobile ? "8px 10px" : "6px 10px",
        borderRadius: 8,
        border: `1px solid ${stalled ? "var(--orange)" : "var(--accent-text)"}`,
        background: stalled ? "var(--orange-bg)" : "var(--accent-bg)",
      }}
    >
      <div
        style={{
          flex: "1 1 auto",
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
      >
        <span
          style={{ color: "var(--text-primary)", fontSize, fontWeight: 700 }}
        >
          {t(stalled ? "asks.update.stalled" : "asks.update.updating")}
        </span>
        {!actionBanner && (
          <span style={{ color: "var(--text-dim)", fontSize }}>
            {t(
              stalled
                ? "asks.update.stalledDetail"
                : !rewriting
                  ? "asks.rule.writing"
                  : ruleStage
                    ? "asks.rule.changing"
                    : "asks.simplifyPending",
            )}
          </span>
        )}
      </div>
      {rewriting && (
        <button
          type="button"
          data-ask-simplify-undo=""
          disabled={undoingSimplify}
          onClick={() => void undoSimplify()}
          style={bannerUndoButton}
        >
          {t("asks.undo")}
        </button>
      )}
      {!actionBanner && held?.toRule && (
        <button
          type="button"
          data-ask-undo=""
          onClick={undo}
          style={bannerUndoButton}
        >
          {t("asks.undo")}
        </button>
      )}
      {!actionBanner && ruleStage && declineButton}
    </div>
  );

  // Id, priority and age float at the right of the first line, and the text
  // flows under them. Above the office and member lines when the card has
  // them, else in the prompt. On mobile the id goes under priority and age.
  const metaAtTop = !!(entry.office || entry.app || entry.member || sharedLine);
  const meta = (
    <div
      data-ask-meta=""
      style={{
        float: "right",
        marginLeft: 8,
        display: "flex",
        flexDirection: isMobile ? "column" : "row",
        alignItems: isMobile ? "flex-end" : "flex-start",
        gap: isMobile ? 0 : 8,
      }}
    >
      {!isMobile && (
        <AskIdChip
          id={entry.id}
          isMobile={isMobile}
          lineHeight={`${fontSize * 1.5}px`}
        />
      )}
      <div style={{ display: "flex", gap: 8 }}>
        {entry.priority && (
          // A select drawn as the chip: a click opens the platform's list.
          <select
            data-ask-priority={pickedPriority ?? entry.priority}
            aria-label={t("tasks.field.priority")}
            value={pickedPriority ?? entry.priority}
            onChange={(e) => void pickPriority(e.target.value as TaskPriority)}
            style={{
              appearance: "none",
              background: "transparent",
              border: "none",
              padding: 0,
              margin: 0,
              cursor: "pointer",
              fontFamily: "inherit",
              color: PRIORITY_COLORS[pickedPriority ?? entry.priority],
              fontSize: isMobile ? 11 : 10,
              fontWeight: 700,
              lineHeight: `${fontSize * 1.5}px`,
            }}
          >
            {(Object.keys(PRIORITY_ORDER) as TaskPriority[]).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
        <span
          style={{
            color: "var(--text-ghost)",
            fontSize: isMobile ? 12 : 11,
            lineHeight: `${fontSize * 1.5}px`,
          }}
        >
          {age}
        </span>
      </div>
      {isMobile && <AskIdChip id={entry.id} isMobile={isMobile} />}
    </div>
  );

  return (
    <div ref={setCardEl} data-ask={entry.id} style={cardBox}>
      {updateBanner}
      {cite && cardEl && citeMode && (
        <AskCitePill
          card={cardEl}
          cite={cite}
          mode={citeMode}
          onCite={() => handleCite(cite.text)}
          clearCite={clearCite}
        />
      )}
      {/* The frozen part (updateBanner); the same element at every stage, so
          nothing in it remounts when the wait starts or ends. */}
      <div
        {...(frozen ? { "data-ask-frozen": "" } : {})}
        inert={frozen}
        style={frozen ? { opacity: 0.45, filter: "grayscale(1)" } : undefined}
      >
        <div>
          {metaAtTop && meta}
          {entry.office && (
            <div
              data-ask-office=""
              style={{
                color: "var(--text-ghost)",
                fontSize: isMobile ? 12 : 11,
                lineHeight: 1.5,
                overflowWrap: "break-word",
              }}
            >
              {t("asks.fromOffice", { name: entry.office.name })}
            </div>
          )}
          {entry.app && (
            <div
              data-ask-app=""
              style={{
                color: "var(--text-ghost)",
                fontSize: isMobile ? 12 : 11,
                lineHeight: 1.5,
                overflowWrap: "break-word",
              }}
            >
              {rich("asks.fromApp", { app: <Data>{entry.app.name}</Data> })}
            </div>
          )}
          {entry.member && (
            <div
              data-ask-for=""
              style={{
                color: "var(--text-ghost)",
                fontSize: isMobile ? 12 : 11,
                lineHeight: 1.5,
                overflowWrap: "break-word",
              }}
            >
              {rich("asks.forMember", {
                member:
                  (entry.members?.length ?? 0) > 1 ? (
                    names(entry.members ?? [])
                  ) : (
                    <Data>{entry.member}</Data>
                  ),
              })}
            </div>
          )}
          {sharedLine && (
            <div
              data-ask-members=""
              style={{
                color: "var(--text-ghost)",
                fontSize: isMobile ? 12 : 11,
                lineHeight: 1.5,
                overflowWrap: "break-word",
              }}
            >
              {sharedLine}
            </div>
          )}
          <div
            ref={promptRef}
            data-ask-prompt=""
            {...noTranslate()}
            style={{
              color: "var(--text-primary)",
              fontSize,
              lineHeight: 1.5,
              overflowWrap: "break-word",
              // Starts under the meta when it floats above, over the office
              // and member lines, so the prompt keeps its full width.
              clear: "right",
              ...(expanded
                ? {}
                : {
                    display: "-webkit-box",
                    WebkitLineClamp: promptLines,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }),
            }}
          >
            {/* One block, so the meta floats in the text and the clamp still
                counts its lines. */}
            <div>
              {!metaAtTop && meta}
              <AskPrompt
                content={entry.prompt}
                files={entry.readFiles}
                srcFor={askFileSrc(entry)}
                isMobile={isMobile}
                draftApp={entry.messaging?.app}
              />
            </div>
          </div>
          {(clamped || expanded) && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                marginTop: 2,
                color: "var(--accent-text)",
                fontSize: isMobile ? 12 : 11,
                cursor: "pointer",
              }}
            >
              {expanded
                ? t("cards.toolResult.showLess")
                : t("cards.toolResult.showMore")}
            </button>
          )}
          {((link && linkLabel !== null && openLink) ||
            outside ||
            entry.originalPrompt !== undefined) && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "baseline",
                columnGap: 14,
                marginTop: 2,
              }}
            >
              {link && linkLabel !== null && openLink && (
                <button
                  type="button"
                  data-ask-office-link={entry.link}
                  onClick={() => openLink(link)}
                  style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    color: "var(--accent-text)",
                    fontSize: isMobile ? 13 : 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {"askId" in link && link.askId
                    ? t("asks.openAsk", { id: link.askId })
                    : t("asks.openLink", { page: linkLabel })}
                </button>
              )}
              {outside && (
                <OutsideLinkButton link={entry.link} isMobile={isMobile} />
              )}
              {entry.originalPrompt !== undefined && (
                <button
                  type="button"
                  data-ask-show-original=""
                  onClick={() => setShowOriginal((v) => !v)}
                  style={linkButton}
                >
                  {showOriginal
                    ? t("asks.hideOriginal")
                    : t("asks.showOriginal")}
                </button>
              )}
            </div>
          )}
          {showOriginal && entry.originalPrompt !== undefined && (
            <div
              data-ask-original=""
              {...noTranslate()}
              style={{
                marginTop: 4,
                paddingLeft: 8,
                borderLeft: "2px solid var(--border-light)",
                color: "var(--text-dim)",
                fontSize,
                lineHeight: 1.5,
                overflowWrap: "break-word",
              }}
            >
              <AskPrompt
                content={entry.originalPrompt}
                files={entry.readFiles}
                srcFor={askFileSrc(entry)}
                isMobile={isMobile}
                draftApp={entry.messaging?.app}
              />
            </div>
          )}
        </div>
        {stepView && (
          <AskStepBlock askId={entry.id} view={stepView} isMobile={isMobile} />
        )}
        {!answered && entry.step && isActionStep(entry.step) && (
          <AskActionBlock
            askId={entry.id}
            askingAgentId={entry.agentId}
            memberUserId={entry.memberUserId}
            step={entry.step}
            isMobile={isMobile}
            onRunning={setActionRunning}
          />
        )}
        {entry.signInLinkRenewal && (
          <AskRenewLinkBlock
            tokenPrefix={entry.signInLinkRenewal.tokenPrefix}
            isMobile={isMobile}
          />
        )}
        {entry.unknownEmailCard && (
          <UnknownEmailAddressLine
            address={unknownEmailAddress}
            isMobile={isMobile}
          />
        )}
        <AskAffordances
          entry={entry}
          isMobile={isMobile}
          onFocusAgent={onFocusAgent}
        />
        {entry.page && (
          <AskPageLine
            page={entry.page}
            acking={acking}
            onAck={() => void ackPage()}
            isMobile={isMobile}
            fontSize={fontSize}
            buttonStyle={secondaryButton}
          />
        )}
        {ruleSection}
        {!hideAnswer &&
          !noAgent &&
          entry.options &&
          entry.options.length > 0 && (
            <div
              data-ask-options=""
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                marginTop: 7,
              }}
            >
              {entry.options.map((option, i) => {
                const recommended = option === entry.recommended;
                // Options come trimmed from the server, and no two are the same.
                // None sends while the automate section is open.
                const sends = !automateOpen && reply.trim() === option;
                const marks = {
                  "data-ask-option": "",
                  ...(sends ? { "data-ask-option-sends": "" } : {}),
                  ...(recommended
                    ? {
                        "data-ask-option-recommended": "",
                        title: t("asks.recommended"),
                      }
                    : {}),
                };
                const style: React.CSSProperties = {
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  maxWidth: "100%",
                  boxSizing: "border-box",
                  padding: recommended ? markedPad : buttonPad,
                  borderRadius: 8,
                  border: "1px solid var(--accent-text)",
                  // The option that sends is the Reply button's colours; the
                  // others take an accent tint.
                  background: sends ? "var(--accent-text)" : "var(--accent-bg)",
                  color: sends ? "var(--bg-base)" : "var(--accent-text)",
                  fontFamily: "var(--font-ui)",
                  fontSize: buttonFont,
                  fontWeight: 600,
                  lineHeight: 1.35,
                  textAlign: "left",
                  overflowWrap: "anywhere",
                };
                return (
                  <button
                    key={i}
                    type="button"
                    {...marks}
                    disabled={answerOff}
                    onClick={() =>
                      sends ? answer("reply", option) : fillOption(option)
                    }
                    style={{ ...style, cursor: "pointer" }}
                  >
                    <span style={{ minWidth: 0 }}>
                      {recommended && <RecommendedStar size={11} />}
                      {/* The agent's words; the recommended mark stays translatable. */}
                      <span {...noTranslate()}>{option}</span>
                    </span>
                    <OptionMark sends={sends} size={12} />
                  </button>
                );
              })}
            </div>
          )}
        {!hideAnswer && tagRow}
        {/* An ask with no agent (task 74e8fc07): nobody reads a reply, so it
          has only Dismiss (and an unknown-email card's Add to member and
          Create member), with Ack above while it rings. The row wraps, so
          Dismiss stays on a phone. */}
        {noAgent ? (
          <div
            style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 7 }}
          >
            {/* An unknown-email card: Add to member, Create member, then
              Dismiss. */}
            {entry.unknownEmailCard && (
              <UnknownEmailAddPicker
                address={unknownEmailAddress}
                style={secondaryButton}
              />
            )}
            {entry.unknownEmailCard && (
              <UnknownEmailCreateButton
                address={unknownEmailAddress}
                style={secondaryButton}
              />
            )}
            {dismissButton}
          </div>
        ) : hideAnswer ? null : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!automateOpen) sendTagged();
            }}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              marginTop: 7,
            }}
          >
            {voice.voiceInput === "openai" ? (
              <VoiceInputAlert dictation={voice.recorded} isMobile={isMobile} />
            ) : (
              voice.error && (
                <div
                  role="alert"
                  style={{
                    color: "var(--red-text)",
                    fontSize: isMobile ? 12 : 11,
                  }}
                >
                  {voice.error}
                </div>
              )
            )}
            {suggestionRow}
            <div style={{ display: "flex", gap: 6, alignItems: "flex-end" }}>
              {/* The field's box: the tag's chip at its start, then the words. */}
              <div
                onClick={(e) => {
                  if (e.target === e.currentTarget) inputRef.current?.focus();
                }}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 6,
                  boxSizing: "border-box",
                  paddingLeft: tag === null ? 0 : 6,
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-light)",
                  borderRadius: 8,
                }}
              >
                {tag !== null && (
                  <span
                    data-ask-tag-chip={tag}
                    style={{
                      flexShrink: 0,
                      // On the first line of the words.
                      marginTop: isMobile ? 7 : 5,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: isMobile ? "2px 4px 2px 8px" : "1px 3px 1px 7px",
                      borderRadius: 5,
                      background: tagHue(tag).text,
                      color: "var(--bg-base)",
                      fontFamily: "var(--font-ui)",
                      fontSize: isMobile ? 13 : 11,
                      fontWeight: 600,
                      lineHeight: isMobile ? "18px" : "14px",
                      whiteSpace: "nowrap",
                      userSelect: "none",
                    }}
                  >
                    {t(TAG_LABEL[tag])}
                    <button
                      type="button"
                      data-ask-tag-chip-remove=""
                      aria-label={t("asks.removeTag")}
                      title={t("asks.removeTag")}
                      disabled={busy}
                      onClick={removeTag}
                      style={{
                        display: "flex",
                        padding: 1,
                        border: "none",
                        background: "none",
                        color: "inherit",
                        cursor: "pointer",
                      }}
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        width={isMobile ? 13 : 11}
                        height={isMobile ? 13 : 11}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={3}
                        strokeLinecap="round"
                      >
                        <path d="M6 6l12 12M18 6L6 18" />
                      </svg>
                    </button>
                  </span>
                )}
                <textarea
                  ref={inputRef}
                  value={reply}
                  rows={1}
                  disabled={busy}
                  data-ask-reply-input=""
                  onChange={(e) => {
                    // Typing ends the Undo line of a replacing tap.
                    setReplaced(null);
                    dispatch({
                      type: "set_ask_draft",
                      askId: entry.id,
                      // Typed words join a running dictation, so its next result
                      // does not write over them.
                      text: voice.reconcileEdit(e.target.value),
                    });
                  }}
                  onFocus={(e) => selectDefault(e.currentTarget)}
                  onPointerDown={(e) => {
                    clickFocuses.current =
                      document.activeElement !== e.currentTarget;
                  }}
                  onClick={(e) => {
                    if (clickFocuses.current) selectDefault(e.currentTarget);
                    clickFocuses.current = false;
                  }}
                  onKeyDown={onReplyKeyDown}
                  aria-label={t("asks.reply")}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    boxSizing: "border-box",
                    padding: isMobile
                      ? `8px 10px 8px ${tag === null ? 10 : 2}px`
                      : `5px 10px 5px ${tag === null ? 10 : 2}px`,
                    background: "transparent",
                    border: "none",
                    borderRadius: 8,
                    color: "var(--text-primary)",
                    fontFamily: "var(--font-ui)",
                    // 16px keeps iOS Safari from zooming into the field.
                    fontSize: isMobile ? 16 : 12,
                    lineHeight: isMobile ? "20px" : "16px",
                    resize: "none",
                    overflowY: "auto",
                    outline: "none",
                  }}
                />
              </div>
              {voice.micShown && (
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={voice.listening}
                  aria-busy={voice.transcribing || undefined}
                  aria-label={t(
                    voice.transcribing
                      ? "voice.mic.transcribing"
                      : "voice.mic.talk",
                  )}
                  title={t(
                    voice.transcribing
                      ? "voice.mic.transcribing"
                      : "voice.mic.talk",
                  )}
                  onClick={voice.toggle}
                  style={{
                    flexShrink: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: isMobile ? 38 : 28,
                    height: isMobile ? 38 : 28,
                    padding: 0,
                    borderRadius: 8,
                    border: voice.listening
                      ? "1px solid var(--red)"
                      : "1px solid var(--border-light)",
                    background: voice.listening
                      ? "rgba(255,50,50,0.15)"
                      : "var(--bg-input)",
                    color: voice.listening
                      ? "var(--red-text)"
                      : "var(--text-muted)",
                    cursor: voice.transcribing ? "progress" : "pointer",
                    opacity: voice.transcribing ? 0.6 : 1,
                    animation: voice.listening
                      ? "mic-pulse 1.5s ease-in-out infinite"
                      : "none",
                  }}
                >
                  <MicIcon />
                </button>
              )}
            </div>
            {replacedShown && (
              <ReplacedLine
                disabled={busy}
                isMobile={isMobile}
                onUndo={undoReplace}
              />
            )}
            {/* A draft closes on a rewrite, so it shows no hint. */}
            {tag === "rewrite" && !entry.messaging && (
              <div
                data-ask-rewrite-hint=""
                style={{
                  color: "var(--text-dim)",
                  fontSize: isMobile ? 12 : 11,
                }}
              >
                {t("asks.rewriteHint")}
              </div>
            )}
            {replyButtons}
            {ruleBlock}
          </form>
        )}
        {/* "... and automate" (task 33891b5b): under the bottom row, with
          its own box and the one send while open. */}
        {automateOpen && (
          <div
            data-ask-automate=""
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              marginTop: 8,
              paddingTop: 8,
              borderTop: "1px dashed var(--border-light)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: "var(--text-dim)",
                  fontSize: isMobile ? 12 : 11,
                  fontWeight: 700,
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                }}
              >
                {t("asks.automate.title")}
              </span>
              <NoticeCloseButton
                type="button"
                data-ask-automate-close=""
                aria-label={t("asks.automate.close")}
                title={t("asks.automate.close")}
                onClick={() => {
                  pendingAutomateFocus.current = "opener";
                  setAutomate(false);
                }}
              />
            </div>
            <div
              style={{
                color: "var(--text-dim)",
                fontSize: isMobile ? 13 : 12,
                lineHeight: 1.45,
                whiteSpace: "pre-line",
              }}
            >
              {t("asks.automate.guide")}
            </div>
            <textarea
              ref={automateBoxRef}
              value={automateWords}
              rows={2}
              disabled={busy}
              data-ask-automate-input=""
              aria-label={t("asks.automate.box")}
              onChange={(e) => setAutomate(true, e.target.value)}
              onKeyDown={onAutomateKeyDown}
              style={{
                width: "100%",
                boxSizing: "border-box",
                padding: isMobile ? "8px 10px" : "5px 10px",
                background: "var(--bg-input)",
                border: "1px solid var(--border-light)",
                borderRadius: 8,
                color: "var(--text-primary)",
                fontFamily: "var(--font-ui)",
                fontSize,
                lineHeight: 1.5,
                resize: "vertical",
              }}
            />
            <div>
              <button
                type="button"
                data-ask-automate-send={sendKind}
                disabled={automateSendOff}
                onClick={() => sendTagged(reply, automateWords)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: buttonPad,
                  borderRadius: 8,
                  border: "none",
                  background: "var(--accent-text)",
                  color: "var(--bg-base)",
                  fontSize: buttonFont,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {t(AUTOMATE_LABEL[sendKind])}
                <OptionMark sends size={12} />
              </button>
            </div>
          </div>
        )}
      </div>
      {failure && (
        <div
          role="alert"
          style={{
            marginTop: 6,
            color: "var(--red-text)",
            fontSize: isMobile ? 12 : 11,
          }}
        >
          {error?.code === "messaging_sent_not_told"
            ? failure
            : rich("asks.answerFailed", { error: sendFailureNode(failure) })}
        </div>
      )}
    </div>
  );
}
