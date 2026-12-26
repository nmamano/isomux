// The human chat panel: a room's chat (the lobby's was the members chat) or a
// 1:1 chat.
//
// It is the agent chat's own message card (UserMessage / EditableUserMessage
// from the log view) over a store slice that a REST page hydrates and the
// room_chat_* (or dm_*) wire events keep live, plus a composer with the agent chat's
// shape: paperclip, paste and drop uploads, staged chips, Enter to send.
//
// What differs from the agent chat, on purpose: an edit rewrites in place (no
// branch), a message can be deleted (own, or any for an office owner), the
// group header carries a time and a small ghost of the author. Human
// continuations keep their own time in a title; non-human messages keep
// their author line on every message. The list pages older messages at the
// top instead of holding the whole history.

import { LOBBY_CHAT, humanChatId, type HumanChatKey } from "../human-chat.ts";
import { membersChatExcerpt } from "../../shared/members-chat.ts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Attachment, MembersChatMessage } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { formatNumber } from "../../shared/i18n/number.ts";
import { noTranslate } from "../no-translate.ts";
import type {
  Translator,
  PlainMessageKey,
} from "../../shared/i18n/translate.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import { ApiError } from "../api.ts";
import { errorReason, reasonText, type ErrorReason } from "../error-text.ts";
import { LOBBY_ROOM_ID, MEMBERS_CHAT_MAX_CHARS } from "../../shared/types.ts";
import { formatIdentity } from "../../shared/identity.ts";
import { defaultGhostColorForUserId } from "../../shared/avatar.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { PinnedMessageStrip } from "./PinnedMessageStrip.tsx";
import { MessageActions } from "./MessageActions.tsx";
import { MenuItem } from "../components/ContextMenu.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { ReplyQuote } from "./ReplyQuote.tsx";
import { InlineMarkdown } from "./InlineMarkdown.tsx";
import { ThumbsUpReaction } from "./ThumbsUpReaction.tsx";
import { UserMessage, EditableUserMessage } from "../log-view/MessageCards.tsx";
import { GhostGraphic } from "../office/ghostVariants.tsx";
import { getDevice } from "../device-settings.ts";
import {
  COMPOSER_MOBILE_FONT_SIZE,
  composerMaxHeight,
  fitComposer,
} from "../composer-height.ts";
import { copySelectionAsPlainText } from "../log-view/plain-copy.ts";
import { chatApiFor, MEMBERS_CHAT_PAGE_LIMIT as PAGE_LIMIT } from "./api.ts";
import { useRoomChatTitle } from "./room-chat-rows.ts";
import type { MembersChatState } from "../store.tsx";
import type { MembersChatPageRes } from "../../shared/contract-shapes.ts";
import { SettingsIcon, SidebarIcon } from "../components/NavIcons.tsx";
import { SidebarUnreadDot } from "./SidebarUnreadDot.tsx";
import { useDmPeer } from "./member-rows.ts";
import {
  composerToolBtn,
  PAGE_NAV_HEIGHT,
  secondaryBorder,
  secondaryFill,
} from "../components/dialog-styles.ts";
import { isTouchPrimary } from "../touch-primary.ts";
import { PageNavButton } from "../components/PageNavButton.tsx";
import { usePageCloseLabel } from "../page-close.tsx";
import { composerAboveStyle } from "../log-view/composer-above.ts";
import { PHONE_TOP } from "../safe-area.ts";

// The char counter appears once a draft is this close to the cap.
const COUNTER_FROM = MEMBERS_CHAT_MAX_CHARS - 500;

// The author label the card prints. A person reads as
// "Nil (Phone)"; an API token and an agent read as machine-sent, the way the
// agent chat styles them, so nobody scrolling back takes a script's line for a
// member's.
function describeMembersChatAuthor(
  m: Pick<MembersChatMessage, "kind" | "userName" | "device">,
  t: Translator["t"],
): {
  label: string;
  nonHuman: boolean;
} {
  if (m.kind === "agent")
    return {
      label: t("common.sender.agent", { name: m.userName }),
      nonHuman: true,
    };
  if (m.kind === "api") {
    return {
      label: m.device
        ? t("membersChat.authorApiDevice", {
            name: m.userName,
            device: m.device,
          })
        : t("membersChat.authorApi", { name: m.userName }),
      nonHuman: true,
    };
  }
  return {
    label: formatIdentity({ username: m.userName, device: m.device }),
    nonHuman: false,
  };
}

// "14:02" today, "Sep 5, 14:02" this year, "Sep 5 2025" before that.
function formatWhen(language: SupportedLanguageCode, ts: number): string {
  const d = new Date(ts);
  const n = new Date();
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate();
  return formatDateTime(
    language,
    ts,
    sameDay
      ? "clock24"
      : d.getFullYear() === n.getFullYear()
        ? "monthDayTime24"
        : "fullDate",
  );
}

// The draft left after a send of `sent` succeeds. New text after the sent
// text stays; a draft the member changed inside the sent part stays whole.
function unsentRest(draft: string, sent: string): string {
  if (draft === sent) return "";
  if (sent === "") return draft;
  if (draft.startsWith(sent)) return draft.slice(sent.length).trimStart();
  return draft;
}

interface Staged {
  id: string;
  originalName: string;
  mediaType: string;
  size: number;
  filename?: string;
  uploading: boolean;
  error?: ChatError;
}

function continuesMembersChatAuthor(
  previous: MembersChatMessage | undefined,
  message: MembersChatMessage,
): boolean {
  return (
    !!previous &&
    previous.kind === "user" &&
    message.kind === "user" &&
    previous.userId === message.userId &&
    previous.device === message.device &&
    message.timestamp >= previous.timestamp &&
    message.timestamp - previous.timestamp <= 5 * 60 * 1000
  );
}

// An icon button in the header (Show sidebar, an owner's member settings): a
// square as tall as Back beside it, so the header stays thin on a phone too.
const headerIconBtn: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: PAGE_NAV_HEIGHT,
  height: PAGE_NAV_HEIGHT,
  padding: 0,
  borderRadius: 6,
  border: "1px solid var(--border-subtle)",
  background: "var(--btn-surface)",
  color: "var(--text-dim)",
  cursor: "pointer",
  flexShrink: 0,
};

export function MembersChatPanel({
  chat = LOBBY_CHAT,
  style,
  onClose,
  onShowSidebar,
  switcher,
  onOpenMemberSettings,
  onRetry,
  loadFailed = false,
}: {
  // Which chat: a room chat (the lobby's by default) or a 1:1 chat.
  chat?: HumanChatKey;
  style?: React.CSSProperties;
  // The header's Back. It returns to the office (App's goHome), and its
  // label names the office, as page Close does over the office.
  onClose?: () => void;
  // The collapsed desktop sidebar's open button, or the phone's drawer
  // button.
  onShowSidebar?: () => void;
  // Replaces the title where no sidebar lists the chats (a phone).
  switcher?: ReactNode;
  // An owner's "<name>'s settings" in a 1:1 chat's header.
  onOpenMemberSettings?: (userId: string) => void;
  onRetry?: () => void;
  loadFailed?: boolean;
}) {
  const { t, language } = useI18n();
  // Back names where it goes back to (App's choice, task 68ead740).
  const backName = usePageCloseLabel();
  const {
    roomChats,
    memberDms,
    humanChatDrafts,
    sessionContext,
    users,
    onlineUserIds,
    totalOnlineUsers,
    isMobile,
  } = useAppState();
  const dispatch = useDispatch();
  // A 1:1 chat's peer, or null in a room chat.
  const peerId = chat.kind === "dm" ? chat.peerId : null;
  const roomId = chat.kind === "room" ? chat.roomId : null;
  const chatKey = humanChatId(chat);
  const dm = peerId === null ? null : (memberDms[peerId] ?? null);
  // The slice this chat renders. A chat with no entry yet is empty.
  const membersChat: MembersChatState =
    (roomId !== null ? roomChats[roomId] : dm) ?? EMPTY_CHAT;
  const peer = useDmPeer(peerId ?? "");
  const roomTitle = useRoomChatTitle(roomId ?? "");
  const peerRemoved = peerId !== null && peer.removed;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the chat
  const chatApi = useMemo(() => chatApiFor(chat), [chatKey]);
  // The chat's own actions: room_chat_* with the room, or dm_* with the peer.
  const onMessage = useCallback(
    (message: MembersChatMessage, updateOnly?: boolean) =>
      dispatch(
        roomId !== null
          ? {
              type: "room_chat_message",
              roomId,
              message,
              ...(updateOnly ? { updateOnly } : {}),
            }
          : {
              type: "dm_message",
              peerId: peerId!,
              message,
              ...(updateOnly ? { updateOnly } : {}),
            },
      ),
    [dispatch, peerId, roomId],
  );
  const onDeleted = useCallback(
    (id: string) =>
      dispatch(
        roomId !== null
          ? { type: "room_chat_deleted", roomId, id }
          : { type: "dm_deleted", peerId: peerId!, id },
      ),
    [dispatch, peerId, roomId],
  );
  const onRead = useCallback(
    (r: { readPointer: string | null; unread: number }) =>
      dispatch(
        roomId !== null
          ? { type: "room_chat_read", roomId, ...r }
          : { type: "dm_read", peerId: peerId!, ...r },
      ),
    [dispatch, peerId, roomId],
  );
  // The store keys users by lowercased NAME (ui/user-merge.ts); messages and
  // presence carry ids, so index once by id here.
  const usersById = useMemo(() => {
    const m = new Map<string, NonNullable<ReturnType<typeof users.get>>>();
    for (const u of users.values()) m.set(u.id, u);
    return m;
  }, [users]);
  const me = sessionContext?.userId ?? null;
  const amOwner = sessionContext?.role === "owner";
  const { messages, hasMore, loaded, readPointer } = membersChat;
  const loadedMessageIds = useMemo(
    () => new Set(messages.map((message) => message.id)),
    [messages],
  );

  // The draft is the panel's own, written through to the store, one per
  // chat, so a switch to another chat and back keeps it (the view mounts one
  // panel per chat).
  const [input, setInput] = useState(() => humanChatDrafts[chatKey] ?? "");
  const draftChat = useRef(chat);
  useEffect(() => {
    dispatch({
      type: "set_human_chat_draft",
      chat: draftChat.current,
      text: input,
    });
  }, [dispatch, input]);
  const [replyingTo, setReplyingTo] = useState<MembersChatMessage | null>(null);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<ChatError | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);
  const [sending, setSending] = useState(false);
  // Delete has no Undo: the first click arms the row and keeps the menu open.
  const deleteStep = useConfirmStep();

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const dragCounter = useRef(0);

  const touchPrimary = useMemo(() => isTouchPrimary(), []);

  // Keep the newest message in view unless the reader scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !atBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, atBottom]);
  // The same when the list gets shorter or taller (the phone keyboard, a
  // window resize). The observer runs outside render, so it reads a ref.
  const atBottomRef = useRef(atBottom);
  useEffect(() => {
    atBottomRef.current = atBottom;
  }, [atBottom]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const loadOlder = useCallback(() => {
    if (loadingOlder || !hasMore || messages.length === 0) return;
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    setLoadingOlder(true);
    const pinsRevisionAtRequest = membersChat.pinsRevision ?? 0;
    chatApi
      .fetchPage({ before: messages[0].id, limit: PAGE_LIMIT })
      .then((page) => {
        if (roomId !== null)
          dispatch({
            type: "room_chat_page",
            roomId,
            ...(page as MembersChatPageRes),
            prepend: true,
            pinsRevisionAtRequest,
          });
        else
          dispatch({
            type: "dm_page",
            peerId: peerId!,
            messages: page.messages,
            hasMore: page.hasMore,
            readPointer: page.readPointer,
            unread: page.unread,
            prepend: true,
          });
        // Hold the reader's place: grow the scroll offset by what was added
        // above, so the message they were looking at does not jump.
        requestAnimationFrame(() => {
          const el2 = scrollRef.current;
          if (el2) el2.scrollTop = el2.scrollHeight - prevHeight + prevTop;
        });
      })
      .catch((err: unknown) =>
        setError(chatError(err, "membersChat.olderFailed")),
      )
      .finally(() => setLoadingOlder(false));
  }, [
    loadingOlder,
    hasMore,
    messages,
    membersChat.pinsRevision,
    dispatch,
    chatApi,
    peerId,
    roomId,
  ]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
    if (el.scrollTop < 40) loadOlder();
  }

  // Mark read: the newest message, once it is on screen in a visible tab.
  // Debounced so a burst of arrivals is one call; the server's answer (its
  // pointer and count) replaces the local guess.
  const newestId = messages.length ? messages[messages.length - 1].id : null;
  const [visibilityTick, setVisibilityTick] = useState(0);
  useEffect(() => {
    const onVis = () => setVisibilityTick((t) => t + 1);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  // Members-chat IDs carry a random suffix and do not sort. The server
  // keeps the pointer monotonic by file position, including unloaded history.
  useEffect(() => {
    if (!loaded || !atBottom || !newestId || newestId === readPointer) return;
    if (document.visibilityState !== "visible") return;
    const t = setTimeout(() => {
      chatApi
        .markRead(newestId)
        .then(onRead)
        .catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [
    loaded,
    atBottom,
    newestId,
    readPointer,
    visibilityTick,
    chatApi,
    onRead,
  ]);

  function addFiles(files: FileList | File[] | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setStaged((prev) => [
        ...prev,
        {
          id,
          originalName: file.name,
          mediaType: file.type || "application/octet-stream",
          size: file.size,
          uploading: true,
        },
      ]);
      chatApi
        .upload([file])
        .then(([att]) => {
          setStaged((prev) =>
            prev.map((s) =>
              s.id === id ? { ...s, ...att, uploading: false } : s,
            ),
          );
        })
        .catch((err: unknown) => {
          setStaged((prev) =>
            prev.map((s) =>
              s.id === id
                ? {
                    ...s,
                    uploading: false,
                    error: chatError(err, "membersChat.uploadFailed"),
                  }
                : s,
            ),
          );
        });
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handlePaste(e: React.ClipboardEvent) {
    const files = Array.from(e.clipboardData.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    addFiles(files);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    dragCounter.current = 0;
    setDraggingOver(false);
    addFiles(e.dataTransfer.files);
  }

  const readyAttachments: Attachment[] = staged
    .filter((s) => !s.uploading && !s.error && s.filename)
    .map((s) => ({
      filename: s.filename!,
      originalName: s.originalName,
      mediaType: s.mediaType,
      size: s.size,
    }));
  const uploading = staged.some((s) => s.uploading);
  const canSend =
    !sending &&
    !uploading &&
    input.length <= MEMBERS_CHAT_MAX_CHARS &&
    (input.trim() !== "" || readyAttachments.length > 0);

  function handleSend() {
    if (!canSend) return;
    setSending(true);
    setError(null);
    const device = getDevice();
    // The member can keep typing, attaching and picking a reply while the
    // POST runs, so on success clear only what this send took.
    const sentText = input;
    const sentStagedIds = new Set(staged.map((s) => s.id));
    const sentReplyId = replyingTo?.id;
    chatApi
      .post({
        text: sentText,
        ...(replyingTo ? { replyTo: replyingTo.id } : {}),
        attachments: readyAttachments,
        ...(device ? { device } : {}),
      })
      .then((m) => {
        onMessage(m);
        setInput((prev) => unsentRest(prev, sentText));
        setReplyingTo((prev) => (prev?.id === sentReplyId ? null : prev));
        setStaged((prev) => prev.filter((s) => !sentStagedIds.has(s.id)));
        setAtBottom(true);
        // Size the box to what stays, once React has rendered it.
        const el = textareaRef.current;
        if (el)
          requestAnimationFrame(() => {
            if (el.value === "") el.style.height = "auto";
            else fitComposer(el, isMobile);
          });
      })
      .catch((err: unknown) =>
        setError(
          err instanceof ApiError && err.code === "reply_not_found"
            ? { key: "membersChat.replyMissing" }
            : chatError(err, "membersChat.sendFailed"),
        ),
      )
      .finally(() => setSending(false));
  }

  function jumpTo(id: string) {
    const target = document.getElementById(`members-chat-${id}`);
    if (!target) return;
    setAtBottom(false);
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    target.focus({ preventScroll: true });
  }

  function setPinned(id: string, active: boolean) {
    if (!chatApi.setPinned) return;
    chatApi
      .setPinned(id, active)
      .then((message) => onMessage(message, true))
      .catch((err: unknown) =>
        setError(chatError(err, "membersChat.pinFailed")),
      );
  }

  function submitEdit(id: string, text: string) {
    chatApi
      .edit(id, text)
      .then((m) => {
        onMessage(m, true);
        setEditingId(null);
      })
      .catch((err: unknown) =>
        setError(chatError(err, "membersChat.editFailed")),
      );
  }

  async function setThumbsUp(id: string, active: boolean) {
    try {
      const message = await chatApi.setThumbsUp(id, active);
      onMessage(message, true);
    } catch (err) {
      setError(chatError(err, "membersChat.reactionFailed"));
    }
  }

  function remove(id: string) {
    chatApi
      .remove(id)
      .then(() => onDeleted(id))
      .catch((err: unknown) =>
        setError(chatError(err, "membersChat.deleteFailed")),
      );
  }

  const online = onlineUserIds
    .map((id) => usersById.get(id))
    .filter((u): u is NonNullable<typeof u> => !!u);

  // Shows the sidebar: before Back on a desktop, after it on a phone, as in
  // an agent's chat (task 3cced5be).
  const showSidebarButton = onShowSidebar && (
    <button
      type="button"
      data-show-sidebar=""
      onClick={onShowSidebar}
      title={t("sidebar.show")}
      aria-label={t("sidebar.show")}
      style={{ ...headerIconBtn, position: "relative" }}
    >
      {SidebarIcon}
      <SidebarUnreadDot />
    </button>
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        height: "100%",
        background: "var(--bg-base)",
        ...style,
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        dragCounter.current++;
        if (dragCounter.current === 1) setDraggingOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        dragCounter.current--;
        if (dragCounter.current === 0) setDraggingOver(false);
      }}
      onDrop={handleDrop}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: isMobile ? "10px 12px" : "8px 14px",
          // On a phone the header starts at the top of the screen, under the
          // phone top bar (ui/safe-area.ts): its buttons start below that bar.
          paddingTop: isMobile ? `calc(10px + ${PHONE_TOP})` : undefined,
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-surface)",
          flexShrink: 0,
        }}
      >
        {!isMobile && showSidebarButton}
        {onClose && (
          <PageNavButton
            label={backName.text}
            noTranslate={backName.noTranslate}
            // A phone's header also holds the chat switcher: a short Back
            // leaves room for the names.
            narrow={isMobile}
            onClick={onClose}
            data-human-chat-back=""
          />
        )}
        {isMobile && showSidebarButton}
        {switcher ??
          (peerId !== null ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
              }}
            >
              <GhostGraphic
                variant={usersById.get(peerId)?.avatarVariant ?? "classic"}
                color={
                  usersById.get(peerId)?.avatarColor ??
                  defaultGhostColorForUserId(peerId)
                }
                size={16}
                animated={false}
                shadow={false}
              />
              <span
                {...noTranslate()}
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  color: "var(--text-primary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {peer.name}
              </span>
            </span>
          ) : (
            <span
              {...(roomId !== LOBBY_ROOM_ID ? noTranslate() : {})}
              style={{
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                color: "var(--text-primary)",
                fontFamily: "var(--font-ui)",
              }}
            >
              {roomTitle}
            </span>
          ))}
        {peerId !== null ? (
          <>
            {!peerRemoved &&
              onlineUserIds.includes(peerId) &&
              (isMobile ? (
                // A phone's header is narrow: a green dot leaves the room to
                // the name.
                <span
                  role="img"
                  data-peer-online=""
                  title={t("humanChat.online")}
                  aria-label={t("humanChat.online")}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: "var(--green)",
                    flexShrink: 0,
                  }}
                />
              ) : (
                <span
                  data-peer-online=""
                  style={{ fontSize: 11, color: "var(--green)" }}
                >
                  {t("humanChat.online")}
                </span>
              ))}
            <span style={{ flex: 1 }} />
            {amOwner && !peerRemoved && peer.live && onOpenMemberSettings && (
              <button
                type="button"
                data-member-settings=""
                onClick={() => onOpenMemberSettings(peerId)}
                title={t("humanChat.memberSettings", { name: peer.name })}
                aria-label={t("humanChat.memberSettings", {
                  name: peer.name,
                })}
                style={headerIconBtn}
              >
                {SettingsIcon}
              </button>
            )}
          </>
        ) : (
          <>
            <span
              data-online-count
              style={{
                // On one line with the title: the title ellipsizes first.
                whiteSpace: "nowrap",
                flexShrink: 0,
                fontSize: 11,
                color: "var(--text-ghost)",
                marginLeft: "auto",
              }}
            >
              {t("membersChat.online", {
                count: formatNumber(language, totalOnlineUsers),
              })}
            </span>
            <span style={{ display: "inline-flex", alignItems: "center" }}>
              {online.slice(0, isMobile ? 3 : 8).map((u, i) => (
                <span
                  key={u.id}
                  {...noTranslate()}
                  title={u.name}
                  style={{
                    display: "inline-flex",
                    marginLeft: i === 0 ? 0 : -4,
                  }}
                >
                  <GhostGraphic
                    variant={u.avatarVariant}
                    color={u.avatarColor}
                    size={14}
                    animated={false}
                    shadow={false}
                  />
                </span>
              ))}
            </span>
          </>
        )}
      </div>

      {membersChat.pinned?.[0] ? (
        <PinnedMessageStrip
          key={membersChat.pinned[0].id}
          message={membersChat.pinned[0]}
          count={membersChat.pinned.length}
          author={describeMembersChatAuthor(membersChat.pinned[0], t).label}
          fileBase={chatApi.filesBase}
          loaded={loadedMessageIds.has(membersChat.pinned[0].id)}
          onJump={() => jumpTo(membersChat.pinned![0].id)}
          onUnpin={() => setPinned(membersChat.pinned![0].id, false)}
        />
      ) : (
        // full_state's count holds the bar's place until the page brings
        // the pins (a 1:1 chat has none).
        membersChat.pinned === undefined &&
        !loadFailed &&
        roomId !== null &&
        (membersChat.pinCount ?? 0) > 0 && (
          <PinnedMessageStrip count={membersChat.pinCount!} />
        )
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onCopy={copySelectionAsPlainText}
        data-members-chat-list
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "4px 10px",
        }}
      >
        {hasMore && (
          <div
            style={{
              textAlign: "center",
              padding: "10px 0 0",
              fontSize: 11,
              color: "var(--text-ghost)",
            }}
          >
            {loadingOlder ? (
              t("membersChat.loadingOlder")
            ) : (
              <button
                onClick={loadOlder}
                style={{
                  background: secondaryFill,
                  border: secondaryBorder,
                  borderRadius: 6,
                  color: "var(--text-muted)",
                  fontSize: 11,
                  padding: "3px 10px",
                  cursor: "pointer",
                }}
              >
                {t("membersChat.loadOlder")}
              </button>
            )}
          </div>
        )}
        {!loaded && !loadFailed && messages.length === 0 && <HeldMessages />}
        {loaded && messages.length === 0 && (
          <div
            style={{
              padding: "40px 0",
              textAlign: "center",
              color: "var(--text-ghost)",
              fontSize: 12,
            }}
          >
            {t("membersChat.empty")}
          </div>
        )}
        {messages.map((m, index) => {
          const continuation = continuesMembersChatAuthor(
            messages[index - 1],
            m,
          );
          const author = describeMembersChatAuthor(m, t);
          const mine = me !== null && m.userId === me;
          const time = formatWhen(language, m.timestamp);
          // A post from a sender with limited access is data for agents;
          // people see why.
          const limited = m.limited ? ` · ${t("membersChat.limited")}` : "";
          const label = `${author.label}${limited} · ${time}${m.editedAt ? t("membersChat.edited") : ""}`;
          if (editingId === m.id) {
            return (
              <div key={m.id} id={`members-chat-${m.id}`} tabIndex={-1}>
                <EditableUserMessage
                  content={m.content}
                  entryId={m.id}
                  isMobile={isMobile}
                  username={author.label}
                  onCancel={() => setEditingId(null)}
                  onSubmit={submitEdit}
                />
              </div>
            );
          }
          const user = usersById.get(m.userId);
          const avatar: ReactNode =
            m.kind === "user" ? (
              <span
                data-author-ghost
                style={{
                  display: "inline-flex",
                  verticalAlign: "middle",
                  marginRight: 6,
                  position: "relative",
                  top: -1,
                }}
              >
                <GhostGraphic
                  variant={user?.avatarVariant ?? "classic"}
                  color={
                    user?.avatarColor ?? defaultGhostColorForUserId(m.userId)
                  }
                  size={11}
                  animated={false}
                  shadow={false}
                />
              </span>
            ) : null;
          // In a 1:1 chat only your own: an owner has no reach there.
          const canDelete = mine || (amOwner && roomId !== null);
          return (
            <div key={m.id} id={`members-chat-${m.id}`} tabIndex={-1}>
              <UserMessage
                beforeContent={
                  m.replyTo && (
                    <ReplyQuote
                      reply={m.replyTo}
                      onJump={
                        loadedMessageIds.has(m.replyTo.id)
                          ? () => jumpTo(m.replyTo!.id)
                          : undefined
                      }
                    />
                  )
                }
                content={m.content}
                renderedContent={<InlineMarkdown content={m.content} />}
                isMobile={isMobile}
                username={label}
                variant="members-chat"
                hideAuthor={continuation}
                inlineAccessory={
                  <ThumbsUpReaction
                    active={(m.thumbsUp ?? []).some(
                      // An agent's thumb is its own, not its manager's.
                      (r) => r.userId === me && !r.agentId,
                    )}
                    names={(m.thumbsUp ?? []).map(
                      (r) => describeMembersChatAuthor(r, t).label,
                    )}
                    isMobile={isMobile}
                    onChange={(active) => setThumbsUp(m.id, active)}
                  />
                }
                title={label}
                fromNonHuman={author.nonHuman}
                attachments={m.attachments}
                fileBase={chatApi.filesBase}
                avatar={avatar}
                editTitle={t("common.edit")}
                extraActions={
                  <MessageActions>
                    {(close) => (
                      <>
                        <MenuItem
                          label={t("membersChat.reply")}
                          attrs={{ "data-members-chat-action": "reply" }}
                          onClick={() => {
                            close();
                            setReplyingTo(m);
                            textareaRef.current?.focus();
                          }}
                        />
                        {chatApi.setPinned && (
                          <MenuItem
                            label={t(
                              m.pinnedAt === undefined
                                ? "membersChat.pin"
                                : "membersChat.unpin",
                            )}
                            attrs={{ "data-members-chat-action": "pin" }}
                            onClick={() => {
                              close();
                              setPinned(m.id, m.pinnedAt === undefined);
                            }}
                          />
                        )}
                        {mine && (
                          <MenuItem
                            label={t("common.edit")}
                            attrs={{ "data-members-chat-action": "edit" }}
                            onClick={() => {
                              close();
                              setEditingId(m.id);
                            }}
                          />
                        )}
                        {canDelete && (
                          <MenuItem
                            label={t(
                              deleteStep.armed === m.id
                                ? "common.confirmQuestion"
                                : "common.delete",
                            )}
                            danger
                            attrs={{ "data-members-chat-action": "delete" }}
                            confirmProps={deleteStep.bind(m.id)}
                            onClick={() =>
                              deleteStep.confirm(m.id, () => {
                                close();
                                remove(m.id);
                              })
                            }
                          />
                        )}
                      </>
                    )}
                  </MessageActions>
                }
              />
            </div>
          );
        })}
      </div>

      <div
        style={{
          position: "relative",
          // On a phone the box above the message row gives way (composer-above.ts).
          ...(isMobile
            ? { display: "flex", flexDirection: "column", minHeight: 0 }
            : { flexShrink: 0 }),
          padding: isMobile ? "10px 12px 10px 11px" : "10px 18px 10px 11px",
          paddingBottom: isMobile
            ? "calc(10px + env(safe-area-inset-bottom, 0px))"
            : undefined,
          borderTop: draggingOver
            ? "2px solid var(--green)"
            : "2px solid var(--border-strong)",
          background: draggingOver ? "var(--bg-hover)" : "var(--bg-surface)",
          transition: "background 0.15s, border-color 0.15s",
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => addFiles(e.target.files)}
        />
        <div data-composer-above="" style={composerAboveStyle(isMobile)}>
          {replyingTo && (
            <div
              data-members-chat-composer-quote
              style={{ display: "flex", alignItems: "center", gap: 8 }}
            >
              <ReplyQuote
                reply={{
                  id: replyingTo.id,
                  userName: replyingTo.userName,
                  excerpt: membersChatExcerpt(
                    replyingTo.content,
                    replyingTo.attachments,
                  ),
                }}
              />
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                aria-label={t("membersChat.cancelReply")}
                title={t("membersChat.cancelReply")}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  padding: 8,
                }}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d="m4 4 8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
          )}
          {(error || loadFailed) && (
            <div
              role="alert"
              style={{
                marginBottom: 8,
                color: "var(--red-text)",
                fontSize: isMobile ? 12 : 11,
              }}
            >
              {error ? chatErrorText(error, t) : t("membersChat.loadFailed")}
              {loadFailed && onRetry && (
                <button
                  onClick={onRetry}
                  style={{
                    marginLeft: 8,
                    padding: "8px 12px",
                    background: "var(--bg-code)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    cursor: "pointer",
                  }}
                >
                  {t("membersChat.retry")}
                </button>
              )}
            </div>
          )}
          {!peerRemoved && staged.length > 0 && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                marginBottom: 8,
              }}
            >
              {staged.map((att) => (
                <div
                  key={att.id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 8px",
                    borderRadius: 6,
                    background: att.error ? "var(--red-bg)" : "var(--bg-hover)",
                    border: `1px solid ${att.error ? "var(--red)" : "var(--border)"}`,
                    fontSize: isMobile ? 13 : 11,
                    fontFamily: "var(--font-ui)",
                    color: att.error
                      ? "var(--red-text)"
                      : "var(--text-secondary)",
                    maxWidth: "100%",
                  }}
                >
                  {att.mediaType.startsWith("image/")
                    ? "🖼️"
                    : att.mediaType === "application/pdf"
                      ? "📄"
                      : "📎"}
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: 150,
                    }}
                  >
                    {att.originalName}
                  </span>
                  {att.uploading && (
                    <span style={{ color: "var(--text-ghost)" }}>
                      {t("membersChat.uploading")}
                    </span>
                  )}
                  {att.error && (
                    <span style={{ fontSize: isMobile ? 11 : 10 }}>
                      {chatErrorText(att.error, t)}
                    </span>
                  )}
                  <button
                    onClick={() =>
                      setStaged((prev) => prev.filter((s) => s.id !== att.id))
                    }
                    style={{
                      background: "none",
                      border: "none",
                      color: att.error
                        ? "var(--red-text)"
                        : "var(--text-ghost)",
                      cursor: "pointer",
                      padding: "0 2px",
                      fontSize: 14,
                      lineHeight: 1,
                      flexShrink: 0,
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        {peerRemoved ? (
          <div
            data-peer-removed=""
            style={{
              color: "var(--text-dim)",
              fontSize: isMobile ? 13 : 12,
              padding: "4px 2px",
            }}
          >
            {t("humanChat.peerRemoved")}
          </div>
        ) : (
          <>
            <div
              data-chat-input-row=""
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                flexShrink: 0,
              }}
            >
              <button
                onClick={() => fileInputRef.current?.click()}
                style={composerToolBtn}
                title={t("logView.attachFiles")}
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
              <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
                <textarea
                  ref={textareaRef}
                  // As in an agent chat: opening a chat puts the caret in its
                  // box, except where focus opens the on-screen keyboard.
                  autoFocus={!touchPrimary}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    fitComposer(e.target, isMobile);
                  }}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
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
                  }}
                  placeholder={
                    peerId !== null
                      ? t("humanChat.placeholder", { name: peer.name })
                      : t("membersChat.placeholder")
                  }
                  rows={1}
                  style={{
                    width: "100%",
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    color: "var(--text-secondary)",
                    fontFamily: "var(--font-ui)",
                    fontSize: isMobile ? COMPOSER_MOBILE_FONT_SIZE : 13,
                    caretColor: "var(--green)",
                    resize: "none",
                    padding: "0 0 4px",
                    lineHeight: "20px",
                    maxHeight: composerMaxHeight(isMobile),
                    overflowY: "auto",
                  }}
                />
                {input.length >= COUNTER_FROM && (
                  <span
                    style={{
                      position: "absolute",
                      right: 0,
                      bottom: -2,
                      fontSize: 10,
                      color:
                        input.length > MEMBERS_CHAT_MAX_CHARS
                          ? "var(--red-text)"
                          : "var(--text-ghost)",
                    }}
                  >
                    {formatNumber(language, input.length)}/
                    {formatNumber(language, MEMBERS_CHAT_MAX_CHARS)}
                  </span>
                )}
              </div>
              {(touchPrimary || isMobile) && (
                <button
                  onClick={handleSend}
                  disabled={!canSend}
                  style={{
                    flexShrink: 0,
                    alignSelf: "flex-end",
                    height: 32,
                    padding: "0 12px",
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    background: canSend ? "var(--accent-bg)" : "transparent",
                    color: canSend ? "var(--accent-text)" : "var(--text-ghost)",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: canSend ? "pointer" : "default",
                  }}
                >
                  {t("common.send")}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// The list's place while the first page loads: message-shaped rows,
// dimmed, filling the list (UI rule: a view keeps its layout while it loads).
function HeldMessages() {
  const bar = (width: string, height: number) => (
    <div
      style={{
        width,
        height,
        borderRadius: 4,
        background: "var(--border)",
      }}
    />
  );
  return (
    <div
      aria-busy="true"
      style={{ height: "100%", overflow: "hidden", opacity: 0.6 }}
    >
      {HELD_ROW_WIDTHS.map((width, i) => (
        <div
          key={i}
          style={{ display: "flex", gap: 8, padding: "8px 0", minHeight: 42 }}
        >
          <div
            style={{
              width: 20,
              height: 20,
              flexShrink: 0,
              borderRadius: "50%",
              background: "var(--border)",
            }}
          />
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              paddingTop: 3,
            }}
          >
            {bar("120px", 10)}
            {bar(width, 12)}
          </div>
        </div>
      ))}
    </div>
  );
}

const HELD_ROW_WIDTHS = [
  "55%",
  "70%",
  "40%",
  "65%",
  "50%",
  "75%",
  "45%",
  "60%",
];

const EMPTY_CHAT: MembersChatState = {
  messages: [],
  hasMore: false,
  loaded: false,
  readPointer: null,
  unread: 0,
};

type ChatError = {
  key: Extract<PlainMessageKey, `membersChat.${string}`>;
  // Absent: the key says all there is.
  reason?: ErrorReason;
  status?: number;
};

function chatError(err: unknown, key: ChatError["key"]): ChatError {
  if (err instanceof ApiError && err.code === "upload_failed")
    return { key, status: err.status };
  return { key, reason: errorReason(err) };
}

function chatErrorText(error: ChatError, t: Translator["t"]): string {
  const fallback = t(error.key);
  const message =
    error.status !== undefined
      ? t("membersChat.uploadStatus", { status: error.status })
      : error.reason
        ? reasonText(t, error.reason, "")
        : "";
  return message ? `${fallback}: ${message}` : fallback;
}
