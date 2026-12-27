import { StatusShape } from "../components/StatusShape.tsx";
import { useEffect, useRef, useCallback, useState, useMemo } from "react";
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
} from "@codemirror/view";
import { recordingRedaction } from "../components/recording-codemirror.ts";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, closeBrackets } from "@codemirror/autocomplete";
import {
  syntaxHighlighting,
  defaultHighlightStyle,
} from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { go } from "@codemirror/lang-go";
import { oneDark } from "@codemirror/theme-one-dark";
import { addRawListener, removeRawListener } from "../ws.ts";
import { useAppState, useTheme } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { apiFetch, ApiError } from "../api.ts";
import type { ServerMessage } from "../../shared/types.ts";
import {
  getEditorState,
  setEditorState,
  setEditorViewState,
  type PersistedTab,
} from "./editor-state.ts";
import { tagLook } from "./AskTags.tsx";
import { citationBlock, citedLines } from "./cite.ts";
import { CiteSelectionButton } from "./CiteSelectionButton.tsx";
import { Markdown } from "./Markdown.tsx";
import { tintedFill, armedConfirmLook } from "../components/dialog-styles.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";

interface Tab {
  path: string;
  content: string;
  mtime: number;
  // Server-issued revision this buffer is based on. Compared against the
  // rev on external-change pushes and reconnect re-opens - unlike mtime, it
  // catches rollbacks and same-millisecond replaces (server-side signature
  // includes the inode).
  rev: number;
  language: string;
  size: number;
  dirty: boolean;
  // Save banner state. "stale": disk changed since we opened; user must
  // pick Overwrite or Reload. "external": file changed under us while we
  // hold a clean buffer (auto-reloaded already → null) or a dirty buffer
  // (banner: "Reload? lose edits"). "deleted": file is gone from disk -
  // nothing to reload; user picks Save-to-recreate or Close.
  banner:
    | null
    | { kind: "stale"; currentMtime: number }
    | { kind: "external"; mtime: number }
    | { kind: "deleted" }
    | { kind: "save_error"; message: string };
}

const TABS_KEY = (agentId: string) => `isomux:editor:tabs:${agentId}`;

function readTabs(agentId: string): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(TABS_KEY(agentId));
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((p): p is string => typeof p === "string");
  } catch {
    return [];
  }
}

function writeTabs(agentId: string, paths: string[]) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(TABS_KEY(agentId), JSON.stringify(paths.slice(0, 20)));
  } catch {}
}

// Most-recently-opened file paths, per agent, newest first. Distinct from
// TABS_KEY (currently-open tabs): recents survive a full close of every tab
// so the empty editor offers a one-click reopen. A fuller always-visible file
// browser is the separate, more ambitious file-nav sidebar -
// deliberately NOT built here; this is the lightweight quick-reopen affordance.
const RECENT_KEY = (agentId: string) => `isomux:editor:recent:${agentId}`;
const MAX_RECENT = 12;

function readRecent(agentId: string): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENT_KEY(agentId));
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((p): p is string => typeof p === "string")
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function writeRecent(agentId: string, paths: string[]) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      RECENT_KEY(agentId),
      JSON.stringify(paths.slice(0, MAX_RECENT)),
    );
  } catch {}
}

function languageExtension(language: string) {
  switch (language) {
    case "javascript":
      return [javascript({ jsx: true, typescript: true })];
    case "json":
      return [json()];
    case "markdown":
      return [markdown()];
    case "css":
      return [css()];
    case "html":
      return [html()];
    case "python":
      return [python()];
    case "rust":
      return [rust()];
    case "go":
      return [go()];
    default:
      return [];
  }
}

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}

function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "" : path.slice(0, i);
}

export function EditorPanel({
  agentId,
  initialPath,
  onClose,
  onPathOpened,
  onCite,
  mobile = false,
}: {
  agentId: string;
  initialPath: string | null;
  onClose: () => void;
  onPathOpened?: (path: string) => void;
  // Receives the citation block for the selected text; the "Cite" pill
  // shows only when this is set.
  onCite?: (block: string) => void;
  // When true, renders mobile-friendly chrome: a tab dropdown instead of an
  // overflowing tab strip, an explicit Save button (mobile has no Ctrl+S),
  // a hidden line-number gutter, no autocomplete popup, and contentAttributes
  // that disable iOS autocorrect/autocapitalize on the editable surface.
  mobile?: boolean;
}) {
  const { mode } = useTheme();
  const i18n = useI18n();
  const { sessionContext } = useAppState();
  // This tab's connectionId binds the editor file-watch to THIS socket: the GET
  // (open) and DELETE (close) carry it as X-Isomux-Connection-Id and
  // editor_external_change pushes back over it. Empty only before the first
  // session_context arrives - the editor isn't reachable that early.
  const connectionId = sessionContext?.connectionId ?? "";
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Where the "Cite" pill goes: the end of the selection, in viewport
  // coordinates. Null when nothing is selected or the editor has no focus.
  const [citeAt, setCiteAt] = useState<{
    rect: DOMRect;
    containerRect: DOMRect;
  } | null>(null);
  const langCompartmentRef = useRef<Compartment>(new Compartment());
  const themeCompartmentRef = useRef<Compartment>(new Compartment());
  const readonlyCompartmentRef = useRef<Compartment>(new Compartment());

  // Restore from the module-level store on mount so tabs and dirty buffers
  // survive LogView remount on agent switch. (LogView is keyed by agent id
  // in App.tsx, which fully unmounts the column on each switch - local
  // useState would lose the buffer.) Banner state is volatile, never
  // restored, so the user doesn't see a stale "stale-save" prompt that was
  // resolved before they navigated away.
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const persisted = getEditorState(agentId);
    if (!persisted) return [];
    return persisted.tabs.map((t) => ({
      path: t.path,
      content: t.content,
      mtime: t.mtime,
      rev: t.rev,
      language: t.language,
      size: t.size,
      dirty: t.dirty,
      banner: null,
    }));
  });
  const [activePath, setActivePath] = useState<string | null>(() => {
    return getEditorState(agentId)?.activePath ?? null;
  });
  const [pendingError, setPendingError] = useState<string | null>(null);
  // Recently-opened file paths (newest first), backed by localStorage so they
  // survive closing every tab and a full page reload. Surfaced in the empty
  // editor for one-click reopen.
  const [recentPaths, setRecentPaths] = useState<string[]>(() =>
    readRecent(agentId),
  );
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  // Markdown tabs showing the rendered preview instead of the editor. Per
  // tab and volatile: a reload or a closed tab opens in the editor again.
  const [previewPaths, setPreviewPaths] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const previewRef = useRef<HTMLDivElement>(null);
  // Set by the toggle so the focus follows it (and Ctrl+S has a target); a
  // tab switch that changes the mode does not move the focus.
  const focusAfterToggleRef = useRef(false);
  const tabMenuRef = useRef<HTMLDivElement>(null);
  const tabMenuButtonRef = useRef<HTMLButtonElement>(null);

  const tabsRef = useRef<Tab[]>([]);
  const activePathRef = useRef<string | null>(null);
  /* eslint-disable react-hooks/refs */
  tabsRef.current = tabs;
  activePathRef.current = activePath;
  /* eslint-enable react-hooks/refs */
  // Tracks the language currently installed in the lang compartment so the
  // sync effect only reconfigures when the buffer's language actually changes.
  const installedLangRef = useRef<string | null>(null);
  // Tracks whether the empty-editor read-only lock is installed, so we only
  // reconfigure the compartment on transitions (not every render).
  const readonlyInstalledRef = useRef<boolean>(false);
  const restoredPathRef = useRef<string | null>(null);
  const restoreFrameRef = useRef<number | null>(null);
  const restoringScrollRef = useRef(false);

  const setTabsAndPersist = useCallback(
    (updater: (prev: Tab[]) => Tab[]) => {
      setTabs((prev) => {
        const next = updater(prev);
        writeTabs(
          agentId,
          next.map((t) => t.path),
        );
        return next;
      });
    },
    [agentId],
  );

  // Mirror tabs + active path into the module store on every change so an
  // agent switch round-trip can restore them. Banner state is dropped on
  // purpose (see comment on the useState initializer).
  useEffect(() => {
    const snapshot: PersistedTab[] = tabs.map((t) => ({
      path: t.path,
      content: t.content,
      mtime: t.mtime,
      rev: t.rev,
      language: t.language,
      size: t.size,
      dirty: t.dirty,
    }));
    setEditorState(agentId, { tabs: snapshot, activePath });
  }, [agentId, tabs, activePath]);

  // Push a resolved path to the front of the recents MRU (deduped, capped).
  // Callers OPT IN via openPath's `recordRecent` flag - only genuine
  // user/agent opens (an edit request / initial requested open, a Recent
  // click) record. Hydration (tab restore), reconnect watch re-arm, and silent
  // external-change reloads call openPath too but must NOT record; the openPath
  // call site spells out that lifecycle exclusion.
  const recordRecent = useCallback(
    (path: string) => {
      setRecentPaths((prev) => {
        const next = [path, ...prev.filter((p) => p !== path)].slice(
          0,
          MAX_RECENT,
        );
        writeRecent(agentId, next);
        return next;
      });
    },
    [agentId],
  );

  // Open (or reload) a file: GET its content, (re)arm the watch on the resolved
  // path, and merge it into the tab list - keyed by the RESOLVED path the server
  // returns (so it matches editor_external_change). Replaces the editor_open WS
  // command + the editor_content / editor_open_error events (now .then / .catch).
  // By default a dirty buffer is preserved (agent-switch remounts re-fetch just
  // to re-arm the watch); pass discardDirty for the banner Reload buttons, which
  // exist precisely to throw the dirty buffer away in favor of disk.
  const openPath = useCallback(
    (
      path: string,
      opts?: { discardDirty?: boolean; recordRecent?: boolean },
    ) => {
      setPendingError(null);
      apiFetch<{
        path: string;
        content: string;
        mtime: number;
        language: string;
        size: number;
        rev: number;
      }>(
        "GET",
        `/api/agents/${agentId}/file?path=${encodeURIComponent(path)}`,
        undefined,
        { headers: { "X-Isomux-Connection-Id": connectionId } },
      )
        .then((m) => {
          setTabsAndPersist((prev) => {
            const idx = prev.findIndex((t) => t.path === m.path);
            if (idx >= 0) {
              const existing = prev[idx];
              const next = prev.slice();
              if (existing.dirty && !opts?.discardDirty) {
                // Preserve the dirty buffer - this happens after agent-switch
                // re-mounts and after WS-reconnect re-arms, when we re-fetch to
                // reinstall the watch. Refresh only language/size; NOT
                // mtime/rev, or a later save would pass the staleness check
                // and silently clobber the disk changes. If disk moved from
                // what we opened (an external change we missed - e.g. it
                // happened while disconnected), raise the same banner the live
                // watch shows. The comparison is rev-only: the server-side
                // signature behind it catches rollbacks and same-ms replaces
                // that mtime can't, mtime is part of that signature (so a rev
                // match implies an mtime match within one server process), and
                // revs never collide across a server restart (each process
                // reserves a persisted generation for its rev space) - a
                // restart shows up as a mismatch, i.e. a benign false
                // conflict, never a missed one.
                next[idx] = {
                  ...existing,
                  language: m.language,
                  size: m.size,
                  banner:
                    m.rev !== existing.rev
                      ? { kind: "external", mtime: m.mtime }
                      : existing.banner,
                };
              } else {
                next[idx] = {
                  path: m.path,
                  content: m.content,
                  mtime: m.mtime,
                  rev: m.rev,
                  language: m.language,
                  size: m.size,
                  dirty: false,
                  banner: null,
                };
              }
              return next;
            }
            return [
              ...prev,
              {
                path: m.path,
                content: m.content,
                mtime: m.mtime,
                rev: m.rev,
                language: m.language,
                size: m.size,
                dirty: false,
                banner: null,
              },
            ];
          });
          setActivePath((prev) => prev ?? m.path);
          // Only record for genuinely user/agent-initiated opens (an edit
          // request or a recents click). NOT for hydration (module-store /
          // localStorage tab restore), reconnect watch re-arming, or silent
          // external-change reloads - those call openPath too but the user
          // opened nothing, and their async completions would reorder the MRU
          // arbitrarily. Records the server-RESOLVED path, not the input.
          if (opts?.recordRecent) recordRecent(m.path);
        })
        .catch((err) => {
          // A 404 on a path we already hold a tab for means the file was
          // deleted on disk (e.g. while we were disconnected - the live watch
          // couldn't tell us). Surface the deletion banner on that tab instead
          // of a dead-end "not found" error line.
          if (err instanceof ApiError && err.code === "not_found") {
            const existing = tabsRef.current.find((t) => t.path === path);
            if (existing) {
              setTabsAndPersist((prev) =>
                prev.map((t) =>
                  t.path === path ? { ...t, banner: { kind: "deleted" } } : t,
                ),
              );
              return;
            }
          }
          // The server formats the open-error message per reason (not found / not
          // a file / binary / too large / bad path / io), so just surface it.
          setPendingError(
            i18n.t("panels.editor.openError", {
              path,
              reason:
                err instanceof ApiError
                  ? err.message
                  : i18n.t("panels.editor.openFailed"),
            }),
          );
        });
    },
    [agentId, connectionId, setTabsAndPersist, recordRecent, i18n],
  );

  // Disarm a file watch (DELETE) - used on tab close + panel unmount. The
  // connection header binds the unwatch to THIS socket. Fire-and-forget.
  const closeWatch = useCallback(
    (path: string) => {
      apiFetch(
        "DELETE",
        `/api/agents/${agentId}/file/watch?path=${encodeURIComponent(path)}`,
        undefined,
        { headers: { "X-Isomux-Connection-Id": connectionId } },
      ).catch(() => {});
    },
    [agentId, connectionId],
  );

  // The save in flight per path. It resolves to the mtime/rev it wrote, or
  // null when it failed (its banner is up).
  const savesRef = useRef(
    new Map<string, Promise<{ mtime: number; rev: number } | null>>(),
  );

  // Save (PUT) a tab. Replaces editor_save + the editor_save_response event:
  // .then applies the new mtime/rev and clears dirty only when the buffer
  // still holds the content sent (text typed while the PUT was out stays
  // dirty); .catch maps the 409 stale conflict (currentMtime rides
  // ApiError.detail) to the stale banner, the 409 deleted conflict to the
  // deletion banner, else a save_error banner. Saves on one path run one at a
  // time: a save asked for while one is out waits for it and is based on the
  // mtime/rev that save returned (tabsRef can lag a render behind the
  // response). When the save ahead failed, only a forced save still goes out:
  // it is the member's answer to the banner. Returns whether the save landed,
  // so callers can chain follow-up work (the recreate flow re-opens to re-arm
  // the watch).
  const saveTab = useCallback(
    (
      path: string,
      content: string,
      expectedMtime: number,
      expectedRev: number,
      force: boolean,
    ): Promise<boolean> => {
      const send = (
        mtime: number,
        rev: number,
      ): Promise<{ mtime: number; rev: number } | null> =>
        apiFetch<{ ok: true; mtime: number; rev: number }>(
          "PUT",
          `/api/agents/${agentId}/file`,
          {
            path,
            content,
            expectedMtime: mtime,
            expectedRev: rev,
            force,
          },
        )
          .then((m) => {
            setTabsAndPersist((prev) =>
              prev.map((t) =>
                t.path === path
                  ? {
                      ...t,
                      mtime: m.mtime,
                      rev: m.rev,
                      dirty: t.content !== content,
                      banner: null,
                    }
                  : t,
              ),
            );
            return { mtime: m.mtime, rev: m.rev };
          })
          .catch((err) => {
            setTabsAndPersist((prev) =>
              prev.map((t) => {
                if (t.path !== path) return t;
                if (err instanceof ApiError && err.code === "stale") {
                  const currentMtime =
                    typeof err.detail?.currentMtime === "number"
                      ? err.detail.currentMtime
                      : t.mtime;
                  return { ...t, banner: { kind: "stale", currentMtime } };
                }
                if (err instanceof ApiError && err.code === "deleted") {
                  // The file vanished from disk before this save. NOT a content
                  // conflict - offer save-to-recreate, not overwrite/reload.
                  return { ...t, banner: { kind: "deleted" } };
                }
                return {
                  ...t,
                  banner: {
                    kind: "save_error",
                    message:
                      err instanceof ApiError
                        ? err.message
                        : i18n.t("panels.editor.saveError"),
                  },
                };
              }),
            );
            return null;
          });

      const saves = savesRef.current;
      const ahead = saves.get(path);
      const result = ahead
        ? ahead.then((basis) => {
            if (basis) return send(basis.mtime, basis.rev);
            return force ? send(expectedMtime, expectedRev) : null;
          })
        : send(expectedMtime, expectedRev);
      saves.set(path, result);
      return result.then((written) => {
        if (saves.get(path) === result) saves.delete(path);
        return written !== null;
      });
    },
    [agentId, setTabsAndPersist, i18n],
  );

  // First mount: figure out where to load from.
  //   1. Module store (set by a previous mount of this agent's editor) wins
  //      because it preserves dirty buffers. We still re-open each restored path
  //      (the GET) so the server reinstalls the watch - openPath is careful to
  //      keep the dirty buffer.
  //   2. Else, if the parent passed an initialPath, the [initialPath] effect
  //      below handles it.
  //   3. Else, fall back to localStorage paths from a prior session and open
  //      them fresh from disk.
  useEffect(() => {
    const persisted = getEditorState(agentId);
    if (persisted && persisted.tabs.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      for (const t of persisted.tabs) openPath(t.path);
      return;
    }
    if (initialPath) return;
    const stored = readTabs(agentId);
    for (const p of stored) openPath(p);
    if (stored.length > 0) setActivePath(stored[stored.length - 1] ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-arm the server-side file watches after a WS reconnect. Watches are
  // keyed by connectionId on the server and swept on disconnect, and every
  // WS open delivers a fresh connectionId via session_context - so an editor
  // that stays mounted across a reconnect (laptop sleep, network blip) would
  // otherwise silently stop receiving editor_external_change forever.
  // Re-opening also re-fetches content, catching changes missed while
  // disconnected (openPath preserves dirty buffers). The ref starts at the
  // mount-time connectionId because the mount effects already opened with it.
  const armedConnectionIdRef = useRef(connectionId);
  useEffect(() => {
    if (!connectionId || connectionId === armedConnectionIdRef.current) return;
    armedConnectionIdRef.current = connectionId;
    for (const t of tabsRef.current) openPath(t.path);
  }, [connectionId, openPath]);

  // Whenever a new initialPath arrives - first mount with one, or the parent
  // sets a new path because the member clicked another EditRequestCard -
  // either focus the existing tab or open the file. Activate it optimistically
  // so it becomes the active tab even when other tabs were restored from the
  // module store with a different activePath set already.
  useEffect(() => {
    if (!initialPath) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActivePath(initialPath);
    const existing = tabsRef.current.find((t) => t.path === initialPath);
    // A genuine user/agent-initiated open (edit request card, /isomux-edit) -
    // record it in the recents MRU.
    if (!existing) openPath(initialPath, { recordRecent: true });
    onPathOpened?.(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  // Wire a raw WebSocket listener for editor_external_change - the one editor
  // event that stays on the WS (the file-watch push). open/save are now apiFetch
  // (.then/.catch), so editor_content / editor_open_error / editor_save_response
  // are retired and no longer handled here.
  useEffect(() => {
    const handler = (data: string) => {
      let msg: ServerMessage | null = null;
      try {
        msg = JSON.parse(data) as ServerMessage;
      } catch {
        return;
      }
      if (!msg) return;
      if (msg.type === "editor_external_change" && msg.agentId === agentId) {
        const m = msg;
        // Decide outside the state updater so React strict-mode's double
        // invocation doesn't fire two open round-trips.
        const existing = tabsRef.current.find((t) => t.path === m.path);
        if (!existing) return;
        // Same revision as the buffer's basis → this is the echo of our own
        // save (the watch poll sees the write we just made): nothing external
        // happened, skip the banner/refetch entirely.
        if (m.rev === existing.rev) return;
        if (existing.dirty) {
          setTabsAndPersist((prev) =>
            prev.map((t) =>
              t.path === m.path
                ? { ...t, banner: { kind: "external", mtime: m.mtime } }
                : t,
            ),
          );
        } else {
          // Clean buffer → silently re-fetch by re-opening.
          openPath(m.path);
        }
      }
      if (msg.type === "editor_file_deleted" && msg.agentId === agentId) {
        const m = msg;
        const existing = tabsRef.current.find((t) => t.path === m.path);
        if (!existing) return;
        // Deletion banner regardless of dirty state - a clean buffer can't
        // silently "reload" a file that no longer exists; the buffer is now
        // the only copy, so surface Save-to-recreate / Close.
        setTabsAndPersist((prev) =>
          prev.map((t) =>
            t.path === m.path ? { ...t, banner: { kind: "deleted" } } : t,
          ),
        );
      }
    };
    addRawListener(handler);
    return () => removeRawListener(handler);
  }, [agentId, setTabsAndPersist, openPath]);

  // Release server-side watch timers when the panel unmounts (LogView
  // reset, agent switch, etc.). Without this, watchers persist on the WS
  // until disconnect - a slow poll-timer leak for long-lived browser tabs.
  // X-button per-tab close already sends editor_close; this is the catch-all
  // for unmount paths the user didn't explicitly trigger.
  useEffect(() => {
    return () => {
      for (const t of tabsRef.current) {
        closeWatch(t.path);
      }
    };
  }, [closeWatch]);

  // Initialize the CodeMirror EditorView once. We swap content in and out
  // via dispatch when the active tab changes - no remount.
  useEffect(() => {
    if (!containerRef.current) return;

    // Layout reads go through requestMeasure: CodeMirror does not allow them
    // during an update. The key makes repeated requests in a frame one read.
    const citeMeasureKey = {};
    const measureCite = (v: EditorView) =>
      v.requestMeasure({
        key: citeMeasureKey,
        read: (v) => {
          const sel = v.state.selection.main;
          if (!activePathRef.current || sel.empty || !v.hasFocus) return null;
          const end = v.coordsAtPos(sel.to, -1);
          if (!end) return null;
          const box = v.scrollDOM.getBoundingClientRect();
          if (end.bottom <= box.top || end.top >= box.bottom) return null;
          return {
            rect: new DOMRect(
              end.left,
              end.top,
              end.right - end.left,
              end.bottom - end.top,
            ),
            containerRect: box,
          };
        },
        write: (at) => setCiteAt(at),
      });

    const updateListener = EditorView.updateListener.of((update) => {
      if (
        update.selectionSet ||
        update.docChanged ||
        update.focusChanged ||
        update.geometryChanged
      )
        measureCite(update.view);
      const path = activePathRef.current;
      if (!path) return;
      if (
        update.selectionSet &&
        update.transactions.some(
          (transaction) =>
            transaction.isUserEvent("select") ||
            transaction.isUserEvent("input"),
        )
      ) {
        const range = update.state.selection.main;
        setEditorViewState(agentId, path, update.view.scrollDOM.scrollTop, {
          anchor: range.anchor,
          head: range.head,
        });
      }
      if (update.docChanged) {
        const text = update.state.doc.toString();
        setTabsAndPersist((prev) =>
          prev.map((t) => {
            if (t.path !== path) return t;
            if (t.content === text) return t;
            return { ...t, content: text, dirty: true };
          }),
        );
      }
    });

    // Mobile gets a leaner extension set: no gutter (eats ~40px on a 390px
    // screen), no autocompletion popup (lands off-screen with the soft
    // keyboard up - see tab board), and contentAttributes that turn off iOS
    // autocorrect/autocapitalize/spellcheck so it doesn't mangle code.
    const view = new EditorView({
      parent: containerRef.current,
      state: EditorState.create({
        doc: "",
        extensions: [
          recordingRedaction(),
          ...(mobile ? [] : [lineNumbers()]),
          highlightActiveLine(),
          history(),
          highlightSelectionMatches(),
          ...(mobile ? [] : [autocompletion()]),
          closeBrackets(),
          keymap.of([
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          EditorView.lineWrapping,
          EditorView.theme({
            "&": { height: "100%" },
            ".cm-scroller": { overflow: "auto" },
          }),
          ...(mobile
            ? [
                EditorView.contentAttributes.of({
                  autocorrect: "off",
                  autocapitalize: "off",
                  spellcheck: "false",
                }),
              ]
            : []),
          langCompartmentRef.current.of([]),
          themeCompartmentRef.current.of(
            mode === "dark"
              ? oneDark
              : syntaxHighlighting(defaultHighlightStyle),
          ),
          readonlyCompartmentRef.current.of([]),
          updateListener,
        ],
      }),
    });
    viewRef.current = view;
    const rememberScroll = (event?: Event) => {
      const path = activePathRef.current;
      if (!path) return;
      if (event && restoringScrollRef.current) return;
      if (
        event &&
        (!view.dom.isConnected || view.scrollDOM.clientHeight === 0)
      ) {
        return;
      }
      const range = view.state.selection.main;
      const storedScrollTop = getEditorState(agentId)?.tabs.find(
        (tab) => tab.path === path,
      )?.scrollTop;
      setEditorViewState(
        agentId,
        path,
        !event && storedScrollTop !== undefined
          ? storedScrollTop
          : view.scrollDOM.scrollTop,
        { anchor: range.anchor, head: range.head },
      );
    };
    view.scrollDOM.addEventListener("scroll", rememberScroll, {
      passive: true,
    });
    const followScroll = () => measureCite(view);
    view.scrollDOM.addEventListener("scroll", followScroll, { passive: true });

    return () => {
      rememberScroll();
      view.scrollDOM.removeEventListener("scroll", rememberScroll);
      view.scrollDOM.removeEventListener("scroll", followScroll);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When theme mode toggles, swap the theme compartment without rebuilding state.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(
        mode === "dark" ? oneDark : syntaxHighlighting(defaultHighlightStyle),
      ),
    });
  }, [mode]);

  // Sync the editor view whenever the active tab's content or language
  // changes - covers tab switches, content arrival from server, and external
  // reloads. Doc updates check equality first to avoid feedback with the
  // updateListener that flips `dirty`. Language only reconfigures when it
  // actually differs (CodeMirror compartments are cheap but not free).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!activePath) {
      restoredPathRef.current = null;
      if (view.state.doc.length > 0) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: "" },
        });
      }
      if (installedLangRef.current !== null) {
        view.dispatch({ effects: langCompartmentRef.current.reconfigure([]) });
        installedLangRef.current = null;
      }
      // With no file open, lock the empty buffer: keystrokes would otherwise
      // land in a scratch doc that's never saved anywhere.
      if (!readonlyInstalledRef.current) {
        view.dispatch({
          effects: readonlyCompartmentRef.current.reconfigure([
            EditorState.readOnly.of(true),
            EditorView.editable.of(false),
          ]),
        });
        readonlyInstalledRef.current = true;
      }
      return;
    }
    const tab = tabs.find((t) => t.path === activePath);
    if (!tab) return;
    // A real file is open - restore editability if we'd locked it.
    if (readonlyInstalledRef.current) {
      view.dispatch({
        effects: readonlyCompartmentRef.current.reconfigure([]),
      });
      readonlyInstalledRef.current = false;
    }
    const current = view.state.doc.toString();
    if (current !== tab.content) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: tab.content },
      });
    }
    if (installedLangRef.current !== tab.language) {
      view.dispatch({
        effects: langCompartmentRef.current.reconfigure(
          languageExtension(tab.language),
        ),
      });
      installedLangRef.current = tab.language;
    }
    if (restoredPathRef.current !== activePath) {
      const persistedTab = getEditorState(agentId)?.tabs.find(
        (candidate) => candidate.path === activePath,
      );
      const selection = persistedTab?.selection;
      if (selection) {
        const max = view.state.doc.length;
        view.dispatch({
          selection: {
            anchor: Math.min(selection.anchor, max),
            head: Math.min(selection.head, max),
          },
        });
      }
      const restorePath = activePath;
      const scrollTop = persistedTab?.scrollTop ?? 0;
      if (restoreFrameRef.current !== null) {
        cancelAnimationFrame(restoreFrameRef.current);
      }
      restoringScrollRef.current = true;
      // Frame 1 lets the doc transaction render, frame 2 lets CodeMirror
      // measure its virtual viewport, and frame 3 reapplies the exact offset
      // after CodeMirror's own scroll alignment.
      restoreFrameRef.current = requestAnimationFrame(() => {
        restoreFrameRef.current = requestAnimationFrame(() => {
          if (activePathRef.current !== restorePath) return;
          view.scrollDOM.scrollTop = scrollTop;
          restoreFrameRef.current = requestAnimationFrame(() => {
            if (activePathRef.current !== restorePath) return;
            view.scrollDOM.scrollTop = scrollTop;
            restoredPathRef.current = restorePath;
            restoringScrollRef.current = false;
            restoreFrameRef.current = null;
          });
        });
      });
    }
    return () => {
      if (restoreFrameRef.current !== null) {
        cancelAnimationFrame(restoreFrameRef.current);
        restoreFrameRef.current = null;
      }
      restoringScrollRef.current = false;
    };
  }, [agentId, tabs, activePath]);

  const saveActiveTab = useCallback(() => {
    const path = activePathRef.current;
    if (!path) return;
    const tab = tabsRef.current.find((t) => t.path === path);
    if (!tab) return;
    // saveTab never rejects (errors surface as banners) - fire-and-forget.
    void saveTab(path, tab.content, tab.mtime, tab.rev, false);
  }, [saveTab]);

  // Save with Ctrl+S / Cmd+S - must capture to suppress browser save dialog.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "s" || (!e.ctrlKey && !e.metaKey)) return;
      // Only intercept when an editor is actively focused, otherwise let other shortcuts win.
      const view = viewRef.current;
      if (!view) return;
      if (
        !view.dom.contains(document.activeElement) &&
        !previewRef.current?.contains(document.activeElement)
      )
        return;
      e.preventDefault();
      saveActiveTab();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [saveActiveTab]);

  // Close the mobile tab menu when the member taps anywhere outside it (or its
  // anchor button). pointerdown beats click so we close before a competing
  // tap target reads the open state.
  useEffect(() => {
    if (!tabMenuOpen) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (tabMenuRef.current?.contains(target)) return;
      if (tabMenuButtonRef.current?.contains(target)) return;
      setTabMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
  }, [tabMenuOpen]);

  const closeTab = useCallback(
    (path: string) => {
      closeWatch(path);
      setTabsAndPersist((prev) => prev.filter((t) => t.path !== path));
      setPreviewPaths((prev) => {
        if (!prev.has(path)) return prev;
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
      setActivePath((prev) => {
        if (prev !== path) return prev;
        const remaining = tabsRef.current.filter((t) => t.path !== path);
        return remaining.length > 0
          ? remaining[remaining.length - 1].path
          : null;
      });
      // If we just closed the last tab, force the mobile dropdown shut so a
      // freshly opened file (e.g. an EditRequestCard tap) doesn't surprise the
      // user by re-opening the menu they thought they'd left.
      if (tabsRef.current.length <= 1) {
        setTabMenuOpen(false);
      }
    },
    [closeWatch, setTabsAndPersist],
  );

  // Closing a tab with unsaved edits, or one whose file was deleted (the
  // buffer is then the only copy), cannot be undone: it asks "Confirm?" first.
  const closeStep = useConfirmStep();
  const closeLosesContent = (t: Tab) => t.dirty || t.banner?.kind === "deleted";
  const tabCloseKey = (path: string) => `tab:${path}`;
  const requestCloseTab = (t: Tab) => {
    if (closeLosesContent(t))
      closeStep.confirm(tabCloseKey(t.path), () => closeTab(t.path));
    else closeTab(t.path);
  };

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath) ?? null,
    [tabs, activePath],
  );
  const canPreview = activeTab?.language === "markdown";
  const previewing = canPreview && previewPaths.has(activeTab.path);

  const togglePreview = useCallback(() => {
    const path = activePathRef.current;
    if (!path) return;
    focusAfterToggleRef.current = true;
    setPreviewPaths((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);

  // Into the preview: focus the pane, so Ctrl+S works at once (a clicked
  // button keeps the focus, and Safari does not focus it at all). Back to the
  // editor: focus it on desktop only; on mobile it would open the keyboard.
  useEffect(() => {
    if (!focusAfterToggleRef.current) return;
    focusAfterToggleRef.current = false;
    if (previewing) previewRef.current?.focus();
    else if (!mobile) viewRef.current?.focus();
  }, [previewing, mobile]);

  const overwrite = useCallback(() => {
    if (!activeTab) return;
    // Force-save: bypass the revision/mtime check. saveTab never rejects
    // (errors surface as banners) - fire-and-forget.
    void saveTab(
      activeTab.path,
      activeTab.content,
      activeTab.mtime,
      activeTab.rev,
      true,
    );
  }, [activeTab, saveTab]);

  // Deleted-banner "Save to recreate": force-write the buffer back to disk,
  // then re-open the path. The re-open re-arms the server-side watch - needed
  // when the deletion was discovered via a reconnect re-open 404, where no
  // watch is installed - and refreshes mtime/rev from the recreated file.
  const recreateFromBuffer = useCallback(() => {
    if (!activeTab) return;
    // saveTab never rejects (errors surface as banners).
    void saveTab(
      activeTab.path,
      activeTab.content,
      activeTab.mtime,
      activeTab.rev,
      true,
    ).then((saved) => {
      if (saved) openPath(activeTab.path);
    });
  }, [activeTab, saveTab, openPath]);

  const reloadFromDisk = useCallback(() => {
    if (!activeTab) return;
    // The banners this button lives in only show on dirty buffers, and the
    // user explicitly chose disk over their edits - discard the dirty buffer.
    openPath(activeTab.path, { discardDirty: true });
  }, [activeTab, openPath]);

  const dismissBanner = useCallback(() => {
    if (!activeTab) return;
    setTabsAndPersist((prev) =>
      prev.map((t) => (t.path === activeTab.path ? { ...t, banner: null } : t)),
    );
  }, [activeTab, setTabsAndPersist]);

  // Put the selection into the chat composer as a citation with the file path
  // and line range, then collapse the selection, as the chat's "Cite" does.
  function citeSelection() {
    const view = viewRef.current;
    const path = activePathRef.current;
    if (!view || !path || !onCite) return;
    const sel = view.state.selection.main;
    if (sel.empty) return;
    // A whole-line selection ends in a newline that is not part of the cite.
    const text = view.state.sliceDoc(sel.from, sel.to).replace(/\n$/, "");
    onCite(
      citationBlock(text, {
        path,
        ...citedLines(view.state.doc, sel.from, sel.to),
      }),
    );
    view.dispatch({ selection: { anchor: sel.to } });
    setCiteAt(null);
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        // borderLeft removed - the parent container's PanelResizer renders
        // the divider so it can be drag-targeted and hover-tinted.
        background: "var(--bg-base)",
        position: "relative",
        // Clip the mobile tab-dropdown so a deep file list never overflows
        // past the editor's bottom edge into the chat column behind. Desktop
        // has no popover, so the clipping is a no-op there.
        overflow: mobile ? "hidden" : undefined,
      }}
    >
      {/* Header: tabs + close. Two layouts - desktop is a horizontally
          scrolling tab strip; mobile is a single dropdown switcher with a
          dirty-only Save button next to the close ×. The mobile branch keeps
          the close affordance reachable even with many files open. */}
      {mobile ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            borderBottom: "1px solid var(--border-strong)",
            background: "var(--bg-surface)",
            flexShrink: 0,
            minHeight: 44,
            position: "relative",
          }}
        >
          {tabs.length === 0 ? (
            <div
              style={{
                flex: 1,
                fontSize: 12,
                color: "var(--text-dim)",
                padding: "0 12px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {i18n.t("panels.editor.noFileOpen")}
            </div>
          ) : (
            <button
              ref={tabMenuButtonRef}
              onClick={() => setTabMenuOpen((v) => !v)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flex: 1,
                minWidth: 0,
                height: "100%",
                padding: "0 12px",
                background: "transparent",
                border: "none",
                color: "var(--text-secondary)",
                fontFamily: "'JetBrains Mono',monospace",
                fontSize: 13,
                cursor: "pointer",
                textAlign: "left",
              }}
              title={activeTab?.path ?? ""}
            >
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  minWidth: 0,
                }}
              >
                {activeTab
                  ? basename(activeTab.path) + (activeTab.dirty ? "*" : "")
                  : i18n.t("panels.editor.selectFile")}
              </span>
              <span
                style={{
                  fontSize: 11,
                  color: "var(--text-muted)",
                  flexShrink: 0,
                }}
              >
                <StatusShape kind="triangle" rotate={90} />
                {tabs.length > 1 ? ` ${tabs.length}` : ""}
              </span>
            </button>
          )}
          {canPreview && (
            <PreviewToggle
              pressed={previewing}
              onClick={togglePreview}
              label={i18n.t("panels.editor.preview")}
              mobile
            />
          )}
          {activeTab?.dirty && (
            <button
              onClick={saveActiveTab}
              style={{
                flexShrink: 0,
                marginRight: 6,
                padding: "6px 14px",
                borderRadius: 6,
                border: "1px solid var(--green-border)",
                background: "var(--green-bg)",
                color: "var(--green-text)",
                fontFamily: "var(--font-ui)",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
              title={i18n.t("common.save")}
            >
              {i18n.t("common.save")}
            </button>
          )}
          <button
            onClick={onClose}
            style={{
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 24,
              padding: "4px 12px",
              lineHeight: 1,
              flexShrink: 0,
            }}
            title={i18n.t("panels.editor.close")}
          >
            &times;
          </button>
          {tabMenuOpen && tabs.length > 0 && (
            <div
              ref={tabMenuRef}
              style={{
                position: "absolute",
                top: "100%",
                left: 0,
                right: 0,
                background: "var(--bg-surface)",
                border: "1px solid var(--border-strong)",
                borderTop: "none",
                maxHeight: 300,
                overflowY: "auto",
                zIndex: 5,
                boxShadow: "0 4px 12px var(--shadow)",
              }}
            >
              {tabs.map((t) => {
                const isActive = t.path === activePath;
                return (
                  <div
                    key={t.path}
                    onClick={() => {
                      setActivePath(t.path);
                      setTabMenuOpen(false);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "10px 12px",
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: 13,
                      color: isActive
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                      background: isActive ? "var(--bg-base)" : "transparent",
                      borderLeft: isActive
                        ? "3px solid var(--green)"
                        : "3px solid transparent",
                      borderBottom: "1px solid var(--border)",
                      cursor: "pointer",
                    }}
                    title={t.path}
                  >
                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        minWidth: 0,
                      }}
                    >
                      {basename(t.path)}
                      {t.dirty ? "*" : ""}
                    </span>
                    <button
                      {...closeStep.bind(tabCloseKey(t.path))}
                      onClick={(e) => {
                        e.stopPropagation();
                        requestCloseTab(t);
                      }}
                      style={{
                        background: "none",
                        border: "none",
                        color: "var(--text-ghost)",
                        cursor: "pointer",
                        fontSize: 20,
                        // 44×44pt hit target - Apple's minimum, important for
                        // a button that sits next to a row tap area where a
                        // miss switches tabs instead of closing them.
                        minWidth: 44,
                        minHeight: 44,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 0,
                        lineHeight: 1,
                        flexShrink: 0,
                        ...(closeStep.armed === tabCloseKey(t.path)
                          ? {
                              ...armedConfirmLook,
                              fontSize: 13,
                              padding: "0 8px",
                            }
                          : {}),
                      }}
                      title={i18n.t("panels.editor.closeTab")}
                    >
                      {closeStep.armed === tabCloseKey(t.path)
                        ? i18n.t("common.confirmQuestion")
                        : "\u00d7"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "stretch",
            borderBottom: "1px solid var(--border-strong)",
            background: "var(--bg-surface)",
            flexShrink: 0,
            minHeight: 36,
            overflowX: "auto",
          }}
        >
          <div style={{ display: "flex", flex: 1, minWidth: 0 }}>
            {tabs.length === 0 && (
              <div
                style={{
                  fontSize: 11,
                  color: "var(--text-dim)",
                  padding: "0 12px",
                  display: "flex",
                  alignItems: "center",
                }}
              >
                {/* One sentence, one key (ruling 16); the command carries
                    angle brackets, so it is passed in rather than written
                    into the catalog (ruling 19). */}
                {i18n.rich("panels.editor.emptyHint", {
                  command: "/isomux-edit <path>",
                  code: (chunk) => (
                    <code
                      style={{
                        margin: "0 4px",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {chunk}
                    </code>
                  ),
                })}
              </div>
            )}
            {tabs.map((t) => (
              <div
                key={t.path}
                onClick={() => setActivePath(t.path)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "0 8px 0 12px",
                  fontFamily: "'JetBrains Mono',monospace",
                  fontSize: 11,
                  color:
                    t.path === activePath
                      ? "var(--text-secondary)"
                      : "var(--text-muted)",
                  background:
                    t.path === activePath ? "var(--bg-base)" : "transparent",
                  borderRight: "1px solid var(--border)",
                  cursor: "pointer",
                  flexShrink: 0,
                  maxWidth: 200,
                  position: "relative",
                  ...(t.path === activePath
                    ? { borderTop: "2px solid var(--green)" }
                    : {}),
                }}
                title={t.path}
              >
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {basename(t.path)}
                  {t.dirty ? "*" : ""}
                </span>
                <button
                  {...closeStep.bind(tabCloseKey(t.path))}
                  onClick={(e) => {
                    e.stopPropagation();
                    requestCloseTab(t);
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--text-ghost)",
                    cursor: "pointer",
                    fontSize: 14,
                    padding: "0 2px",
                    lineHeight: 1,
                    ...(closeStep.armed === tabCloseKey(t.path)
                      ? {
                          ...armedConfirmLook,
                          fontSize: 11,
                          padding: "1px 6px",
                          borderRadius: 4,
                        }
                      : {}),
                  }}
                  title={i18n.t("panels.editor.closeTab")}
                >
                  {closeStep.armed === tabCloseKey(t.path)
                    ? i18n.t("common.confirmQuestion")
                    : "\u00d7"}
                </button>
              </div>
            ))}
          </div>
          {canPreview && (
            <PreviewToggle
              pressed={previewing}
              onClick={togglePreview}
              label={i18n.t("panels.editor.preview")}
            />
          )}
          <button
            onClick={onClose}
            style={{
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 20,
              padding: "4px 12px",
              lineHeight: 1,
              flexShrink: 0,
            }}
            title={i18n.t("panels.editor.close")}
          >
            &times;
          </button>
        </div>
      )}

      {/* Banner row (per active tab) */}
      {activeTab?.banner && (
        <div
          style={{
            padding: "6px 12px",
            background:
              activeTab.banner.kind === "save_error"
                ? "var(--red-bg)"
                : "var(--orange-bg)",
            borderBottom: "1px solid var(--border)",
            fontSize: 12,
            color:
              activeTab.banner.kind === "save_error"
                ? "var(--red-text)"
                : "var(--orange-text)",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          {activeTab.banner.kind === "stale" && (
            <>
              <span style={{ flex: 1 }}>
                {i18n.t("panels.editor.staleBanner")}
              </span>
              <button
                onClick={overwrite}
                style={bannerBtn("var(--orange-text)")}
              >
                {i18n.t("panels.editor.overwrite")}
              </button>
              <button
                onClick={reloadFromDisk}
                style={bannerBtn("var(--text-secondary)")}
              >
                {i18n.t("panels.editor.reload")}
              </button>
            </>
          )}
          {activeTab.banner.kind === "external" && (
            <>
              <span style={{ flex: 1 }}>
                {i18n.t("panels.editor.externalBanner")}
              </span>
              <button
                onClick={reloadFromDisk}
                style={bannerBtn("var(--orange-text)")}
              >
                {i18n.t("panels.editor.reload")}
              </button>
              <button onClick={dismissBanner} style={dismissBannerBtn}>
                {i18n.t("common.dismiss")}
              </button>
            </>
          )}
          {activeTab.banner.kind === "deleted" && (
            <>
              <span style={{ flex: 1 }}>
                {i18n.t("panels.editor.deletedBanner")}
              </span>
              <button
                onClick={recreateFromBuffer}
                style={bannerBtn("var(--orange-text)")}
              >
                {i18n.t("panels.editor.saveToRecreate")}
              </button>
              <button
                {...closeStep.bind(`banner:${activeTab.path}`)}
                onClick={() => {
                  const path = activeTab.path;
                  closeStep.confirm(`banner:${path}`, () => closeTab(path));
                }}
                style={{
                  ...bannerBtn("var(--text-secondary)"),
                  ...(closeStep.armed === `banner:${activeTab.path}`
                    ? armedConfirmLook
                    : {}),
                }}
              >
                {i18n.t(
                  closeStep.armed === `banner:${activeTab.path}`
                    ? "common.confirmQuestion"
                    : "panels.editor.closeTab",
                )}
              </button>
            </>
          )}
          {activeTab.banner.kind === "save_error" && (
            <>
              <span style={{ flex: 1 }}>
                {i18n.t("panels.editor.saveFailed", {
                  reason: activeTab.banner.message,
                })}
              </span>
              <button onClick={dismissBanner} style={dismissBannerBtn}>
                {i18n.t("common.dismiss")}
              </button>
            </>
          )}
        </div>
      )}

      {pendingError && (
        <div
          style={{
            padding: "6px 12px",
            background: "var(--red-bg)",
            borderBottom: "1px solid var(--border)",
            fontSize: 12,
            color: "var(--red-text)",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span style={{ flex: 1 }}>{pendingError}</span>
          <button
            onClick={() => setPendingError(null)}
            style={dismissBannerBtn}
          >
            {i18n.t("common.dismiss")}
          </button>
        </div>
      )}

      {/* Recently-opened files: shown only in the empty editor as a quick
          reopen list. When any tab is open the editor body takes over. A
          persistent, always-visible file browser is the separate file-nav
          sidebar, intentionally out of scope here. */}
      {tabs.length === 0 && recentPaths.length > 0 && (
        <div
          style={{
            padding: mobile ? "12px 12px 8px" : "10px 12px 6px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-surface)",
            flexShrink: 0,
            overflowY: "auto",
            maxHeight: "60%",
          }}
        >
          <div
            style={{
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: 1,
              textTransform: "uppercase",
              color: "var(--text-ghost)",
              marginBottom: 6,
            }}
          >
            {i18n.t("panels.editor.recentlyOpened")}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {recentPaths.map((p) => (
              <button
                key={p}
                onClick={() => {
                  setActivePath(p);
                  openPath(p, { recordRecent: true });
                }}
                title={p}
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: 8,
                  width: "100%",
                  textAlign: "left",
                  padding: mobile ? "8px 8px" : "4px 8px",
                  background: "transparent",
                  border: "none",
                  borderRadius: 4,
                  cursor: "pointer",
                  fontFamily: "'JetBrains Mono',monospace",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-subtle)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "transparent";
                }}
              >
                <span
                  style={{
                    fontSize: mobile ? 14 : 12,
                    color: "var(--text-secondary)",
                    flexShrink: 0,
                  }}
                >
                  {basename(p)}
                </span>
                <span
                  style={{
                    fontSize: mobile ? 11 : 10,
                    color: "var(--text-ghost)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    minWidth: 0,
                  }}
                >
                  {dirname(p)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Editor body. Hidden (not unmounted - the CodeMirror view stays attached)
          when no file is open, so its empty "1"-line gutter doesn't show; a plain
          placeholder takes its place. */}
      {tabs.length === 0 && (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-ghost)",
            fontSize: 12,
            fontFamily: "var(--font-ui)",
          }}
        >
          {i18n.t("panels.editor.noFileOpen")}
        </div>
      )}
      {/* The preview lies over the editor, which stays laid out (hidden, not
          removed) so its scroll offset holds and the per-tab scroll restore
          still lands while a tab shows its preview. */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          display: tabs.length === 0 ? "none" : "flex",
          flexDirection: "column",
        }}
      >
        <div
          ref={containerRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: 13,
            visibility: previewing ? "hidden" : undefined,
          }}
        />
        {previewing && (
          <div
            ref={previewRef}
            data-editor-preview=""
            tabIndex={-1}
            style={{
              position: "absolute",
              inset: 0,
              overflowY: "auto",
              background: "var(--bg-base)",
              padding: mobile ? "10px 14px" : "12px 20px",
              fontFamily: "var(--font-ui)",
              fontSize: 13.5,
              lineHeight: 1.6,
              color: "var(--text-primary)",
              outline: "none",
            }}
          >
            <Markdown content={activeTab.content} />
          </div>
        )}
      </div>

      {/* Footer status. Mobile drops the path (low value at 320px and already
          available in the tab-dropdown tooltip) and the Ctrl+S hint (no Ctrl
          key on touch). The bottom safe-area inset is handled by the outer
          overlay (PhoneSidePanels), so the footer keeps a flat 4px pad. */}
      {activeTab && (
        <div
          style={{
            padding: "4px 12px",
            fontSize: 11,
            color: "var(--text-dim)",
            background: "var(--bg-surface)",
            borderTop: "1px solid var(--border)",
            display: "flex",
            gap: 12,
            fontFamily: "'JetBrains Mono', monospace",
            flexShrink: 0,
          }}
        >
          {!mobile && (
            <span
              style={{
                flex: 1,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeTab.path}
            </span>
          )}
          {mobile && <span style={{ flex: 1 }} />}
          <span>{activeTab.language}</span>
          <span>
            {activeTab.dirty
              ? i18n.t("common.modified")
              : i18n.t("panels.editor.saved")}
          </span>
          {!mobile && (
            <span title={i18n.t("panels.editor.saveHint")}>
              {(navigator.platform || "").includes("Mac") ? "⌘S" : "Ctrl+S"}
            </span>
          )}
        </div>
      )}
      {citeAt && onCite && !previewing && (
        <CiteSelectionButton
          cite={citeAt}
          containerRect={citeAt.containerRect}
          onClick={citeSelection}
          pinned={mobile ? "top" : undefined}
        />
      )}
    </div>
  );
}

function PreviewToggle({
  pressed,
  onClick,
  label,
  mobile = false,
}: {
  pressed: boolean;
  onClick: () => void;
  label: string;
  mobile?: boolean;
}) {
  return (
    <button
      data-editor-preview-toggle=""
      aria-pressed={pressed}
      onClick={onClick}
      style={{
        flexShrink: 0,
        alignSelf: "center",
        marginRight: 6,
        padding: mobile ? "6px 12px" : "3px 10px",
        borderRadius: 6,
        border: `1px solid ${pressed ? "var(--green-border)" : "var(--border-medium)"}`,
        background: pressed
          ? "var(--green-bg)"
          : tintedFill("var(--text-secondary)"),
        color: pressed ? "var(--green-text)" : "var(--text-secondary)",
        fontFamily: "var(--font-ui)",
        fontSize: mobile ? 13 : 12,
        fontWeight: pressed ? 600 : 500,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </button>
  );
}

function bannerBtn(color: string): React.CSSProperties {
  return {
    padding: "2px 10px",
    borderRadius: 4,
    border: `1px solid ${color}`,
    background: tintedFill(color),
    color,
    fontSize: 11,
    fontFamily: "var(--font-ui)",
    cursor: "pointer",
  };
}

// Over the page's ground: on a banner's own tint the label falls below 4.5:1.
const dismissLook = tagLook("dismiss");
const dismissBannerBtn: React.CSSProperties = {
  ...bannerBtn(dismissLook.color),
  ...dismissLook,
  background: `linear-gradient(${dismissLook.background}, ${dismissLook.background}) var(--bg-base)`,
};
