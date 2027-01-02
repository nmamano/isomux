import type { PageCloseLabel } from "../page-close.tsx";
import { useAgentLog } from "../agent-log.ts";
import { useLoadRest } from "./load-rest.ts";
import { BackRoomStrip } from "./BackRoomStrip.tsx";
import { StatusShape } from "../components/StatusShape.tsx";
import { coalesceCodexDiagnostics } from "../../shared/codex-diagnostics.ts";
import { chatVisibleEntries, chatVisibleQueue } from "./chat-entries.ts";
import { isSendNowKey, sendQueueNow } from "./send-now.ts";
import { offUnless } from "./composer-off.ts";
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  type RefCallback,
} from "react";
import type { AgentInfo, LogEntry, SessionInfo } from "../../shared/types.ts";
import { styleForModel } from "../model-styles.ts";
import { LiveCharacter } from "../office/LiveCharacter.tsx";
import { ghostBodyBottomOffset } from "../office/Ghost.tsx";
import { MiniGhostCluster } from "../office/MiniGhostCluster.tsx";
import { useComposerVoice } from "../hooks/useComposerVoice.ts";
import { apiFetch } from "../api.ts";
import { errorText } from "../error-text.ts";
import type { AgentSettingsSection } from "../components/EditAgentDialog.tsx";
import { sessionResumeLabel } from "../../shared/session-label.ts";
import { useAppState, useDispatch, useFeatures } from "../store.tsx";
import { composerAboveStyle } from "./composer-above.ts";
import { PINNED_BAR_HEIGHT } from "./pinned-message.ts";
import { ChatTranscript, useChatTranscript } from "./ChatTranscript.tsx";
import { citationBlock, insertCite } from "./cite.ts";
import { appendBlockToDraft } from "./draft-append.ts";
import {
  asDraftAttachments,
  type DraftAttachment,
  uploadDraftFiles,
  uploadedOnly,
} from "./draft-attachments.ts";
import { sendAttempt, takeAttempt } from "./outbox.ts";
import { OutboxRows } from "./OutboxRows.tsx";
import { AsksStack, MOBILE_VISIBLE_SHARE } from "./AsksStack.tsx";
import { useSwipeLeftRight } from "../hooks/useSwipeLeftRight.ts";
import { getDevice } from "../device-settings.ts";
import { selectionInside, useChatFollow } from "./use-chat-follow.ts";
import { useSelectionCite } from "./useSelectionCite.ts";
import { CiteSelectionButton } from "./CiteSelectionButton.tsx";
import {
  chatCitePinnedBox,
  JUMP_GAP,
  JUMP_RIGHT,
  JUMP_SIZE,
} from "./chat-cite-box.ts";
import { citeModeHere } from "./cite-mode.ts";
import { CallButton } from "../voice-call/CallButton.tsx";
import { sendAbortDebounced } from "./abort.ts";
import { ChoiceInteractionCard } from "./ChoiceInteractionCard.tsx";
import { QueueChips } from "./QueueChips.tsx";
import {
  DesktopChatHeader,
  PhoneChatHeader,
  useTopicEditor,
} from "./ChatHeader.tsx";
import {
  DesktopSidePanels,
  PhoneSidePanels,
  useSidePanels,
} from "./side-panels.tsx";
import { useChatCopy, useChatNavActions } from "./chat-nav-actions.tsx";
import { PinnedMessageBar, usePinnedMessage } from "./pinned-bar.tsx";
import {
  ComposerMic,
  ComposerNotices,
  SessionSwapIndicator,
  StagedAttachments,
} from "./composer-parts.tsx";
import { TurnFollowUps } from "./turn-follow-ups.tsx";
import { SkillsPopover, type CommandEntry } from "./SkillsPopover.tsx";
import type { TaskMap } from "./task-links.tsx";
import { useI18n } from "../i18n.tsx";
import { COMMAND_DESCRIPTION_KEYS } from "../../shared/i18n/command-keys.ts";
import { keyFrom } from "../../shared/i18n/translate.ts";
import { useInboxNavAction } from "../inbox.ts";
import {
  COMPOSER_MOBILE_FONT_SIZE,
  composerMaxHeight,
  fitComposer,
  placeComposerCaret,
} from "../composer-height.ts";
import { composerToolBtn, tintedFill } from "../components/dialog-styles.ts";
import {
  takesMessage,
  useAgentWrite,
  useCan,
  useHasPack,
} from "../hooks/useCan.ts";
import { isTouchPrimary } from "../touch-primary.ts";
import { useVisibleArea } from "../visible-area.ts";
import {
  closeSessionRead,
  openSessionRead,
  previousSession,
  SessionReadComposer,
  SESSION_READ_LAYER,
  SessionReadView,
  useSessionReadResend,
} from "./previous-conversation.tsx";
import {
  PreviousConversationContext,
  PreviousConversationLink,
} from "./previous-conversation-link.tsx";

// The composer's list when the draft has no attachments.
const NO_ATTACHMENTS: DraftAttachment[] = [];

const PORTRAIT_HEIGHT = 78;

export function LogView({
  agent,
  logs: rawLogs,
  onBack,
  backLabel,
  onEditAgent,
  onOpenTasks,
  onOpenTask,
  onOpenInbox,
  onSwipeLeft,
  onSwipeRight,
  sidebarOpen = false,
  onShowSidebar,
  onGoFront,
}: {
  agent: AgentInfo;
  logs: LogEntry[];
  onBack: () => void;
  // Where Back goes, by name (task 68ead740): App's choice. Absent in
  // fixtures that render the chat without the office: Back names the office.
  backLabel?: PageCloseLabel;
  // Opens the agent's settings, on `section` when given.
  onEditAgent: (section?: AgentSettingsSection) => void;
  onOpenTasks?: () => void;
  onOpenTask?: (id: string) => void;
  // Absent in fixtures that render the chat without the Inbox.
  onOpenInbox?: () => void;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  // The desktop sidebar (ui/components/ChatSidebar.tsx) sits beside the
  // chat: its Office row and room lists take the place of the Back button
  // and the back room strip, and its rows of the header's Tasks and Inbox.
  sidebarOpen?: boolean;
  // Given while the sidebar is collapsed on a desktop: the header's button
  // that shows it again. On a phone: the button after Back that opens the
  // drawer (task 3cced5be).
  onShowSidebar?: () => void;
  // A back agent's strip links to the front of its room. Absent in fixtures
  // that render the chat without the office; the word then reads as text.
  onGoFront?: () => void;
}) {
  // Loads this chat when the server loads chats on open (task 9ebe887d).
  useAgentLog(agent.id);
  const logs = useMemo(
    () => chatVisibleEntries(coalesceCodexDiagnostics(rawLogs)),
    [rawLogs],
  );
  const i18n = useI18n();
  const backName = backLabel ?? {
    text: i18n.t("sidebar.office"),
    noTranslate: false,
  };
  const inboxAction = useInboxNavAction(onOpenInbox, agent.id);
  const liveFollow = useChatFollow();
  const {
    scrollRef,
    following: autoScroll,
    setFollowing: setAutoScroll,
    attach: attachLive,
  } = liveFollow;
  // The scroll of a previous conversation while it is open for reading.
  const readFollow = useChatFollow();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const {
    drafts,
    draftAttachments,
    slashCommands,
    stateChangedAt,
    isMobile,
    connected,
    pendingComposerFocus,
    presences,
    sessionContext,
    interactions,
    providerAccounts,
    tasks,
    agents: allAgents,
    rooms: allRooms,
    sessionsList,
    sessionReads,
    logsOnOpen,
  } = useAppState();
  const portraitTop = PINNED_BAR_HEIGHT + (isMobile ? 2 : 6);
  const portraitBottom = portraitTop + PORTRAIT_HEIGHT;
  const taskMap: TaskMap = useMemo(
    () => new Map(tasks.map((task) => [task.id, task])),
    [tasks],
  );
  const interaction = interactions.find((item) => item.agentId === agent.id);
  // The input device, not viewport `isMobile`, so narrow desktop windows
  // (split-screen) with a hardware keyboard still send on Enter and focus the
  // composer when an agent opens.
  const touchPrimary = useMemo(() => isTouchPrimary(), []);
  const dispatch = useDispatch();
  const officeFeatures = useFeatures();
  // A member with a permission pack has no terminal, and opens files only
  // with the files area.
  const hasPack = useHasPack();
  const canFiles = useCan("files", "read");
  const canChats = useCan("logs", "read");
  const canTasks = useCan("tasks", "read");
  // Each control that writes to the agent is off, or not drawn, where the
  // server refuses it. canSend: the message, a stop and a waiting message taken
  // back. canWrite: the rest too (new files, edits, commands, Send now).
  const write = useAgentWrite(agent.id);
  const canSend = takesMessage(write);
  const canWrite = write === "all";
  const features = useMemo(
    () => ({
      ...officeFeatures,
      terminal: officeFeatures.terminal && !hasPack,
      editor: officeFeatures.editor && canFiles,
    }),
    [officeFeatures, hasPack, canFiles],
  );
  const device = getDevice();
  const savedDraft = drafts.get(agent.id) ?? "";
  // What the composer shows: a draft that cannot be sent stays hidden.
  const input = canSend ? savedDraft : "";
  // The draft itself: what is added to it never replaces a hidden one.
  const inputRef = useRef(savedDraft);
  inputRef.current = savedDraft;
  function setInput(text: string) {
    text = voice.reconcileEdit(text);
    dispatch({ type: "set_draft", agentId: agent.id, text });
  }
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [slashMenuDismissed, setSlashMenuDismissed] = useState(false);
  const topic = useTopicEditor(agent, logs);
  const panels = useSidePanels(agent.id, features);
  const { openInEditor, copyToTerminal } = panels;
  // The refused card's Run (task 0faacc4e); its end comes as a chat entry.
  const runDeniedCommand = useCallback(
    async (toolUseId: string, command: string) => {
      await apiFetch("POST", `/api/agents/${agent.id}/denied-command-runs`, {
        toolUseId,
        command,
      });
    },
    [agent.id],
  );
  const [showAvatar, setShowAvatar] = useState(
    () => localStorage.getItem("isomux-show-avatar") !== "false",
  );
  const modelStyle = styleForModel(agent.modelFamily);
  const toggleAvatar = () =>
    setShowAvatar((prev) => {
      const next = !prev;
      localStorage.setItem("isomux-show-avatar", String(next));
      return next;
    });
  const handleSendRef = useRef<
    (opts?: {
      sendNow?: boolean;
      text?: string;
      keepListening?: boolean;
    }) => boolean
  >(() => false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stagedAttachments =
    (canSend && draftAttachments.get(agent.id)) || NO_ATTACHMENTS;
  const hasUploading = stagedAttachments.some((a) => a.uploading);
  const validAttachments = stagedAttachments.filter((a) => !a.error);
  const [draggingOver, setDraggingOver] = useState(false);
  const [editingLogEntryId, setEditingLogEntryId] = useState<string | null>(
    null,
  );
  // What the agent takes changed while the chat is open.
  const [couldWrite, setCouldWrite] = useState(canWrite);
  if (couldWrite !== canWrite) {
    setCouldWrite(canWrite);
    if (!canWrite) {
      setSkillsOpen(false);
      setEditingLogEntryId(null);
    }
  }
  const [sendError, setSendError] = useState(false);
  // The browser refused to save the last attempt, so it was not sent.
  const [saveError, setSaveError] = useState(false);
  // Why the last edit request was rejected before it reached the server's
  // edit path. Its text is already back in the composer.
  const [editError, setEditError] = useState<string | null>(null);
  // Don't surface the inline error after a reconnect - `connected` flipping
  // back to true is enough signal to the user that their previous send
  // attempt is stale.
  const showSendError = sendError && !connected;
  const dragCounterRef = useRef(0);
  const swipeRef = useSwipeLeftRight(
    onSwipeLeft ?? (() => {}),
    onSwipeRight ?? (() => {}),
    isMobile,
  );
  const messagesRef: RefCallback<HTMLDivElement> = useCallback(
    (node: HTMLDivElement | null) => {
      attachLive(node);
      swipeRef(node);
    },
    // useSwipeLeftRight returns a stable callback (memoized internally), so
    // omitting swipeRef from deps is safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attachLive],
  );

  // Dismiss edit textarea when agent is no longer idle (e.g. another tab sent a message)
  useEffect(() => {
    if (agent.state !== "waiting_for_response" && editingLogEntryId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEditingLogEntryId(null);
    }
    // We only react to agent.state transitions, not to edit start/stop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.state]);

  // On a phone the shell fills the visible area and follows a pan of it, or
  // the area under it shows empty (task c968aa63). --banner-h: the demo's.
  const area = useVisibleArea(!!isMobile);
  // The visible height for the open asks stack's cap.
  const visibleHeight = useMemo(() => {
    if (!area) return null;
    const root = getComputedStyle(document.documentElement);
    const banner = parseFloat(root.getPropertyValue("--banner-h")) || 0;
    return area.height - banner;
  }, [area]);
  // The log goes to its bottom when the visible area gets shorter (the
  // keyboard opens), never on a pan alone.
  const prevAreaHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const h = area?.height ?? null;
    const prev = prevAreaHeight.current;
    prevAreaHeight.current = h;
    if (h === null || prev === null || h >= prev) return;
    if (scrollRef.current)
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    // The parts above the message row just got lower too: a field in them, as
    // an open ask's reply, stays in view for the member who types there.
    const focused = document.activeElement;
    if (focused?.closest("[data-composer-above]"))
      focused.scrollIntoView({ block: "nearest" });
  }, [area?.height, scrollRef]);

  // Build the full popover's command list with localized descriptions.
  const agentCmds = slashCommands.get(agent.id);
  const menuCommands = useMemo(() => {
    const commands: CommandEntry[] = [];
    if (agentCmds) {
      for (const c of agentCmds.commands) {
        // Handle both old string format and new { name, description } format
        const name = typeof c === "string" ? c : c.name;
        // A config command's words come from the catalog, keyed by its name:
        // the wire carries none, because it is broadcast per agent rather than
        // per reader (server/commands.ts). A name the catalog does not know is
        // a backend-reported command and keeps the description it arrived with.
        const key = keyFrom(COMMAND_DESCRIPTION_KEYS, name);
        const desc = key
          ? i18n.t(key)
          : typeof c === "string"
            ? undefined
            : c.description;
        commands.push({
          ...(typeof c === "string" ? { name } : c),
          description: desc,
        });
      }
    }
    return commands;
  }, [agentCmds, i18n]);

  // The slash token is the text between "/" and the first whitespace (space,
  // newline or tab); anything after it is ignored by the filter. Once the
  // token is an exact skill or command name and whitespace follows, the
  // member is typing arguments and the menu stays out of the way.
  const slashToken = input.startsWith("/")
    ? input.slice(1).split(/\s/, 1)[0]
    : null;
  const slashHasArgs = slashToken !== null && /\s/.test(input);
  const slashExact =
    slashToken !== null &&
    ((agentCmds?.skills ?? []).some((s) => s.name === slashToken) ||
      menuCommands.some((c) => c.name === slashToken));
  const slashDraft =
    slashToken !== null && !(slashHasArgs && slashExact) ? slashToken : null;
  const showSlashMenu = canWrite && slashDraft !== null && !slashMenuDismissed;

  // Re-enable auto-scroll when logs are cleared (e.g. /resume, /clear)
  const prevLogsLen = useRef(logs.length);
  useEffect(() => {
    if (logs.length === 0 && prevLogsLen.current > 0) {
      setAutoScroll(true);
    }
    prevLogsLen.current = logs.length;
  }, [logs.length, setAutoScroll]);

  useEffect(() => {
    if (!autoScroll || !scrollRef.current) return;
    const el = scrollRef.current;
    // Defer scroll until after browser layout so scrollHeight is final.
    // Double-rAF ensures content (images, code blocks, etc.) has been measured.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        // Skip if the user has an active selection inside the log - a
        // scrollTop assignment here combined with sibling DOM churn (e.g.
        // the sticky avatar remounting on agent.state change) clears it.
        if (selectionInside(el)) return;
        el.scrollTop = el.scrollHeight;
      });
    });
  }, [logs, autoScroll, agent.state, scrollRef]);

  // Auto-resize textarea and place cursor at end when draft is restored
  useEffect(() => {
    const ta = textareaRef.current;
    if (ta && input) {
      placeComposerCaret(ta, ta.value.length, isMobile, { focus: false });
    }
    // Mount-only - we read `input` at mount and don't re-apply selection on
    // every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The text shown changes as a whole with it, and the height with the text.
  // The reason in the field also wraps where the chat is narrow, and no typing
  // fits the height then: each new width does.
  const fittedFor = useRef(write);
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    const changed = fittedFor.current !== write;
    fittedFor.current = write;
    if (!ta) return;
    const wraps = write === "outside" && !isMobile;
    if (changed || wraps) fitComposer(ta, isMobile);
    if (!wraps || typeof ResizeObserver === "undefined") return;
    let width = ta.clientWidth;
    const observer = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      fitComposer(ta, isMobile);
    });
    observer.observe(ta);
    return () => observer.disconnect();
  }, [write, isMobile]);

  // An ask card's "Discuss in chat" put the ask at the end of the draft and
  // asks for focus with the caret after it. React runs this effect inside the click,
  // and a phone opens the keyboard only for a focus in the tap itself, so no
  // frame is waited for. It runs after the effect above, which on a fresh
  // mount puts the caret at the end. The request is spent in every case, so
  // it never focuses the composer later.
  const composerFocusCaret = pendingComposerFocus.get(agent.id);
  useEffect(() => {
    if (composerFocusCaret === undefined) return;
    dispatch({ type: "composer_focus_handled", agentId: agent.id });
    const ta = textareaRef.current;
    if (!ta) return;
    placeComposerCaret(ta, composerFocusCaret, isMobile);
  }, [composerFocusCaret, agent.id, dispatch, isMobile]);

  const sessionRead = sessionReads.get(agent.id);
  // While a past conversation is open for reading, the composer is read only.
  const reading = sessionRead !== undefined;
  const composing = canSend && !reading;
  const attaching = canWrite && !reading;

  // Cite-from-selection: when the member highlights text in the chat log, show
  // a floating "Cite" pill that inserts the selection into the draft as a
  // triple-quoted block. citeMode says where the pill goes on this device:
  // next to the selection with a mouse, pinned just above the message box at
  // the right on iOS touch, and nowhere on other touch platforms. The
  // hook is a pure observer (no scroll/focus side-effects); the click handler
  // below (handleCite) is the only place we mutate draft / focus / selection.
  // Scroll-hide lives in handleScroll below - keeping the hook
  // selection-only, with the chat's existing scroll path owning geometry
  // invalidation.
  const chatCiteMode = useMemo(() => citeModeHere(), []);
  // A read covers the live chat, and the pill of a selection still in it.
  const citeEnabled = chatCiteMode !== null && !editingLogEntryId && composing;
  const { cite, clearCite } = useSelectionCite(scrollRef, citeEnabled);

  function handleScroll() {
    if (!scrollRef.current) return;
    liveFollow.onScroll();
    recomputePinned();
    // Hide cite pill when the chat scrolls - its cached viewport rect goes
    // stale and `selectionchange` won't fire for a pure scroll. The hook
    // could listen at document level, but routing through this existing
    // handler avoids a second DOM listener and keeps the hook focused on
    // selection. Guard avoids a redundant render on every scroll event.
    // A pinned pill does not follow the selection, so it stays.
    if (cite && chatCiteMode === "anchored") clearCite();
  }

  const isBusy = agent.state === "thinking" || agent.state === "tool_executing";
  const transcript = useChatTranscript(logs, isBusy);
  // Recent then complete (task 9ebe887d slice 3): the whole-chat Copy
  // choices wait for the whole chat; last exchange needs only a member
  // message in the loaded entries.
  const rest = useLoadRest(scrollRef, agent.id, logs);
  const chatWhole = rest.level === null || rest.level === "complete";

  // The previous conversation (task cf2a3311): a link at the top of a whole
  // chat opens the session before it over the chat, read only. The sessions
  // come again at each new first entry: a new conversation, a resume or a
  // handoff changes the agent's session.
  const linkWhole = logsOnOpen ? rest.level === "complete" : chatWhole;
  const firstEntryId = linkWhole ? (logs[0]?.id ?? "") : null;
  // Not behind features.sessions (the picker and resume): a read changes
  // nothing, and the demo has past sessions to read.
  useEffect(() => {
    if (firstEntryId === null) return;
    let live = true;
    apiFetch<{ sessions: SessionInfo[]; currentSessionId: string | null }>(
      "GET",
      `/api/agents/${agent.id}/sessions`,
    )
      .then((data) => {
        // An older server or a test shim can answer without a list.
        if (!live || !Array.isArray(data?.sessions)) return;
        dispatch({
          type: "sessions_list",
          agentId: agent.id,
          sessions: data.sessions,
          currentSessionId: data.currentSessionId,
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [agent.id, firstEntryId, dispatch]);
  const sessionsData = sessionsList.get(agent.id);
  const sessionReadRef = useRef(sessionRead);
  useEffect(() => {
    sessionReadRef.current = sessionRead;
  });
  useSessionReadResend(agent.id);
  const closeRead = useCallback(
    () => closeSessionRead(dispatch, agent.id, sessionReadRef.current),
    [agent.id, dispatch],
  );
  const openRead = useCallback(
    (sessionId: string) => openSessionRead(dispatch, agent.id, sessionId),
    [agent.id, dispatch],
  );
  const untitled = i18n.t("common.untitledConversation");
  const previousLink = useMemo(() => {
    const previous =
      sessionsData && linkWhole
        ? previousSession(
            sessionsData.sessions,
            sessionsData.currentSessionId,
            null,
          )
        : null;
    if (!previous) return null;
    return {
      title: sessionResumeLabel(previous, untitled),
      open: () => openRead(previous.sessionId),
    };
  }, [sessionsData, linkWhole, untitled, openRead]);
  // The phone header's Back (an arrow) leaves a read of a past session
  // first, as Escape and the browser's Back do. The desktop button is named
  // for where it goes and keeps going there.
  const backTitle = sessionRead
    ? i18n.t("logView.sessionReadBack")
    : i18n.t("logView.backToTitle", { target: backName.text });
  const liveHasCarried = logs.some(
    (e) => e.kind === "system" && e.metadata?.carriedReply === true,
  );

  const {
    pinnedMessage,
    recomputePinned,
    getUserMsgRefCb,
    scrollToPinnedMessage,
  } = usePinnedMessage(logs, scrollRef, agent.state);

  const handleCancelEdit = useCallback(() => setEditingLogEntryId(null), []);
  const handleSubmitEdit = useCallback(
    (id: string, newText: string) => {
      setEditingLogEntryId(null);
      setEditError(null);
      // Fire-and-forget: the corrected turn streams back over WS; the ack is
      // ignored. username is server-derived (attributionFor), not body-sent.
      // A failure the server reports lands in the log with the text; a
      // rejected request never reaches the log, so the text comes back here.
      apiFetch("PATCH", `/api/agents/${agent.id}/messages/${id}`, {
        newText,
        device: device || undefined,
      }).catch((err: unknown) => {
        restoreFailedEditRef.current(newText);
        setEditError(errorText(i18n.t, err));
      });
    },
    [agent.id, device, i18n.t],
  );

  const copy = useChatCopy(
    agent.name,
    logs,
    scrollRef,
    transcript.setExportView,
  );

  // Returns whether the command was handed to the outbox, so a caller that
  // clears the composer does so only then.
  const runSlashCommand = useCallback(
    (command: string): boolean => {
      if (!canWrite) return false;
      if (!connected) {
        setSendError(true);
        return false;
      }
      const recorded = sendAttempt({
        agentId: agent.id,
        text: command,
        device: device || undefined,
      });
      setSaveError(!recorded);
      if (!recorded) return false;
      setSendError(false);
      setAutoScroll(true);
      return true;
    },
    [agent.id, canWrite, connected, device, setAutoScroll],
  );

  const navActions = useChatNavActions({
    onOpenTasks: canTasks ? onOpenTasks : undefined,
    inboxAction,
    logs,
    rest,
    chatWhole,
    copy,
    canWrite,
    runSlashCommand,
    focusComposer: () => textareaRef.current?.focus({ preventScroll: true }),
    showAvatar,
    toggleAvatar,
    features,
    panels,
    sidebarOpen,
  });

  function autoResize(el: HTMLTextAreaElement) {
    fitComposer(el, isMobile);
  }

  const voice = useComposerVoice({
    keywords: allAgents.map((a) => a.name),
    draft: () => inputRef.current,
    setDraft: (text) =>
      dispatch({ type: "set_draft", agentId: agent.id, text }),
    send: (o) => handleSendRef.current(o),
    onDictated: () => {
      const el = textareaRef.current;
      if (el) {
        autoResize(el);
        // Keep the latest dictated text in view as the composer fills.
        el.scrollTop = el.scrollHeight;
      }
    },
    // Nothing is said into a read of a past conversation, nor into a composer
    // that is off.
    pushToTalk: composing,
  });
  // Either one stops the mic; its words stay on the draft.
  const voiceStopRef = useRef(voice.stop);
  useLayoutEffect(() => {
    voiceStopRef.current = voice.stop;
  });
  // Back from the read-only composer puts the focus in the textarea, once
  // it shows again.
  const focusAfterReadRef = useRef(false);
  useEffect(() => {
    if (!composing) voiceStopRef.current();
    else if (focusAfterReadRef.current) {
      focusAfterReadRef.current = false;
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [composing]);
  const backFromReadComposer = useCallback(() => {
    focusAfterReadRef.current = !touchPrimary;
    closeRead();
  }, [touchPrimary, closeRead]);

  function handleFileSelect(files: FileList | null) {
    if (!files || files.length === 0) return;
    uploadDraftFiles(dispatch, agent.id, Array.from(files));
    // Reset file input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function removeStaged(id: string) {
    dispatch({
      type: "remove_draft_attachments",
      agentId: agent.id,
      ids: [id],
    });
  }

  function handleDragOver(e: React.DragEvent) {
    // Prevented in every case, so the browser does not open the file.
    e.preventDefault();
    e.dataTransfer.dropEffect = attaching ? "copy" : "none";
  }

  function handleDragEnter(e: React.DragEvent) {
    e.preventDefault();
    if (!attaching) return;
    dragCounterRef.current++;
    if (dragCounterRef.current === 1) setDraggingOver(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    if (!attaching) return;
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) setDraggingOver(false);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    dragCounterRef.current = 0;
    setDraggingOver(false);
    // A file dropped on a read of a past conversation, or where the agent
    // takes no new file, is not staged.
    if (attaching && e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files);
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    // Only the text, if there is any.
    if (!canWrite) return;
    const items = e.clipboardData.items;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        const file = items[i].getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      handleFileSelect(dt.files);
    }
    // If no files, let default text paste through
  }

  // Insert a multi-line block into the draft: at the caret when the textarea
  // is focused, appended at the end otherwise, always separated from
  // surrounding text by newlines. Shared by the cite pills (chat and editor)
  // and the terminal "send to chat" affordance.
  function insertBlockIntoDraft(block: string) {
    const ta = textareaRef.current;
    const current = inputRef.current;

    // Insert at the textarea caret, replacing any active selection in the
    // textarea. selectionStart/End are always defined for a focused textarea
    // - fall back to end-of-draft just to be safe with edge browser quirks.
    // Unfocused, append after a blank line so a half-written prompt and the
    // citation don't smush together.
    const { draft: newDraft, caret: caretPos } = insertCite(
      current,
      block,
      ta && document.activeElement === ta
        ? {
            start: ta.selectionStart ?? current.length,
            end: ta.selectionEnd ?? current.length,
          }
        : undefined,
    );

    // An iPhone opens the keyboard only for a focus in the tap itself, so the
    // focus does not wait for the frame below (task 951d0663).
    ta?.focus({ preventScroll: true });
    setInput(newDraft);
    // The textarea is controlled - wait one frame for React to flush the new
    // value into the DOM, then position caret + resize. preventScroll keeps
    // the chat from jumping when the textarea grabs focus.
    requestAnimationFrame(() => {
      const ta2 = textareaRef.current;
      if (!ta2) return;
      placeComposerCaret(ta2, caretPos, isMobile);
    });
  }

  // Put the text of a failed edit back at the end of the composer. Always an
  // append, even when the composer has focus: it never replaces newer text.
  function restoreFailedEdit(text: string) {
    const newDraft = appendBlockToDraft(inputRef.current, text);
    setInput(newDraft);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      placeComposerCaret(ta, newDraft.length, isMobile);
    });
  }
  const restoreFailedEditRef = useRef(restoreFailedEdit);
  restoreFailedEditRef.current = restoreFailedEdit;

  function handleCite(text: string) {
    insertBlockIntoDraft(citationBlock(text));
    // Collapse the chat selection so the pill goes away. selectionchange will
    // null out the hook state too, but clearCite first for snappy feedback.
    clearCite();
    window.getSelection()?.removeAllRanges();
  }

  // Skills popover pick. A no-arg command (autoRun) EXECUTES immediately -
  // same fire-and-forget POST as handleSend, with the bare `/name` as the
  // message - instead of being copied into the draft. Everything else (skills,
  // and commands that take an argument) inserts `/name ` at the caret so the
  // user can type the rest. Draft-driven picks replace only the slash token;
  // any whitespace and arguments after it stay in the draft.
  function handleSkillPick(name: string, autoRun?: boolean) {
    const pickedFromDraft = showSlashMenu;
    // Only a literal true executes - any other value (mixed-version or replay
    // wire data) falls through to the safe insert path.
    if (autoRun === true) {
      setSkillsOpen(false);
      const recorded = runSlashCommand(`/${name}`);
      if (pickedFromDraft) {
        setSlashMenuDismissed(true);
        if (recorded) setInput("");
      }
      return;
    }
    if (pickedFromDraft) {
      setSkillsOpen(false);
      setSlashMenuDismissed(true);
      const current = inputRef.current;
      const tokenEnd = current.search(/\s/);
      const suffix = tokenEnd < 0 ? "" : current.slice(tokenEnd);
      const command = `/${name}`;
      const newDraft = command + (suffix || " ");
      const caretPos = command.length + (suffix ? 0 : 1);
      setInput(newDraft);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        placeComposerCaret(ta, caretPos, isMobile);
      });
      return;
    }
    const current = inputRef.current;
    const ta = textareaRef.current;
    const snippet = `/${name} `;
    const start = Math.min(
      ta?.selectionStart ?? current.length,
      current.length,
    );
    const end = Math.min(ta?.selectionEnd ?? current.length, current.length);
    const newDraft = current.slice(0, start) + snippet + current.slice(end);
    const caretPos = start + snippet.length;
    setInput(newDraft);
    setSkillsOpen(false);
    requestAnimationFrame(() => {
      const ta2 = textareaRef.current;
      if (!ta2) return;
      placeComposerCaret(ta2, caretPos, isMobile);
    });
  }

  // Terminal "send to chat": wrap the terminal selection in a fenced code
  // block and add it to the draft. The fence is longer than any backtick run
  // inside the selection so terminal output containing ``` can't break out.
  function handleTerminalSendToChat(text: string) {
    const body = text.replace(/\s+$/, "");
    if (!body) return;
    const longestRun = (body.match(/`+/g) ?? []).reduce(
      (m, r) => Math.max(m, r.length),
      0,
    );
    const fence = "`".repeat(Math.max(3, longestRun + 1));
    insertBlockIntoDraft(`${fence}\n${body}\n${fence}\n`);
  }

  // Edit on a not-sent row: its text and attachments come back into the
  // composer as a new draft, and the attempt is dropped. The text is
  // appended, like a failed edit, so nothing already typed is lost.
  function editFailedAttempt(id: string) {
    const attempt = takeAttempt(id);
    if (!attempt) return;
    if (attempt.attachments && attempt.attachments.length > 0) {
      dispatch({
        type: "add_draft_attachments",
        agentId: agent.id,
        items: asDraftAttachments(attempt.attachments),
      });
    }
    if (attempt.text) restoreFailedEdit(attempt.text);
  }

  function handleSend(opts?: {
    sendNow?: boolean;
    text?: string;
    keepListening?: boolean;
  }): boolean {
    const text = (opts?.text ?? input).trim();
    // A read of a past conversation sends nothing, not even a spoken "send"
    // whose words arrive after the mic stopped: they stay on the draft.
    // Nor does a composer that is off.
    if (!composing || hasUploading || editingLogEntryId) return false;
    if (!text && validAttachments.length === 0) {
      // Ctrl/Cmd+Enter with an empty composer still means "deliver the queue
      // now" - hit the same endpoint as the Send-now button instead of
      // silently doing nothing. No-op when nothing is queued.
      if (
        canWrite &&
        opts?.sendNow &&
        chatVisibleQueue(agent.queue).length > 0
      ) {
        sendQueueNow(agent.id);
      }
      return false;
    }
    const attachments =
      validAttachments.length > 0 ? uploadedOnly(validAttachments) : undefined;
    if (!connected) {
      // Socket isn't open - the message route is reachable over HTTP, but the
      // streamed echo won't arrive, so a "sent" message would mislead. Leave the
      // composer state intact so the user can retry once the banner clears
      // (matches the old send()===false path). The top-level ConnectionBanner
      // explains the broader state.
      setSendError(true);
      return false;
    }
    // The outbox records the attempt as pending before the composer clears,
    // and keeps it until the server acknowledges it (task 51de8814); the
    // user_message echo + reply stream back over WS. username is
    // server-derived (attributionFor), not body-sent. sendNow (Ctrl/Cmd+Enter)
    // asks the server to interrupt the current turn and flush the queue right
    // after this message lands in it - the flag is inert when the agent is
    // idle (plain send) or the message takes a non-queue path (slash command,
    // permission/multi-step reply), so it's always safe to set.
    const recorded = sendAttempt({
      agentId: agent.id,
      text,
      attachments,
      device: device || undefined,
      sendNow: opts?.sendNow,
    });
    // Not saved, so not sent: the composer keeps the only copy.
    setSaveError(!recorded);
    if (!recorded) return false;
    setSendError(false);
    setEditError(null);
    setInput("");
    dispatch({ type: "clear_draft_attachments", agentId: agent.id });
    if (!opts?.keepListening) voice.stop(true);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setAutoScroll(true);
    return true;
  }
  handleSendRef.current = handleSend;

  // The scroller the jump-to-bottom button follows: the one in view.
  const jumpFollow = reading ? readFollow : liveFollow;

  return (
    <div
      ref={panels.shellRef}
      className="log-view-shell"
      style={{
        ...(isMobile
          ? {
              position: "fixed" as const,
              top: area ? area.top : 0,
              left: 0,
              right: 0,
              height: area
                ? `calc(${area.height}px - var(--banner-h, 0px))`
                : "calc(100dvh - var(--banner-h, 0px))",
              overflow: "hidden",
            }
          : {
              height: "calc(100vh - var(--banner-h, 0px))",
            }),
        display: "flex",
        flexDirection: isMobile ? "row" : "column",
        containerType: "inline-size",
        background: "var(--bg-base)",
        animation: "termEnter 0.3s ease-out",
      }}
    >
      {!isMobile && (
        <DesktopChatHeader
          agent={agent}
          interaction={interaction}
          stateChangedAt={stateChangedAt}
          onEditAgent={onEditAgent}
          onShowSidebar={onShowSidebar}
          actions={navActions.desktop}
          topic={topic}
          sidebarOpen={sidebarOpen}
          onBack={onBack}
          backName={backName}
        />
      )}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          flex: 1,
          minHeight: 0,
          position: "relative",
        }}
      >
        <div
          className="log-view-column"
          onDragOver={handleDragOver}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            position: "relative",
            containerType: "inline-size",
          }}
        >
          {/* Header */}
          {isMobile && (
            <PhoneChatHeader
              agent={agent}
              interaction={interaction}
              onEditAgent={onEditAgent}
              onShowSidebar={onShowSidebar}
              actions={navActions.phone}
              onBack={sessionRead ? closeRead : onBack}
              backTitle={backTitle}
            />
          )}
          {!sidebarOpen && (
            <BackRoomStrip
              agent={agent}
              rooms={allRooms}
              onGoFront={onGoFront}
            />
          )}

          {/* Pinned line + messages share one positioned box so the portrait
          can float over both. */}
          <div
            style={{
              flex: 1,
              minHeight: PINNED_BAR_HEIGHT,
              display: "flex",
              flexDirection: "column",
              position: "relative",
              // With a full composer above a phone's keyboard this box is
              // lower than the portrait, which must not cover the composer.
              overflow: isMobile ? "clip" : undefined,
            }}
          >
            {/* Floating agent portrait: absolute in this wrapper, outside the
            scroll container, so the pinned "you:" line does not move it (Nil,
            2026-09-13). Only mounted when visible, so the backdrop-filter
            element is not in any layer tree when hidden (suspected to
            deactivate selections on layout commit). */}
            {showAvatar && (
              <div
                style={{
                  position: "absolute",
                  // Below the pinned "you:" line's band whether or not that
                  // line is showing, so it never covers the line and never
                  // moves (Nil, 2026-09-13).
                  top: portraitTop,
                  right: isMobile ? 12 : 24,
                  zIndex: 10,
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "center",
                }}
              >
                <MiniGhostCluster
                  presences={presences}
                  selfConnectionId={sessionContext?.connectionId ?? null}
                  size={30}
                  max={3}
                  overlap={-8}
                  paintedHitTest
                  filter={(presence) =>
                    presence.viewMode === "log" &&
                    presence.focusedAgentId === agent.id
                  }
                  ghostStyle={{
                    transform: `translateY(${ghostBodyBottomOffset(30)}px)`,
                  }}
                />
                <div
                  onClick={() => onEditAgent()}
                  style={{
                    width: 62,
                    height: PORTRAIT_HEIGHT,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 8,
                    border: `2px solid ${modelStyle.border}`,
                    background: modelStyle.bg,
                    backdropFilter: "blur(8px)",
                    WebkitBackdropFilter: "blur(8px)",
                    cursor: "pointer",
                    transition: "opacity 0.2s",
                  }}
                  title={i18n.t("logView.editAgent")}
                >
                  <LiveCharacter agent={agent} seat="floor" />
                </div>
              </div>
            )}
            {pinnedMessage && (
              <PinnedMessageBar
                message={pinnedMessage}
                onClick={scrollToPinnedMessage}
                isMobile={isMobile}
              />
            )}

            {/* Messages */}
            <div
              ref={messagesRef}
              onScroll={handleScroll}
              className="chat-messages"
              // Covered by a read of a past session: out of reach of a
              // screen reader too.
              inert={sessionRead !== undefined}
              style={{
                flex: 1,
                overflowY: "auto",
                overflowX: "hidden",
                // On a phone the top of the chat starts below the portrait.
                // The space scrolls away with the entries, so further down
                // the portrait floats over them. It is there with the
                // portrait hidden too, so a toggle moves no entry.
                padding: isMobile
                  ? `${portraitBottom}px 12px 12px`
                  : "16px 24px",
                // Scrolls into view stop below the pinned bar.
                scrollPaddingTop: PINNED_BAR_HEIGHT,
                color: "var(--text-secondary)",
                position: "relative",
              }}
            >
              {previousLink && !liveHasCarried && (
                <PreviousConversationLink
                  title={previousLink.title}
                  onOpen={previousLink.open}
                  isMobile={isMobile}
                />
              )}
              {/* While the first load runs, the transcript's row says so. */}
              {logs.length === 0 && rest.level !== "loading" && (
                <div
                  style={{
                    color: "var(--text-ghost)",
                    textAlign: "center",
                    // Below the portrait and the heads beside it, which the
                    // centered text would run under on a narrow screen. On a
                    // phone the list's padding already clears them.
                    marginTop: isMobile ? 12 : portraitBottom,
                  }}
                >
                  {!canChats ? (
                    i18n.t("logView.noChats")
                  ) : !connected ? (
                    i18n.t("common.loading")
                  ) : canWrite ? (
                    <>
                      {i18n.t("logView.emptyStart")}{" "}
                      <button
                        type="button"
                        onClick={() => runSlashCommand("/resume")}
                        style={{
                          padding: 0,
                          border: "none",
                          background: "none",
                          color: "var(--accent-text)",
                          cursor: "pointer",
                          font: "inherit",
                          textDecoration: "underline",
                        }}
                      >
                        {i18n.t("logView.emptyResume")}
                      </button>
                      .
                    </>
                  ) : null}
                </div>
              )}
              <PreviousConversationContext.Provider value={previousLink}>
                <ChatTranscript
                  logs={logs}
                  view={transcript}
                  rest={rest}
                  isMobile={isMobile}
                  getUserMessageRef={getUserMsgRefCb}
                  entryProps={(entry) => ({
                    canEdit:
                      canWrite &&
                      entry.kind === "user_message" &&
                      agent.state === "waiting_for_response" &&
                      !editingLogEntryId &&
                      agent.capabilities.edit,
                    isEditing: editingLogEntryId === entry.id,
                    onStartEdit: setEditingLogEntryId,
                    onCancelEdit: handleCancelEdit,
                    onSubmitEdit: handleSubmitEdit,
                    onRestoreFailedEdit:
                      canWrite && agent.capabilities.edit
                        ? restoreFailedEdit
                        : undefined,
                    onOpenInEditor: features.editor ? openInEditor : undefined,
                    onCopyToTerminal: features.terminal
                      ? copyToTerminal
                      : undefined,
                    onRunDeniedCommand: features.terminal
                      ? runDeniedCommand
                      : undefined,
                    tasks: taskMap,
                    onOpenTask,
                  })}
                  onCopyToTerminal={
                    features.terminal ? copyToTerminal : undefined
                  }
                  onRunDeniedCommand={
                    features.terminal ? runDeniedCommand : undefined
                  }
                  interaction={
                    interaction && (
                      <ChoiceInteractionCard interaction={interaction} />
                    )
                  }
                  activity={{
                    state: agent.state,
                    stateChangedAt: stateChangedAt.get(agent.id),
                    onAbort: canSend
                      ? () => sendAbortDebounced(agent.id)
                      : undefined,
                  }}
                  afterEntry={(entry) => (
                    <TurnFollowUps
                      entry={entry}
                      agent={agent}
                      sessionContext={sessionContext}
                      providerAccounts={providerAccounts}
                      onEditAgent={onEditAgent}
                    />
                  )}
                />
              </PreviousConversationContext.Provider>
            </div>
            {sessionRead && (
              <SessionReadView
                read={sessionRead}
                follow={readFollow}
                session={
                  sessionsData?.sessions.find(
                    (s) => s.sessionId === sessionRead.sessionId,
                  ) ?? null
                }
                before={
                  sessionsData
                    ? previousSession(
                        sessionsData.sessions,
                        sessionsData.currentSessionId,
                        sessionRead.sessionId,
                      )
                    : null
                }
                onOpen={openRead}
                tasks={taskMap}
                onOpenTask={onOpenTask}
                isMobile={isMobile}
              />
            )}
          </div>

          {/* Input. The message row never shrinks, so it stays in the shell
          whatever stands above it: on a phone the box of those parts gives
          way, on a desktop only the open asks stack. The box above the input
          keeps the pinned bar's height, always, so the bar never covers the
          stack's toggle. */}
          <div
            ref={composerRef}
            data-chat-composer=""
            style={{
              position: "relative",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              padding: isMobile ? "10px 12px 10px 11px" : "10px 24px 10px 11px",
              paddingBottom: isMobile
                ? "calc(10px + env(safe-area-inset-bottom, 0px))"
                : undefined,
              borderTop: draggingOver
                ? "2px solid var(--green)"
                : "2px solid var(--border-strong)",
              background: draggingOver
                ? "var(--bg-hover)"
                : "var(--bg-surface)",
              transition: "background 0.15s, border-color 0.15s",
            }}
          >
            {/* Scroll to bottom - anchored above the composer's top edge so it
            can never overlap the input controls, no matter how tall the
            composer grows (multiline draft, queue chips, attachments). */}
            {!jumpFollow.following && (
              <button
                data-jump-to-bottom=""
                onClick={jumpFollow.toBottom}
                style={{
                  position: "absolute",
                  bottom: `calc(100% + ${JUMP_GAP}px)`,
                  right: JUMP_RIGHT,
                  width: JUMP_SIZE,
                  height: JUMP_SIZE,
                  borderRadius: "50%",
                  border: "1px solid var(--border-medium)",
                  background: "var(--bg-surface)",
                  color: "var(--text-muted)",
                  fontSize: 16,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
                  zIndex: reading ? SESSION_READ_LAYER + 1 : 5,
                  transition: "opacity 0.15s",
                }}
                title={i18n.t("logView.scrollToBottom")}
              >
                ↓
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => handleFileSelect(e.target.files)}
            />
            {reading && (
              <SessionReadComposer
                onBack={backFromReadComposer}
                isMobile={isMobile}
              />
            )}
            {/* Mounted during a read, so the draft, its files and the mic's
            words stay; nothing in it shows or acts until the read closes. */}
            <div style={{ display: reading ? "none" : "contents" }}>
              <div data-composer-above="" style={composerAboveStyle(isMobile)}>
                <AsksStack
                  key={agent.id}
                  agentId={agent.id}
                  isMobile={isMobile}
                  maxHeight={
                    isMobile && visibleHeight != null
                      ? Math.round(visibleHeight * MOBILE_VISIBLE_SHARE)
                      : undefined
                  }
                />
                <SessionSwapIndicator
                  swapping={agent.sessionSwapping ?? false}
                />
                <ComposerNotices
                  editError={editError}
                  showSendError={showSendError}
                  saveError={saveError}
                  voice={voice}
                  isMobile={isMobile}
                />
                <QueueChips
                  queue={chatVisibleQueue(agent.queue)}
                  agentId={agent.id}
                  isMobile={isMobile}
                />
                <OutboxRows
                  agentId={agent.id}
                  isMobile={isMobile}
                  onEdit={editFailedAttempt}
                  readOnly={!canSend}
                />
                <StagedAttachments
                  attachments={stagedAttachments}
                  onRemove={removeStaged}
                  isMobile={isMobile}
                />
              </div>
              {(skillsOpen || showSlashMenu) && (
                <SkillsPopover
                  skills={agentCmds?.skills ?? []}
                  commands={menuCommands}
                  isMobile={isMobile}
                  draftFilter={showSlashMenu ? (slashDraft ?? "") : undefined}
                  onPick={handleSkillPick}
                  onClose={() => {
                    setSkillsOpen(false);
                    if (showSlashMenu) setSlashMenuDismissed(true);
                  }}
                />
              )}
              {isMobile && write === "outside" && (
                // The field of a phone has room for two words.
                <div
                  data-write-reason="outside"
                  style={{
                    flexShrink: 0,
                    marginBottom: 8,
                    color: "var(--text-muted)",
                    fontSize: 12,
                  }}
                >
                  {i18n.t("logView.composer.outside")}
                </div>
              )}
              <div
                data-chat-input-row=""
                data-composer-off={canSend ? undefined : ""}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <button
                  {...offUnless(canWrite)}
                  onClick={() => fileInputRef.current?.click()}
                  style={composerToolBtn}
                  title={i18n.t("logView.attachFiles")}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>
                {(agentCmds?.skills.length ?? 0) +
                  (agentCmds?.commands.length ?? 0) >
                  0 &&
                  // Only offered on an empty draft: slash commands/skills are
                  // recognized only as the very first thing in a message
                  // (agent-manager isSlash checks startsWith), so mid-draft
                  // insertion would produce text that never expands.
                  input.trim() === "" && (
                    // A plain-text face on purpose: decorative Unicode glyphs
                    // get hijacked by iOS Safari's emoji renderer (see
                    // StatusShape), and plain text needs no such
                    // gating. The face is a translated word ("Skill"), and the
                    // button grows to fit it (minWidth, not width).
                    <button
                      data-skills-toggle
                      {...offUnless(canWrite)}
                      onClick={() => setSkillsOpen((o) => !o)}
                      style={{
                        ...composerToolBtn,
                        padding: "0 5px",
                        background: skillsOpen
                          ? tintedFill("var(--green)")
                          : composerToolBtn.background,
                        color: skillsOpen
                          ? "var(--green-text)"
                          : "var(--text-muted)",
                        fontSize: 12,
                        fontWeight: 700,
                        fontFamily: "'JetBrains Mono',monospace",
                        whiteSpace: "nowrap",
                        transition: "color 0.15s, background 0.15s",
                      }}
                      title={i18n.t("logView.skills.title")}
                    >
                      {i18n.t("logView.skills.buttonLabel")}
                    </button>
                  )}
                <span
                  data-composer-prompt=""
                  style={{
                    color:
                      isBusy || !canSend
                        ? "var(--text-ghost)"
                        : "var(--green-text)",
                    fontWeight: 600,
                    lineHeight: "20px",
                    position: "relative",
                    top: -2,
                  }}
                >
                  &#10095;
                </span>
                <div style={{ flex: 1, position: "relative", top: -2 }}>
                  <textarea
                    ref={textareaRef}
                    value={input}
                    disabled={!canSend}
                    data-write-reason={
                      !isMobile && write === "outside" ? "outside" : undefined
                    }
                    aria-label={
                      canSend ? undefined : i18n.t("logView.composer.typePhone")
                    }
                    onPaste={handlePaste}
                    onChange={(e) => {
                      if (
                        !e.target.value.startsWith("/") ||
                        !input.startsWith("/")
                      )
                        setSlashMenuDismissed(false);
                      setInput(e.target.value);
                      autoResize(e.target);
                    }}
                    onKeyDown={(e) => {
                      // While the OS IME is composing (CJK / accent input), let
                      // the composition consume Enter and other keys; we don't
                      // want to send, autocomplete, or abort mid-composition.
                      if (e.nativeEvent.isComposing) return;
                      if (isSendNowKey(e) && !touchPrimary) {
                        // Ctrl/Cmd+Enter: "deliver now". Identical to plain Enter
                        // when the agent is idle; when it's busy, the server
                        // interrupts the current turn and flushes the queue (same
                        // machinery as the Send-now button). Must be checked
                        // BEFORE the plain-Enter branch below, whose condition
                        // also matches modifier+Enter.
                        e.preventDefault();
                        handleSend({ sendNow: true });
                        return;
                      }
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.ctrlKey &&
                        !e.metaKey &&
                        !touchPrimary
                      ) {
                        e.preventDefault();
                        handleSend();
                      }
                      if (e.key === "c" && (e.ctrlKey || e.metaKey) && isBusy) {
                        // Don't intercept Ctrl/Cmd+C while the user has a real
                        // selection - they're trying to copy. The textarea is no
                        // longer disabled while busy (typing now queues), so this
                        // path is more reachable than before.
                        const sel = window.getSelection()?.toString() ?? "";
                        if (!sel) {
                          e.preventDefault();
                          sendAbortDebounced(agent.id);
                        }
                      }
                    }}
                    placeholder={
                      !canSend
                        ? write === "outside"
                          ? i18n.t(
                              isMobile
                                ? "logView.composer.readOnlyShort"
                                : "logView.composer.outside",
                            )
                          : // With no chats either, the chat's own line says so.
                            !canChats
                            ? ""
                            : i18n.t(
                                isMobile
                                  ? "logView.composer.readOnlyShort"
                                  : "logView.composer.readOnly",
                              )
                        : editingLogEntryId
                          ? i18n.t("logView.composer.editing")
                          : isBusy
                            ? isMobile
                              ? i18n.t("logView.composer.queueShort")
                              : i18n.t("logView.composer.queueLong", {
                                  modifier: (navigator.platform || "").includes(
                                    "Mac",
                                  )
                                    ? "⌘"
                                    : "Ctrl+",
                                })
                            : isMobile
                              ? i18n.t("logView.composer.typePhone")
                              : i18n.t(
                                  canWrite
                                    ? "logView.composer.type"
                                    : "logView.composer.typeShort",
                                )
                    }
                    autoFocus={!touchPrimary}
                    rows={1}
                    style={{
                      width: "100%",
                      background: "transparent",
                      border: "none",
                      outline: "none",
                      color:
                        isBusy || editingLogEntryId
                          ? "var(--text-muted)"
                          : "var(--text-secondary)",
                      fontFamily: "var(--font-ui)",
                      fontSize: isMobile ? COMPOSER_MOBILE_FONT_SIZE : 13,
                      caretColor: "var(--green)",
                      cursor: canSend ? undefined : "not-allowed",
                      // Safari fades a disabled field, and the line in it.
                      opacity: 1,
                      resize: "none",
                      padding: "0 0 4px",
                      lineHeight: "20px",
                      maxHeight: composerMaxHeight(isMobile),
                      overflowY: "auto",
                    }}
                  />
                </div>
                {!reading && (
                  <CallButton
                    agent={agent}
                    log={logs}
                    // On a phone a draft needs the width.
                    hidden={
                      isMobile &&
                      (input.trim() !== "" || stagedAttachments.length > 0)
                    }
                  />
                )}
                <ComposerMic voice={voice} disabled={!canSend} />
                {isMobile &&
                  (isBusy &&
                  canSend &&
                  chatVisibleQueue(agent.queue).length === 0 &&
                  !input.trim() &&
                  validAttachments.length === 0 ? (
                    <button
                      onClick={() => sendAbortDebounced(agent.id)}
                      style={{
                        flexShrink: 0,
                        alignSelf: "flex-end",
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        border: "1px solid var(--red)",
                        background: tintedFill("var(--red)"),
                        color: "var(--red-text)",
                        fontSize: 16,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        lineHeight: 1,
                      }}
                      title={i18n.t("logView.abortTitle")}
                    >
                      ■
                    </button>
                  ) : (
                    <button
                      // Wrapped so the click's MouseEvent doesn't leak into
                      // handleSend's opts parameter.
                      onClick={() => handleSend()}
                      disabled={
                        (!input.trim() && validAttachments.length === 0) ||
                        hasUploading ||
                        !!editingLogEntryId
                      }
                      style={{
                        flexShrink: 0,
                        alignSelf: "flex-end",
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        border: "none",
                        background:
                          (input.trim() || validAttachments.length > 0) &&
                          !hasUploading &&
                          !editingLogEntryId
                            ? "var(--green-text)"
                            : "var(--bg-hover)",
                        color:
                          (input.trim() || validAttachments.length > 0) &&
                          !hasUploading &&
                          !editingLogEntryId
                            ? "var(--bg-base)"
                            : "var(--text-ghost)",
                        fontSize: 16,
                        cursor:
                          (input.trim() || validAttachments.length > 0) &&
                          !hasUploading &&
                          !editingLogEntryId
                            ? "pointer"
                            : "default",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        lineHeight: 1,
                        transition: "background 0.15s, color 0.15s",
                      }}
                      title={i18n.t(
                        isBusy ? "logView.composer.queue" : "common.send",
                      )}
                    >
                      <StatusShape kind="triangle" rotate={-90} />
                    </button>
                  ))}
              </div>
            </div>
          </div>
        </div>
        <DesktopSidePanels
          agentId={agent.id}
          features={features}
          panels={panels}
          onSendToChat={handleTerminalSendToChat}
          onCite={canSend ? insertBlockIntoDraft : undefined}
        />
      </div>
      <PhoneSidePanels
        agentId={agent.id}
        features={features}
        panels={panels}
        onSendToChat={handleTerminalSendToChat}
        onCite={canSend ? insertBlockIntoDraft : undefined}
      />
      {cite && scrollRef.current && (
        <CiteSelectionButton
          cite={cite}
          containerRect={
            (chatCiteMode === "pinned" &&
              composerRef.current &&
              chatCitePinnedBox(composerRef.current)) ||
            scrollRef.current.getBoundingClientRect()
          }
          onClick={() => handleCite(cite.text)}
          pinned={chatCiteMode === "pinned" ? "bottom" : undefined}
        />
      )}
    </div>
  );
}
