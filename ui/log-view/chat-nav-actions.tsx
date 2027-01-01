// The buttons of the chat's header, and what the Copy menu does.
import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import type { LogEntry } from "../../shared/types.ts";
import { CHAT_BAR_TWINS } from "../chat-sidebar.ts";
import type { NavAction } from "../components/NavActions.tsx";
import {
  AgentIcon,
  CheckIcon,
  CopyIcon,
  EditorIcon,
  EndConversationIcon,
  TasksIcon,
  TerminalIcon,
} from "../components/NavIcons.tsx";
import {
  getChatCopyFormat,
  getUsername,
  setChatCopyFormat,
} from "../device-settings.ts";
import { useTwinFade } from "../hooks/useTwinFade.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { isTouchPrimary } from "../touch-primary.ts";
import {
  buildChatHtml,
  chatExportFileName,
  collectExportCss,
  downloadHtml,
  fetchImageAsDataUrl,
  snapshotChatEntries,
} from "./chat-export.ts";
import type { useChatTranscript } from "./ChatTranscript.tsx";
import type { useLoadRest } from "./load-rest.ts";
import {
  chatCopyEntries,
  chatCopyText,
  type ChatCopyScope,
} from "./chat-copy.ts";
import type { ChatCopyFormat } from "./plain-copy.ts";
import type { useSidePanels } from "./side-panels.tsx";

// Copies the chat, or saves it as an HTML file, in the format picked last.
export function useChatCopy(
  agentName: string,
  logs: LogEntry[],
  scrollRef: RefObject<HTMLElement | null>,
  setExportView: ReturnType<typeof useChatTranscript>["setExportView"],
) {
  const i18n = useI18n();
  const { sessionContext } = useAppState();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Markdown, Plain text or HTML file, remembered per browser.
  const [copyFormat, setCopyFormat] = useState(getChatCopyFormat);
  const pickCopyFormat = useCallback((format: ChatCopyFormat) => {
    setCopyFormat(format);
    setChatCopyFormat(format);
  }, []);

  const handleCopy = useCallback(
    async (scope: ChatCopyScope) => {
      if (copyFormat === "html") {
        const root = scrollRef.current;
        if (!root) return;
        const self = sessionContext?.username ?? getUsername();
        const ids = new Set(
          chatCopyEntries(logs, scope, self).map((entry) => entry.id),
        );
        // Before any await: the snapshot renders the export view and back
        // in this task.
        const entries = snapshotChatEntries(root, ids, setExportView);
        const at = Date.now();
        const html = await buildChatHtml({
          entries,
          title: agentName,
          exportedAt: at,
          language: i18n.language,
          theme: document.documentElement.getAttribute("data-theme") ?? "",
          themeMode:
            document.documentElement.getAttribute("data-theme-mode") ?? "",
          css: collectExportCss(document),
          fetchImage: fetchImageAsDataUrl,
        });
        downloadHtml(chatExportFileName(agentName, at), html);
        return;
      }
      const text = chatCopyText(i18n, logs, scope, {
        self: sessionContext?.username ?? getUsername(),
        agentName,
        format: copyFormat,
      });
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    },
    [
      i18n,
      logs,
      sessionContext?.username,
      agentName,
      copyFormat,
      scrollRef,
      setExportView,
    ],
  );

  return { copied, copyFormat, pickCopyFormat, handleCopy };
}

export function useChatNavActions({
  onOpenTasks,
  inboxAction,
  logs,
  rest,
  chatWhole,
  copy,
  canWrite,
  runSlashCommand,
  focusComposer,
  showAvatar,
  toggleAvatar,
  features,
  panels,
  sidebarOpen,
}: {
  onOpenTasks?: () => void;
  inboxAction: NavAction | null;
  logs: LogEntry[];
  rest: ReturnType<typeof useLoadRest>;
  chatWhole: boolean;
  copy: ReturnType<typeof useChatCopy>;
  // Whether the member may write to agents: End is a command to the agent.
  canWrite: boolean;
  runSlashCommand: (command: string) => boolean;
  focusComposer: () => void;
  showAvatar: boolean;
  toggleAvatar: () => void;
  features: { terminal: boolean; editor: boolean };
  panels: ReturnType<typeof useSidePanels>;
  sidebarOpen: boolean;
}): { desktop: NavAction[]; phone: NavAction[] } {
  const i18n = useI18n();
  const touchPrimary = useMemo(() => isTouchPrimary(), []);
  const { copied, copyFormat, pickCopyFormat, handleCopy } = copy;
  const { editorOpen, setEditorOpen, terminalOpen, setTerminalOpen } = panels;
  const lastExchangeReady =
    chatWhole || logs.some((entry) => entry.kind === "user_message");
  const baseAgentActions: NavAction[] = [
    ...(onOpenTasks
      ? [
          {
            id: "tasks",
            icon: TasksIcon,
            label: i18n.t("common.tasks"),
            title: i18n.t("nav.tasksShortcut"),
            onClick: onOpenTasks,
          },
        ]
      : []),
    ...(inboxAction ? [inboxAction] : []),
    ...(logs.length > 0
      ? [
          {
            id: "copy",
            icon: copied ? CheckIcon : CopyIcon,
            label: i18n.t(copied ? "common.copied" : "common.copy"),
            title: i18n.t("logView.nav.copyTitle"),
            onMenuOpen: rest.loadRest,
            menuNote: chatWhole ? undefined : (
              <div
                data-chat-rest-note
                style={{
                  padding: "6px 10px",
                  fontSize: 12,
                  color: "var(--text-faint)",
                }}
              >
                {i18n.t("logView.rest.copyWaits")}
              </div>
            ),
            menu: [
              {
                id: "messages",
                label: i18n.t("logView.nav.copyMessages"),
                disabled: !chatWhole,
                onClick: () => void handleCopy("messages"),
              },
              {
                id: "myMessages",
                label: i18n.t("logView.nav.copyMyMessages"),
                disabled: !chatWhole,
                onClick: () => void handleCopy("myMessages"),
              },
              {
                id: "everything",
                label: i18n.t("logView.nav.copyEverything"),
                disabled: !chatWhole,
                onClick: () => void handleCopy("everything"),
              },
              {
                id: "lastExchange",
                label: i18n.t("logView.nav.copyLastExchange"),
                disabled: !lastExchangeReady,
                onClick: () => void handleCopy("lastExchange"),
              },
              {
                id: "markdown",
                label: i18n.t("logView.nav.copyMarkdown"),
                checked: copyFormat === "markdown",
                onClick: () => pickCopyFormat("markdown"),
              },
              {
                id: "plain",
                label: i18n.t("logView.nav.copyPlainText"),
                checked: copyFormat === "plain",
                onClick: () => pickCopyFormat("plain"),
              },
              {
                id: "html",
                label: i18n.t("logView.nav.copyHtml"),
                checked: copyFormat === "html",
                onClick: () => pickCopyFormat("html"),
              },
            ],
            active: copied,
          },
        ]
      : []),
    // Always in the bar, inert with no conversation (Nil, 2026-09-16): a
    // control that appears and disappears reads as a broken layout.
    {
      id: "endConversation",
      icon: EndConversationIcon,
      label: i18n.t("logView.nav.endConversation"),
      title: i18n.t("logView.nav.endConversationTitle"),
      // The click focused End, which turns inert once the log empties: give
      // the focus back to the composer so the member types the next
      // conversation at once. Not on a touch screen, where focus opens the
      // keyboard.
      onClick: () => {
        if (runSlashCommand("/clear") && !touchPrimary) focusComposer();
      },
      disabled: logs.length === 0 || !canWrite,
    },
    // Agent settings open from a click on the shown avatar (Nil, 2026-11-11).
    {
      id: "viewAvatar",
      icon: AgentIcon,
      label: i18n.t("common.avatar"),
      onClick: toggleAvatar,
      active: showAvatar,
      title: i18n.t("logView.nav.avatarTitle"),
    },
  ];

  const desktopAgentActions: NavAction[] = (() => {
    let acts = baseAgentActions;
    if (features.editor) {
      acts = [
        ...acts,
        {
          id: "editor",
          icon: EditorIcon,
          label: i18n.t("logView.nav.editor"),
          onClick: () => setEditorOpen((v) => !v),
          active: editorOpen,
          title: i18n.t("logView.nav.editorTitle"),
        },
      ];
    }
    if (features.terminal) {
      acts = [
        ...acts,
        {
          id: "terminal",
          icon: TerminalIcon,
          label: i18n.t("common.terminal"),
          onClick: () => setTerminalOpen((v) => !v),
          active: terminalOpen,
          title: i18n.t("logView.nav.terminalTitle"),
        },
      ];
    }
    return acts;
  })();
  const chatBarActions = useTwinFade(
    sidebarOpen,
    desktopAgentActions,
    CHAT_BAR_TWINS,
  );

  // Mobile overflow menu - adds Editor and Terminal entries when their
  // features are enabled. The flow mirrors desktop (full-screen overlay
  // instead of a side panel - see PhoneSidePanels).
  const mobileAgentActions: NavAction[] = (() => {
    let acts = baseAgentActions;
    if (features.editor) {
      acts = [
        ...acts,
        {
          id: "editor",
          icon: EditorIcon,
          label: i18n.t(
            editorOpen ? "panels.editor.close" : "logView.nav.editor",
          ),
          onClick: () => setEditorOpen((v) => !v),
          active: editorOpen,
        },
      ];
    }
    if (features.terminal) {
      acts = [
        ...acts,
        {
          id: "terminal",
          icon: TerminalIcon,
          label: i18n.t(
            terminalOpen ? "panels.terminal.close" : "common.terminal",
          ),
          onClick: () => setTerminalOpen((v) => !v),
          active: terminalOpen,
        },
      ];
    }
    return acts;
  })();

  return { desktop: chatBarActions, phone: mobileAgentActions };
}
