// The terminal and the editor beside the chat (over it on a phone).
import { useCallback, useEffect, useRef, useState } from "react";
import { lazyComponent } from "../lazy-component.tsx";
import { PHONE_TOP } from "../safe-area.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { PanelResizer } from "./PanelResizer.tsx";

// The terminal and editor libraries load when a panel first opens, not with
// the office.
const TerminalPanel = lazyComponent(() =>
  import("./TerminalPanel.tsx").then((m) => m.TerminalPanel),
);
const EditorPanel = lazyComponent(() =>
  import("./EditorPanel.tsx").then((m) => m.EditorPanel),
);

// Side panel size constraints. Mins below differ between terminal and editor
// because the editor's tab strip + line numbers need more horizontal room
// before content starts wrapping uselessly.
const PANEL_MIN = { terminal: 300, editor: 380 } as const;
const PANEL_MAX = { terminal: 1000, editor: 1200 } as const;
// The chat column always keeps at least this many pixels regardless of how
// far the member drags the panel. Window-resize clamping shrinks the panel
// rather than letting the chat dip below this floor.
const CHAT_COLUMN_FLOOR = 300;

function readPanelWidth(kind: "terminal" | "editor", fallback: number): number {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(`isomux:panel-width:${kind}`);
    if (raw === null) return fallback;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.max(PANEL_MIN[kind], Math.min(PANEL_MAX[kind], n));
  } catch {
    return fallback;
  }
}

function writePanelWidth(kind: "terminal" | "editor", width: number): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      `isomux:panel-width:${kind}`,
      String(Math.round(width)),
    );
  } catch {}
}

type PanelFeatures = { terminal: boolean; editor: boolean };

// The open panel of one agent, the panel widths, and what an open panel does
// first. LogView calls it, and puts shellRef on the chat's outer box.
export function useSidePanels(agentId: string, features: PanelFeatures) {
  const {
    isMobile,
    sidePanels,
    pendingEditorPaths,
    pendingTerminalCommands,
    quietTerminalCommands,
    autoOpen,
  } = useAppState();
  const dispatch = useDispatch();
  // Side panel state (terminal vs editor vs none) lives in the store keyed
  // by agent id so it survives LogView remount on agent switch. Toggling a
  // panel dispatches set_side_panel; opening one closes the other.
  const sidePanel = sidePanels.get(agentId) ?? null;
  const terminalOpen = sidePanel === "terminal";
  const editorOpen = sidePanel === "editor";
  const [terminalWidth, setTerminalWidth] = useState<number>(() =>
    readPanelWidth("terminal", 500),
  );
  const [editorWidth, setEditorWidth] = useState<number>(() =>
    readPanelWidth("editor", 600),
  );
  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const commitTerminalWidth = useCallback((w: number) => {
    setTerminalWidth(w);
    writePanelWidth("terminal", w);
  }, []);
  const commitEditorWidth = useCallback((w: number) => {
    setEditorWidth(w);
    writePanelWidth("editor", w);
  }, []);
  // The chat's own width, not the window's: the desktop chat sidebar takes a
  // column beside it (ui/components/ChatSidebar.tsx).
  const shellRef = useRef<HTMLDivElement>(null);
  const shellWidth = useCallback(
    () => shellRef.current?.clientWidth || window.innerWidth,
    [],
  );
  // Live max: reading the width at call time so a resize mid-drag is
  // reflected immediately (vs a value captured at mousedown).
  const getTerminalMax = useCallback(() => {
    return Math.max(
      PANEL_MIN.terminal,
      Math.min(PANEL_MAX.terminal, shellWidth() - CHAT_COLUMN_FLOOR),
    );
  }, [shellWidth]);
  const getEditorMax = useCallback(() => {
    return Math.max(
      PANEL_MIN.editor,
      Math.min(PANEL_MAX.editor, shellWidth() - CHAT_COLUMN_FLOOR),
    );
  }, [shellWidth]);
  // Resize clamp: when the window shrinks, or the sidebar opens, so far that
  // the panel + min chat column would overflow, shrink the panel.
  useEffect(() => {
    function clamp() {
      const maxAllowed = Math.max(
        PANEL_MIN.terminal,
        shellWidth() - CHAT_COLUMN_FLOOR,
      );
      setTerminalWidth((w) => (w > maxAllowed ? maxAllowed : w));
      const maxAllowedEditor = Math.max(
        PANEL_MIN.editor,
        shellWidth() - CHAT_COLUMN_FLOOR,
      );
      setEditorWidth((w) => (w > maxAllowedEditor ? maxAllowedEditor : w));
    }
    window.addEventListener("resize", clamp);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(clamp);
    if (shellRef.current) observer?.observe(shellRef.current);
    clamp();
    return () => {
      window.removeEventListener("resize", clamp);
      observer?.disconnect();
    };
  }, [shellWidth]);
  // First-render flag so we can tell "user just toggled the terminal open"
  // from "agent-switch restored a previously-open terminal" - only the
  // former should grab keyboard focus from the chat textarea.
  const isFirstRenderRef = useRef(true);
  useEffect(() => {
    isFirstRenderRef.current = false;
  }, []);
  const terminalAutoFocus = !isFirstRenderRef.current;
  const setTerminalOpen = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      const prev = sidePanels.get(agentId) === "terminal";
      const next = typeof value === "function" ? value(prev) : value;
      dispatch({
        type: "set_side_panel",
        agentId,
        panel: next ? "terminal" : null,
      });
    },
    [dispatch, agentId, sidePanels],
  );
  const setEditorOpen = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      const prev = sidePanels.get(agentId) === "editor";
      const next = typeof value === "function" ? value(prev) : value;
      dispatch({
        type: "set_side_panel",
        agentId,
        panel: next ? "editor" : null,
      });
    },
    [dispatch, agentId, sidePanels],
  );
  // Path to focus when the editor is opened or re-targeted, and the command
  // the terminal panel sends after it receives the first owner event. Both
  // live in the store per agent, so an ask card on the Inbox can set them
  // before this chat mounts; the panel clears each once it has used it.
  const editorInitialPath = pendingEditorPaths.get(agentId) ?? null;
  const pendingTerminalCommand = pendingTerminalCommands.get(agentId) ?? null;
  const openInEditor = useCallback(
    (path: string) => dispatch({ type: "open_in_editor", agentId, path }),
    [dispatch, agentId],
  );
  const copyToTerminal = useCallback(
    (command: string) =>
      dispatch({ type: "copy_to_terminal", agentId, command }),
    [dispatch, agentId],
  );
  const terminalQuiet = quietTerminalCommands.has(agentId);
  // An agent's card sent with `open: true` (task 043bf145) does what its
  // button does, once, while this chat is on screen. A request from before
  // this view mounted is never acted on. It leaves the card alone when the
  // member is typing where the open would land: in a side panel (one per
  // agent, so either open replaces it), or, on a phone, in any text field,
  // which the full-screen panel would cover.
  const autoOpenSeenRef = useRef(autoOpen?.seq ?? 0);
  useEffect(() => {
    if (!autoOpen || autoOpen.seq === autoOpenSeenRef.current) return;
    autoOpenSeenRef.current = autoOpen.seq;
    if (autoOpen.agentId !== agentId) return;
    const focused = document.activeElement as HTMLElement | null;
    const typing = isMobile
      ? !!focused &&
        (focused.tagName === "INPUT" ||
          focused.tagName === "TEXTAREA" ||
          focused.isContentEditable)
      : !!focused?.closest("[data-side-panel]");
    if (typing) return;
    const { target } = autoOpen;
    if (target.kind === "editor") {
      if (features.editor) openInEditor(target.path);
    } else if (features.terminal) {
      dispatch({
        type: "copy_to_terminal",
        agentId,
        command: target.command,
        quiet: true,
      });
    }
  }, [
    autoOpen,
    agentId,
    isMobile,
    features.editor,
    features.terminal,
    openInEditor,
    dispatch,
  ]);
  const handleTerminalCommandHandled = useCallback(
    () => dispatch({ type: "terminal_command_handled", agentId }),
    [dispatch, agentId],
  );
  const handleEditorPathOpened = useCallback(
    () => dispatch({ type: "editor_path_opened", agentId }),
    [dispatch, agentId],
  );

  // Ctrl+` to toggle terminal panel
  useEffect(() => {
    function handleTerminalShortcut(e: KeyboardEvent) {
      if (isMobile || !features.terminal) return;
      if (e.key === "`" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setTerminalOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", handleTerminalShortcut);
    return () => window.removeEventListener("keydown", handleTerminalShortcut);
  }, [isMobile, features.terminal, setTerminalOpen]);

  // Ctrl+E to toggle editor panel. Sharing the side slot with the terminal -
  // opening one closes the other for v1 (40% width × two panels would crush
  // the chat).
  useEffect(() => {
    function handleEditorShortcut(e: KeyboardEvent) {
      if (isMobile || !features.editor) return;
      if (
        e.key === "e" &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey
      ) {
        // Only intercept when no editor input is focused - Ctrl+E is also
        // "go to end of line" in the textarea on some platforms.
        const tag = (document.activeElement?.tagName ?? "").toLowerCase();
        if (tag === "textarea" || tag === "input") return;
        e.preventDefault();
        setEditorOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", handleEditorShortcut);
    return () => window.removeEventListener("keydown", handleEditorShortcut);
  }, [isMobile, features.editor, setEditorOpen]);

  return {
    shellRef,
    terminalOpen,
    setTerminalOpen,
    terminalWidth,
    terminalContainerRef,
    getTerminalMax,
    commitTerminalWidth,
    terminalAutoFocus,
    terminalQuiet,
    pendingTerminalCommand,
    handleTerminalCommandHandled,
    copyToTerminal,
    editorOpen,
    setEditorOpen,
    editorWidth,
    editorContainerRef,
    getEditorMax,
    commitEditorWidth,
    editorInitialPath,
    handleEditorPathOpened,
    openInEditor,
  };
}

type SidePanelsProps = {
  agentId: string;
  features: PanelFeatures;
  panels: ReturnType<typeof useSidePanels>;
  // Both add a block of text to the chat's draft. No onCite: no Cite pill.
  onSendToChat: (text: string) => void;
  onCite?: (block: string) => void;
};

export function DesktopSidePanels({
  agentId,
  features,
  panels,
  onSendToChat,
  onCite,
}: SidePanelsProps) {
  const { isMobile } = useAppState();
  const {
    terminalOpen,
    setTerminalOpen,
    terminalWidth,
    terminalContainerRef,
    getTerminalMax,
    commitTerminalWidth,
    terminalAutoFocus,
    terminalQuiet,
    pendingTerminalCommand,
    handleTerminalCommandHandled,
    editorOpen,
    setEditorOpen,
    editorWidth,
    editorContainerRef,
    getEditorMax,
    commitEditorWidth,
    editorInitialPath,
    handleEditorPathOpened,
  } = panels;
  return (
    <>
      {features.terminal && !isMobile && terminalOpen && (
        <div
          ref={terminalContainerRef}
          data-side-panel=""
          style={{
            width: terminalWidth,
            flexShrink: 0,
            position: "relative",
          }}
        >
          <PanelResizer
            panelRef={terminalContainerRef}
            min={PANEL_MIN.terminal}
            getMax={getTerminalMax}
            onCommit={commitTerminalWidth}
          />
          <TerminalPanel
            agentId={agentId}
            onClose={() => setTerminalOpen(false)}
            autoFocus={terminalAutoFocus && !terminalQuiet}
            quiet={terminalQuiet}
            onSendToChat={onSendToChat}
            pendingCommand={pendingTerminalCommand}
            onCommandHandled={handleTerminalCommandHandled}
          />
        </div>
      )}
      {features.editor && !isMobile && editorOpen && (
        <div
          ref={editorContainerRef}
          data-side-panel=""
          style={{ width: editorWidth, flexShrink: 0, position: "relative" }}
        >
          <PanelResizer
            panelRef={editorContainerRef}
            min={PANEL_MIN.editor}
            getMax={getEditorMax}
            onCommit={commitEditorWidth}
          />
          <EditorPanel
            agentId={agentId}
            initialPath={editorInitialPath}
            onClose={() => setEditorOpen(false)}
            onPathOpened={handleEditorPathOpened}
            onCite={onCite}
          />
        </div>
      )}
    </>
  );
}

// Mobile side panel: full-screen overlay above the chat column. The
// outer LogView is position:fixed and fills the visible area on
// mobile, so this absolute child inherits it via height: 100% - when
// the soft keyboard opens the shell shrinks and we shrink with it.
// paddingTop honors the safe-area inset so the panel header
// clears the camera notch / Dynamic Island on iOS.
export function PhoneSidePanels({
  agentId,
  features,
  panels,
  onSendToChat,
  onCite,
}: SidePanelsProps) {
  const { isMobile } = useAppState();
  const {
    terminalOpen,
    setTerminalOpen,
    terminalAutoFocus,
    terminalQuiet,
    pendingTerminalCommand,
    handleTerminalCommandHandled,
    editorOpen,
    setEditorOpen,
    editorInitialPath,
    handleEditorPathOpened,
  } = panels;
  return (
    <>
      {isMobile && features.terminal && terminalOpen && (
        <div
          data-side-panel=""
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "100%",
            paddingTop: PHONE_TOP,
            boxSizing: "border-box",
            background: "var(--bg-base)",
            zIndex: 30,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <TerminalPanel
            agentId={agentId}
            onClose={() => setTerminalOpen(false)}
            autoFocus={terminalAutoFocus && !terminalQuiet}
            quiet={terminalQuiet}
            mobile
            pendingCommand={pendingTerminalCommand}
            onCommandHandled={handleTerminalCommandHandled}
            // On mobile the terminal is a full-screen overlay covering the
            // composer, so also close it - otherwise the insert would be
            // invisible and the tap would appear to do nothing.
            onSendToChat={(text) => {
              onSendToChat(text);
              setTerminalOpen(false);
            }}
          />
        </div>
      )}
      {isMobile && features.editor && editorOpen && (
        <div
          data-side-panel=""
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "100%",
            // Symmetric notch + home-indicator insets so the editor chrome
            // never sits under the camera island or the home bar. The editor
            // has no soft-key bar (CodeMirror 6 handles touch input natively),
            // so we don't need the keyboard-aware bottom-pad gymnastics that
            // TerminalPanel does.
            paddingTop: PHONE_TOP,
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
            boxSizing: "border-box",
            background: "var(--bg-base)",
            zIndex: 30,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <EditorPanel
            agentId={agentId}
            initialPath={editorInitialPath}
            onClose={() => setEditorOpen(false)}
            onPathOpened={handleEditorPathOpened}
            // Full-screen overlay over the composer: close it, as the
            // terminal does, so the inserted cite is visible.
            onCite={
              onCite &&
              ((block) => {
                onCite(block);
                setEditorOpen(false);
              })
            }
            mobile
          />
        </div>
      )}
    </>
  );
}
