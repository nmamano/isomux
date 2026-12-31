// Which agent gets what the person shared to this office from another app of
// the phone (ui/app-share.ts). In front of every page and chat.

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";
import { LOBBY_ROOM_ID, type AgentInfo } from "../../shared/types.ts";
import {
  cancelShare,
  shareToAgent,
  useAppShare,
  type AppShare,
} from "../app-share.ts";
import { recentAgentsList, sidebarSearch } from "../chat-sidebar.ts";
import { claimEscape } from "../escape-layer.ts";
import { useCan } from "../hooks/useCan.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { useSidebarPins } from "../sidebar-pins.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { useVisibleArea } from "../visible-area.ts";
import { filledSecondaryBtn } from "./dialog-styles.ts";
import { Portal } from "./Portal.tsx";

// With more agents than this the sheet has a search field.
const SEARCH_FROM = 8;

export function AppShareSheet({
  onOpenAgent,
}: {
  onOpenAgent: (agentId: string) => void;
}): ReactElement | null {
  const share = useAppShare();
  if (!share) return null;
  return (
    <Portal>
      <Sheet key={share.id} share={share} onOpenAgent={onOpenAgent} />
    </Portal>
  );
}

function Sheet({
  share,
  onOpenAgent,
}: {
  share: AppShare;
  onOpenAgent: (agentId: string) => void;
}) {
  const { t } = useI18n();
  const { office, rooms } = useAppState();
  const dispatch = useDispatch();
  const box = useRef<HTMLDivElement>(null);
  const visible = useVisibleArea(true);
  const agents = useAgents();
  const [query, setQuery] = useState("");
  const shown = useMemo(
    () =>
      query.trim() === ""
        ? agents
        : sidebarSearch(query, agents, []).flatMap((hit) =>
            hit.kind === "agent" ? [hit.agent] : [],
          ),
    [query, agents],
  );
  useEffect(() => claimEscape(() => cancelShare(share)), [share]);
  // The focus leaves the text field under the sheet, which closes the
  // keyboard.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);

  const what = [...share.files.map((file) => file.name), share.text ?? ""]
    .filter(Boolean)
    .join(", ");
  return (
    <div
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        top: visible?.top ?? 0,
        bottom: visible ? window.innerHeight - visible.top - visible.height : 0,
        // Above the phone's top bar (10000).
        zIndex: 10001,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        animation: "fadeIn 0.2s ease",
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-share-title"
        tabIndex={-1}
        data-app-share=""
        style={SHEET}
      >
        <h3 id="app-share-title" style={{ margin: 0, fontSize: 17 }}>
          {t("appShare.title")}
        </h3>
        {office.name && (
          <div style={LINE} {...noTranslate()}>
            {office.name}
          </div>
        )}
        <div data-app-share-what="" style={LINE} {...noTranslate()}>
          {what}
        </div>
        {agents.length > SEARCH_FROM && (
          <input
            type="search"
            data-app-share-search=""
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("appShare.search")}
            aria-label={t("appShare.search")}
            style={SEARCH}
          />
        )}
        <div style={LIST}>
          {shown.map((agent) => (
            <button
              key={agent.id}
              type="button"
              data-app-share-agent={agent.id}
              onClick={() => {
                shareToAgent(dispatch, agent.id, share);
                onOpenAgent(agent.id);
              }}
              style={ROW}
              {...noTranslate()}
            >
              <span style={NAME}>{agent.name}</span>
              <span style={ROOM}>
                {agent.roomId === LOBBY_ROOM_ID
                  ? t("common.lobby")
                  : rooms.find((room) => room.id === agent.roomId)?.name}
              </span>
            </button>
          ))}
          {shown.length === 0 && (
            <p style={{ margin: "8px 0", color: "var(--text-muted)" }}>
              {t(
                agents.length === 0
                  ? "appShare.noAgents"
                  : "sidebar.searchNone",
              )}
            </p>
          )}
        </div>
        <button
          type="button"
          data-app-share-cancel=""
          onClick={() => cancelShare(share)}
          style={CANCEL}
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

// The agents that the member may write to: pinned and recent ones first, then
// by name.
function useAgents(): AgentInfo[] {
  const { agents } = useAppState();
  const { pinned, recent } = useSidebarPins();
  const writes = useCan("agents", "write");
  return useMemo(() => {
    if (!writes) return [];
    const first = recentAgentsList(
      [...pinned, ...recent],
      [],
      agents,
      Infinity,
    );
    const rest = agents
      .filter((agent) => !first.includes(agent))
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...first, ...rest];
  }, [agents, pinned, recent, writes]);
}

const SHEET: CSSProperties = {
  width: "100%",
  maxWidth: 480,
  maxHeight: "85%",
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box",
  padding: "18px 20px calc(18px + env(safe-area-inset-bottom, 0px))",
  borderRadius: "16px 16px 0 0",
  border: "1px solid var(--border-light)",
  borderBottom: "none",
  background: "var(--bg-surface-solid)",
  boxShadow: "0 -8px 40px var(--shadow-heavy)",
  fontFamily: "var(--font-ui)",
  color: "var(--text-primary)",
  outline: "none",
};

const LINE: CSSProperties = {
  marginTop: 4,
  fontSize: 14,
  color: "var(--text-muted)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  flex: "none",
};

const SEARCH: CSSProperties = {
  flex: "none",
  marginTop: 12,
  minHeight: 44,
  padding: "0 12px",
  borderRadius: 12,
  border: "1px solid var(--border-light)",
  background: "var(--bg-input)",
  color: "var(--text-primary)",
  fontFamily: "var(--font-ui)",
  // A smaller one makes the iPhone zoom in.
  fontSize: 16,
};

const LIST: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  margin: "12px 0",
  minHeight: 0,
  overflowY: "auto",
};

const ROW: CSSProperties = {
  ...filledSecondaryBtn,
  flex: "none",
  minHeight: 48,
  padding: "6px 14px",
  borderRadius: 12,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  fontFamily: "var(--font-ui)",
};

const NAME: CSSProperties = {
  minWidth: 0,
  overflowWrap: "anywhere",
  textAlign: "start",
  color: "var(--text-primary)",
  fontSize: 16,
  fontWeight: 600,
};

const ROOM: CSSProperties = {
  flex: "none",
  maxWidth: "45%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  color: "var(--text-muted)",
  fontSize: 13,
};

const CANCEL: CSSProperties = {
  ...filledSecondaryBtn,
  flex: "none",
  minHeight: 48,
  borderRadius: 12,
  color: "var(--text-primary)",
  fontFamily: "var(--font-ui)",
  fontSize: 16,
};
