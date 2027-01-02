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
// words after it (task 6439c0f5). An option or a suggestion that erases the
// member's own words shows a line with Undo (task 9d79a544), and Ctrl+Z in
// the field undoes the tap too (ask-field-edit.ts). The
// agent can recommend a tag with words (recommendedTag): an untouched card
// starts with it, so Enter sends it. Rewrite asks the agent to rewrite the
// ask as the field says: the ask stays open, and until the agent changes it
// the options and the reply area go, and an "Updating" banner on top, with
// Undo, which withdraws the request, freezes the rest of the card
// (updateWait in ask-update-wait.ts: a rewrite that never lands); then the
// card keeps the first prompt behind "Show original". An ask with options has a button for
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
// page. An answer that got no connection brings the ask back everywhere: the
// card keeps its words, locked, and says that it waits, while
// ui/ask-answer-send.ts sends it again. A send that fails brings the ask back
// too, with the error (askErrors, kept in the store so it outlives this card),
// and after no connection with Try again.
//
// Another member's ask, shown to an office owner on the Inbox, names the
// member it is for; the owner answers it as their own.
//
// Selecting text in the prompt shows the chat's Cite pill where the chat has
// one (task ad4b51ac): it puts the selection into the agent's chat draft as a
// cite block, as Discuss in chat does (AskCitePill; task d9a347a6).
//
// A draft whose app asks a question before it sends (messaging.question:
// Gmail's) shows it under the prompt ([data-ask-question]), as plain text in
// the app's own words. Its choices are the ask's options. A reply on a Gmail
// draft has no Undo time: the card stays locked in its place until the office
// answers, as the answer can be that question.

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
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "../api.ts";
import { errorText, reasonText } from "../error-text.ts";
import {
  isAskAnswerSending,
  sendAskAnswer,
  type AskAnswerTry,
} from "../ask-answer-send.ts";
import { randomId } from "../random-id.ts";
import { sendFailureNode } from "../send-failure-node.tsx";
import { useAsksClosedHere } from "../ask-closed.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { getDevice } from "../device-settings.ts";
import { timeSince } from "../../shared/i18n/time.ts";
import { GMAIL_APP } from "../../shared/gmail.ts";
import {
  ASK_TAGS,
  automateOffered,
  isActionStep,
  type AskMemberWire,
  type AskRuleSave,
  type AskTag,
  type TaskPriority,
} from "../../shared/types.ts";
import type {
  AskSetPriorityReq,
  AskSimplifyReq,
} from "../../shared/contract-shapes.ts";
import { AskQuestion, promptBesideQuestion } from "./AskQuestion.tsx";
import { AskPrompt } from "./AskPrompt.tsx";
import { noTranslate } from "../no-translate.ts";
import { Data } from "../components/Data.tsx";
import { RecommendedStar } from "./recommended-star.tsx";
import { SudoAskCard } from "./SudoAskCard.tsx";
import { ComputerAskCard } from "./ComputerAskCard.tsx";
import { SecretAskCard } from "./SecretAskCard.tsx";
import { askLinkFor, outsideLinkFor } from "../../shared/office-links.ts";
import { OutsideLinkButton } from "./OutsideLink.tsx";
import { OfficeLinkOpener, officeLinkLabel } from "../office-link.tsx";
import { AskAboutButton } from "./AskAboutButton.tsx";
import { AskActionBlock } from "./AskActionBlock.tsx";
import { AskRenewLinkBlock } from "./AskRenewLinkBlock.tsx";
import { CompanyPausedList } from "../components/CompanyPausedList.tsx";
import { CompanyWaitingList } from "../components/CompanyWaitingList.tsx";
import {
  UnknownEmailAddPicker,
  UnknownEmailAddressLine,
  UnknownEmailCreateButton,
  useUnknownEmailAddress,
} from "./AskUnknownEmailBlock.tsx";
import { AskStepBlock, useStepView } from "./AskStepBlock.tsx";
import { AskIdChip } from "./AskIdChip.tsx";
import { AskAckButton, AskPageLine } from "./AskPageLine.tsx";
import { PRIORITY_COLORS, PRIORITY_ORDER } from "../task-priority.ts";
import { fitComposer, placeComposerCaret } from "../composer-height.ts";
import { citationBlock, insertCite } from "./cite.ts";
import { AskCitePill } from "./AskCitePill.tsx";
import { citeModeHere } from "./cite-mode.ts";
import { useSelectionCite } from "./useSelectionCite.ts";
import { takesMessage, useAgentWrite } from "../hooks/useCan.ts";
import { isTouchPrimary } from "../touch-primary.ts";
import { filledSecondaryBtn } from "../components/dialog-styles.ts";
import { NoticeCloseButton } from "../components/NoticeCloseButton.tsx";
import { useComposerVoice } from "../hooks/useComposerVoice.ts";
import { MicIcon } from "../components/MicIcon.tsx";
import { BuiltInMicLine } from "./BuiltInMicLine.tsx";
import { VoiceInputAlert } from "./VoiceInputAlert.tsx";
import {
  TAG_LABEL,
  tagHue,
  tagLook,
  hasSuggestions,
  AUTOMATE_LABEL,
  AUTOMATE_FADED,
  ReplacedLine,
  OptionMark,
  AskSuggestions,
} from "./AskTags.tsx";
import { askFileSrc, AskAffordances } from "./AskAffordances.tsx";
import {
  afterReplacingTap,
  sentAnswerOf,
  tabToReplyField,
  replyDefault,
} from "./ask-answer.ts";
import type { AnswerKind, HeldAnswer } from "./ask-answer.ts";
import {
  createFieldSteps,
  focusIsFree,
  insertAsEdit,
  type FieldState,
  type UndoLine,
} from "./ask-field-edit.ts";
import {
  UPDATE_STALL_MS,
  updateWait,
  armBannerFor,
  takeBannerArm,
} from "./ask-update-wait.ts";

const PROMPT_LINES = 3;

// Where a held answer's Undo line goes: a toast over the list, or, with no
// host, the card's own place.
export const AskUndoHost = createContext<HTMLElement | null>(null);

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
    answeredAsks,
    answeringAsks,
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
  const untouchedText = (under: AskTag) =>
    under === recommendedTag ? (entry.recommendedText ?? "") : "";
  const fallback =
    untouched && tag !== null
      ? untouchedText(tag)
      : replyDefault(entry, t("asks.replyDefault"));
  const reply = draft ?? fallback;
  // The field and tag before a tap replaced the member's words, and what the
  // taps left (replaceWords).
  const [replaced, setReplaced] = useState<UndoLine | null>(null);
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
  // closes it: Change rule when the card offers a rule, else "... and
  // automate", which is disabled while the section is open.
  const automateBoxRef = useRef<HTMLTextAreaElement>(null);
  const automateOpenerRef = useRef<HTMLButtonElement>(null);
  const ruleChangeRef = useRef<HTMLButtonElement>(null);
  const pendingAutomateFocus = useRef<"box" | "opener" | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The card as state, not a ref: the Cite pill reads its box while it
  // renders.
  const [cardEl, setCardEl] = useState<HTMLDivElement | null>(null);
  // The field's writes from code, next to the browser's undo history: the
  // steps, the write that runs now, and the field and the words the steps
  // belong to.
  const [steps] = useState(createFieldSteps);
  const ownWrite = useRef<{ store: () => void; stored: boolean } | null>(null);
  const stepsField = useRef<HTMLTextAreaElement | null>(null);
  const shownByInput = useRef<string | null>(null);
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
  // The answer got no connection and goes out again by itself: the card keeps
  // the words, locked.
  const waiting = answeredAsks.get(entry.id) === "waiting";
  // The held answer: the ref for the timer and the page events, the state to
  // draw the line.
  const heldRef = useRef<HeldAnswer | null>(null);
  const [held, setHeld] = useState<HeldAnswer | null>(null);
  const heldLineRef = useRef<HTMLDivElement>(null);
  // This tab's answer to the ask is on its way or waits, from any card.
  const busy = held === null && answeringAsks.has(entry.id);
  // One answer at a time: a second submit in the same frame still sees busy
  // false.
  const hasAnswered = () =>
    heldRef.current !== null || isAskAnswerSending(entry.id);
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
  // The refusal of a rewrite's Undo, and the original prompt shown.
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
  // Beside a messaging app's question the prompt can be short, and then it is
  // never cut. `expanded` waits for the whole prompt to come back.
  const shownPrompt = promptBesideQuestion(entry);
  const short = shownPrompt !== entry.prompt;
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
  const stepView = useStepView(entry);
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
      if (hasAnswered() || text === draft) return;
      steps.edited();
      editField(
        text,
        () => {
          setReplaced(null);
          dispatch({ type: "set_ask_draft", askId: entry.id, text });
        },
        { tail: true, focusBack: true },
      );
    },
    send: ({ text }) => {
      if (hasAnswered() || automateOpen || (tag === null && text.trim() === ""))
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
    voice.path === "recorded" && (voice.listening || voice.transcribing);
  const answerOff = busy || voiceHolds;

  // Every write of the field from code goes through here (task 52f6fb79).
  // `store` puts the words in the store. As an edit of the browser it runs in
  // the field's input event (onReplyChange), so React finds the words it
  // draws and never sets the value, which would break the undo history. The
  // write needs the focus: on a touch screen, where the focus opens the
  // keyboard, only a field that has it is edited, and the Undo line is the
  // way back. Returns whether the browser took the edit.
  function editField(
    text: string,
    store: () => void,
    opts?: { tail: true; focusBack: true },
  ): boolean {
    const el = inputRef.current;
    const mayEdit =
      el !== null &&
      el.value !== text &&
      (document.activeElement === el ||
        (!touchPrimary && (!opts?.focusBack || focusIsFree(cardEl))));
    const write = { store, stored: false };
    ownWrite.current = write;
    const edited = mayEdit && insertAsEdit(el, text, opts);
    ownWrite.current = null;
    if (!write.stored) store();
    return edited;
  }

  const fieldState = (): FieldState => ({
    draft,
    tag: storedTag,
    text: reply,
    line: replacedShown ? replaced : null,
  });
  function storeField(next: FieldState) {
    setReplaced(next.line);
    dispatch({
      type: "set_ask_draft",
      askId: entry.id,
      text: next.draft ?? null,
    });
    dispatch({ type: "set_ask_tag", askId: entry.id, tag: next.tag });
  }

  // A tap that puts other words in the field: one step for Ctrl+Z.
  function putField(next: FieldState) {
    const from = fieldState();
    voice.restartFrom(next.draft ?? "");
    if (editField(next.text, () => storeField(next))) steps.push(from, next);
    if (!touchPrimary) pendingFocus.current = true;
  }

  // An option or a suggestion puts its words in place of the field's. When
  // that erases the member's own words (not an option they tapped), a line
  // under the field offers Undo, which brings back the words and the tag from
  // before the first such tap. It shows while the field still holds what the
  // taps left.
  function replaceWords(text: string, nextTag: AskTag | null) {
    const erases =
      draft !== undefined &&
      draft.trim() !== "" &&
      draft !== text &&
      !entry.options?.includes(draft);
    putField({
      draft: text,
      tag: nextTag,
      text,
      line: afterReplacingTap(
        replacedShown ? replaced : null,
        erases,
        { draft: draft ?? "", tag: storedTag },
        { text, tag: nextTag },
      ),
    });
  }

  // A tag tap puts the tag on and writes no draft, so an untouched field
  // stays untouched and shows the tag's fallback (task 52ebeb9a). It erases
  // none of the member's words, so it ends the Undo line.
  function applyTag(name: AskTag) {
    if (untouched) {
      putField({
        draft: undefined,
        tag: name,
        text: untouchedText(name),
        line: null,
      });
      return;
    }
    setReplaced(null);
    dispatch({ type: "set_ask_tag", askId: entry.id, tag: name });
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
    const { draft: text, tag: before } = replaced.before;
    putField({ draft: text, tag: before, text, line: null });
  }

  function onReplyChange(e: ChangeEvent<HTMLTextAreaElement>) {
    const text = e.target.value;
    shownByInput.current = text;
    if (ownWrite.current) {
      ownWrite.current.stored = true;
      ownWrite.current.store();
      return;
    }
    const { inputType } = e.nativeEvent as InputEvent;
    const crossed = steps.cross(inputType, fieldState(), text);
    if (crossed) {
      voice.restartFrom(crossed.draft ?? "");
      storeField(crossed);
      // The browser selects the words it brings back, so the next key would
      // erase them: the caret goes to their end.
      if (document.activeElement === e.target) pendingFocus.current = true;
      return;
    }
    if (inputType !== "historyUndo" && inputType !== "historyRedo")
      steps.edited();
    // Typing ends the Undo line of a replacing tap.
    setReplaced(null);
    dispatch({
      type: "set_ask_draft",
      askId: entry.id,
      // Typed words join a running dictation, so its next result does not
      // write over them.
      text: voice.reconcileEdit(text),
    });
  }

  // Words that came through no input event were set from code, and a new
  // field has no history: either way the steps no longer match the browser's.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el !== stepsField.current || reply !== shownByInput.current)
      steps.clear();
    stepsField.current = el;
    shownByInput.current = reply;
  });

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
      : (ruleChangeRef.current ?? automateOpenerRef.current)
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
  }, [shownPrompt, expanded, promptLines]);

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
  // from the tap, whichever card draws the ask. Not while the answer waits
  // for the connection: it is not sent yet.
  const sentAnswer =
    entry.automateRequest?.answer ??
    (waiting ? undefined : askSentAnswers.get(entry.id));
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
  // Not under Rewrite. Its block hides while the automate section is open;
  // Change rule opens that section, so the card draws no opener for it.
  const ruleOffer = entry.automateRule;
  const ruleOffered =
    automateShown &&
    tag !== "rewrite" &&
    ruleOffer !== undefined &&
    entry.automateText !== undefined &&
    ruleOffer.savers.some((name) => name.toLowerCase() === viewer);
  const ruleShown = ruleOffered && !automateOpen;

  // Cite (task ad4b51ac): a selection inside the prompt shows the chat's
  // Cite pill (AskCitePill). It puts the selection into the agent's chat
  // draft, not the reply field, as Discuss in chat does: a member cites a
  // part they still have questions about (Nil, 2026-11-14; task d9a347a6).
  // Off where the chat has no Cite (citeMode), and where the agent takes no
  // message of this member.
  const citeMode = useMemo(() => citeModeHere(), []);
  const canSend = takesMessage(useAgentWrite(entry.agentId));
  const citeEnabled =
    citeMode !== null && canSend && !noAgent && !rewriting && !held && !busy;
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

  // Sends the kept answer that got no connection again: the same try, so the
  // office takes it once if it did arrive.
  function tryAgain(retry: AskAnswerTry) {
    if (hasAnswered()) return;
    dispatch({ type: "ask_answer_started", id: entry.id });
    if (retry.staysOpen && retry.kind !== "rewrite")
      dispatch({
        type: "ask_sent_answer",
        id: entry.id,
        answer: sentAnswerOf(retry.kind, retry.body.text ?? null),
      });
    void sendAskAnswer(dispatch, retry);
  }

  // `text` is a reply other than the field's, as the option a tap sends.
  // While a clip records or transcribes, the card does not answer:
  // the spoken words are not in the field yet.
  function answer(kind: AnswerKind, text: string = reply) {
    if (voiceHolds) return;
    commit(kind, text);
  }

  // The field with its tag: the answer the send button names. Not while a
  // clip records or transcribes, as answer.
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
    if (hasAnswered()) return;
    if (kind === "reply" && text.trim() === "") return;
    // The browser recognizer stops and drops its pending words, which would
    // otherwise land on the answered card.
    voice.stop(true);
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
    // The try's id: the page can send it again when it got no connection, and
    // the server takes it once (task c7fadbcf).
    const sentWith = {
      ...(device ? { device } : {}),
      ...withAutomate,
      updatedAt: entry.updatedAt,
      clientMessageId: randomId(),
    };
    const toRule = toRuleStage(automate);
    const answer: AskAnswerTry = {
      askId: entry.id,
      agentId: entry.agentId,
      kind,
      body:
        kind === "reply"
          ? { text, ...sentWith }
          : { ...(reason !== null ? { text: reason } : {}), ...sentWith },
      staysOpen: toRule,
    };
    // To the rule stage the card goes straight to its frozen look and stays
    // in place; the banner is scrolled into view as it mounts.
    if (toRule) {
      dispatch({
        type: "ask_sent_answer",
        id: entry.id,
        answer: sentAnswerOf(kind, kind === "reply" ? text : reason),
      });
      armBanner();
    }
    // A Gmail draft's answer goes at once, and its card stays in its place:
    // the answer can be Google's question, and that is for the same card.
    if (
      undoMs === undefined ||
      (kind === "reply" && entry.messaging?.app === GMAIL_APP)
    ) {
      void sendAskAnswer(dispatch, answer);
      return;
    }
    const pending: HeldAnswer = {
      kind,
      shown: kind === "reply" ? text : reason,
      toRule,
      answer,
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
  // a messaging contact closes instead, and its card goes: the agent drafts
  // again. True once the agent has the request.
  async function rewrite(text: string, automate?: string): Promise<boolean> {
    if (hasAnswered()) return false;
    setReplaced(null);
    setSimplifyError(null);
    voice.stop(true);
    dispatch({ type: "ask_answer_started", id: entry.id });
    const device = getDevice() || undefined;
    const sent = await sendAskAnswer(dispatch, {
      askId: entry.id,
      agentId: entry.agentId,
      kind: "rewrite",
      body: {
        ...(text.trim() !== "" ? { text } : {}),
        ...(device ? { device } : {}),
        ...(automate !== undefined ? { automate } : {}),
        updatedAt: entry.updatedAt,
        clientMessageId: randomId(),
      },
      staysOpen: !entry.messaging,
    });
    if (sent && !entry.messaging) armBanner();
    return sent;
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
      setAckError(errorText(t, err));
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
      setPriorityError(errorText(t, err));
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
      setSimplifyError(errorText(t, err));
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
    void sendAskAnswer(dispatch, pending.answer, { keepalive });
  }

  function undo() {
    const pending = heldRef.current;
    if (!pending) return;
    heldRef.current = null;
    clearTimeout(pending.timer);
    if (!touchPrimary) pendingFocus.current = true;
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
  // An answer's refusal, else a rewrite request's, else an ack's, else a
  // priority pick's. A Send that
  // went out while its agent could not be told shows the server's words
  // alone: the "Not sent" frame would contradict them (task 8f46c893).
  const failure = error
    ? reasonText(t, error)
    : (simplifyError ?? ackError ?? priorityError);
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
  // Under an agent's prompt; in the one button row of an ask with no agent.
  const hasLinkButtons =
    (link && linkLabel !== null && openLink) ||
    outside ||
    entry.originalPrompt !== undefined;
  const linkButtons = (
    <>
      {link && linkLabel !== null && openLink && (
        <button
          type="button"
          data-ask-office-link={entry.link}
          onClick={() => openLink(link)}
          style={secondaryButton}
        >
          {"askId" in link && link.askId
            ? t("asks.openAsk", { id: link.askId })
            : t("asks.openLink", { page: linkLabel })}
        </button>
      )}
      {outside && (
        <OutsideLinkButton link={entry.link} style={secondaryButton} />
      )}
      {entry.originalPrompt !== undefined && (
        <button
          type="button"
          data-ask-show-original=""
          onClick={() => setShowOriginal((v) => !v)}
          style={secondaryButton}
        >
          {showOriginal ? t("asks.hideOriginal") : t("asks.showOriginal")}
        </button>
      )}
    </>
  );
  const ackButton = entry.page?.state === "ringing" && (
    <AskAckButton
      acking={acking}
      onAck={() => void ackPage()}
      style={secondaryButton}
    />
  );
  // An ask with no agent: Dismiss is its one answer, with no words.
  const dismissButton = (
    <button
      type="button"
      data-ask-dismiss=""
      disabled={answerOff}
      onClick={() => answer("dismiss", "")}
      style={{ ...secondaryButton, ...tagLook("dismiss") }}
    >
      {t("asks.dismiss")}
    </button>
  );
  // The answer the send button names: Reply, or the tag on the field.
  const sendKind = tag ?? "reply";
  // The automate send: the card's answer, as the send button's rule.
  const automateSendOff = answerOff || (tag === null && reply.trim() === "");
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
      {automateShown && !ruleOffered && (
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
  // The agent's suggested rule (task 4898c572): where the line goes and the
  // line, then the tap that sends the answer and saves it, and Change rule,
  // which opens the automate section with the line in its box.
  const ruleKind: Exclude<AskTag, "rewrite"> | "reply" =
    tag === null || tag === "rewrite" ? "reply" : tag;
  // The owner of the instructions is plain bold text, not a Data chip: the
  // chip's padding leaves a gap before "'s" (Nil, task f80adc3b).
  const ruleOwner = (name: string) => (
    <b
      {...noTranslate()}
      style={{ color: "var(--text-primary)", overflowWrap: "anywhere" }}
    >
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
      <span>{rich("asks.ruleOffer", { where: ruleWhere })}</span>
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
          ref={ruleChangeRef}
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
            disabled={busy}
            data-ask-rule-change-input=""
            placeholder={t("asks.rule.changeBox")}
            aria-label={t("asks.rule.changeBox")}
            onChange={(e) => {
              setRuleWords(e.target.value);
              dispatch({ type: "ask_answer_edited", id: entry.id });
            }}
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
            disabled={busy || ruleWords.trim() === ""}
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
            disabled={answerOff}
            onClick={() => (sends ? sendTagged() : applyTag(name))}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: recommended ? markedPad : buttonPad,
              borderRadius: 8,
              ...tagLook(name),
              // Filled as the options are: the text colour as the fill and
              // the page's ground as the text, readable in every theme.
              ...(sends
                ? { background: tagHue(name).text, color: "var(--bg-base)" }
                : {}),
              fontFamily: "var(--font-ui)",
              fontSize: buttonFont,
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
      isMobile={isMobile}
      fontSize={buttonFont}
      onSend={() => sendTagged()}
      onWords={(words) => replaceWords(words, tag)}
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
              ...(expanded || short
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
                content={shownPrompt}
                files={entry.readFiles}
                srcFor={askFileSrc(entry)}
                isMobile={isMobile}
                draftApp={entry.messaging?.app}
              />
            </div>
          </div>
          {(clamped || expanded) && !short && (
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
          {hasLinkButtons && !noAgent && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                marginTop: 7,
              }}
            >
              {linkButtons}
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
        <AskQuestion messaging={entry.messaging} isMobile={isMobile} />
        {stepView && (
          <AskStepBlock askId={entry.id} view={stepView} isMobile={isMobile} />
        )}
        {!answered && entry.step && isActionStep(entry.step) && (
          <AskActionBlock
            askId={entry.id}
            askingAgentId={entry.agentId}
            memberUserId={entry.memberUserId}
            step={entry.step}
            appOsUser={entry.appOsUser}
            isMobile={isMobile}
            onRunning={setActionRunning}
          />
        )}
        {entry.companyPausedCard && (
          <CompanyPausedList
            isMobile={isMobile}
            loading
            held={entry.companyLines}
          />
        )}
        {entry.companyWaitingCard && (
          <CompanyWaitingList
            isMobile={isMobile}
            loading
            held={entry.companyLines}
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
            isMobile={isMobile}
            fontSize={fontSize}
          >
            {!noAgent && ackButton}
          </AskPageLine>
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
                      sends
                        ? answer("reply", option)
                        : replaceWords(option, null)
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
          has no answer but Dismiss. All its buttons share one row, which wraps
          only when it is full (Nil, task af5e4927). Ack is last: it goes away
          once acked, and no button may move under a second click. */}
        {noAgent ? (
          <div
            style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 7 }}
          >
            {entry.signInLinkRenewal && (
              <AskRenewLinkBlock
                tokenPrefix={entry.signInLinkRenewal.tokenPrefix}
                isMobile={isMobile}
                padding={buttonPad}
              />
            )}
            {linkButtons}
            {/* An unknown-email card: Add to member, Create member. */}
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
            {ackButton}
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
            {voice.path === "recorded" ? (
              <VoiceInputAlert dictation={voice.recorded} isMobile={isMobile} />
            ) : (
              <BuiltInMicLine
                voice={voice}
                isMobile={isMobile}
                marginBottom={0}
              />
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
                  onChange={onReplyChange}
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
              {(voice.micShown || voice.setUp) && (
                <button
                  type="button"
                  disabled={busy}
                  data-mic-setup={voice.setUp ? "" : undefined}
                  aria-pressed={voice.setUp ? undefined : voice.listening}
                  aria-busy={voice.transcribing || undefined}
                  aria-label={t(
                    voice.setUp
                      ? "voice.mic.setUp"
                      : voice.transcribing
                        ? "voice.mic.transcribing"
                        : "voice.mic.talk",
                  )}
                  title={t(
                    voice.setUp
                      ? "voice.mic.setUp"
                      : voice.transcribing
                        ? "voice.mic.transcribing"
                        : "voice.mic.talk",
                  )}
                  onClick={voice.setUp ?? voice.toggle}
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
      {waiting && (
        <div
          role="status"
          data-ask-waiting=""
          style={{
            marginTop: 6,
            color: "var(--text-dim)",
            fontSize: isMobile ? 12 : 11,
          }}
        >
          {t("asks.answerWaits")}
        </div>
      )}
      {/* One line; Try again goes under the text when it does not fit. */}
      {failure && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "6px 10px",
            marginTop: 6,
          }}
        >
          <div
            role="alert"
            style={{
              color: "var(--red-text)",
              fontSize: isMobile ? 12 : 11,
            }}
          >
            {error?.kind === "server" &&
            error.code === "messaging_sent_not_told"
              ? failure
              : rich("asks.answerFailed", { error: sendFailureNode(failure) })}
          </div>
          {error?.kind === "network" && (
            <button
              type="button"
              data-ask-try-again=""
              onClick={() => tryAgain(error.retry)}
              style={{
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
              {t("asks.retry")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
