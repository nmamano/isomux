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
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import { groupAgentsByRoom } from "../agent-groups.ts";
import {
  cancelShare,
  shareToAgent,
  useAppShare,
  type AppShare,
} from "../app-share.ts";
import { sidebarSearch } from "../chat-sidebar.ts";
import { claimEscape } from "../escape-layer.ts";
import { agentWriteOf, useCan } from "../hooks/useCan.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { useAppState, useDispatch, useRoomList } from "../store.tsx";
import { useVisibleArea } from "../visible-area.ts";
import { AgentHead } from "./AgentHead.tsx";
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
  const { office, agents: all, agentReach } = useAppState();
  const { rooms } = useRoomList();
  const writes = useCan("agents", "write");
  // The agents that take what is shared: a reply goes with no new file.
  const hasFiles = share.files.length > 0;
  const agents = useMemo(
    () =>
      all.filter(({ id }) => {
        const write = agentWriteOf(writes, agentReach, id);
        return write === "all" || (write === "reply" && !hasFiles);
      }),
    [all, writes, agentReach, hasFiles],
  );
  const dispatch = useDispatch();
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const visible = useVisibleArea(true);
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  // The height of the whole list, which the list keeps during a search: the
  // sheet stands on the bottom edge, so a shorter list moves the search field.
  const [fullHeight, setFullHeight] = useState(0);
  const groups = useMemo(() => {
    const shown = searching
      ? sidebarSearch(query, agents, []).flatMap((hit) =>
          hit.kind === "agent" ? [hit.agent] : [],
        )
      : agents;
    return groupAgentsByRoom(shown, [
      ...rooms,
      { id: LOBBY_ROOM_ID, name: t("common.lobby") },
    ]);
  }, [searching, query, agents, rooms, t]);
  const search = (next: string) => {
    if (list.current) {
      if (!searching) setFullHeight(list.current.scrollHeight);
      list.current.scrollTop = 0;
    }
    setQuery(next);
  };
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
            onChange={(e) => search(e.target.value)}
            placeholder={t("appShare.search")}
            aria-label={t("appShare.search")}
            style={SEARCH}
          />
        )}
        <div
          ref={list}
          style={searching ? { ...LIST, flex: `0 1 ${fullHeight}px` } : LIST}
        >
          {groups.map(({ room, agents: inRoom }) => {
            const headingId = room ? `app-share-room-${room.id}` : undefined;
            return (
              <div
                key={room?.id ?? ""}
                data-app-share-room={room?.id ?? ""}
                role={room ? "group" : undefined}
                aria-labelledby={headingId}
                style={{ flex: "none" }}
              >
                {room && (
                  <div
                    id={headingId}
                    style={ROOM}
                    {...(room.id !== LOBBY_ROOM_ID ? noTranslate() : {})}
                  >
                    {room.name}
                  </div>
                )}
                {inRoom.map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    data-app-share-agent={agent.id}
                    onClick={() => {
                      shareToAgent(dispatch, agent.id, share);
                      onOpenAgent(agent.id);
                    }}
                    style={ROW}
                    {...noTranslate("app-share-row")}
                  >
                    <AgentHead outfit={agent.outfit} size={30} />
                    <span style={NAME}>{agent.name}</span>
                  </button>
                ))}
              </div>
            );
          })}
          {groups.length === 0 && (
            <p
              style={{ margin: `8px ${ROW_PAD}px`, color: "var(--text-muted)" }}
            >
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

// The padding beside a row, for its tint. The list reaches out by it, so that
// the faces and the room names stand under the title.
const ROW_PAD = 10;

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
  gap: 10,
  margin: `12px -${ROW_PAD}px`,
  minHeight: 0,
  overflowY: "auto",
};

const ROOM: CSSProperties = {
  padding: `4px ${ROW_PAD}px`,
  // In px, so that the list's height is a whole number (scrollHeight is one).
  lineHeight: "18px",
  fontSize: 13,
  fontWeight: 700,
  color: "var(--text-secondary)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const ROW: CSSProperties = {
  width: "100%",
  minHeight: 44,
  padding: `4px ${ROW_PAD}px`,
  border: "none",
  borderRadius: 7,
  display: "flex",
  alignItems: "center",
  gap: 10,
  fontFamily: "var(--font-ui)",
  cursor: "pointer",
};

const NAME: CSSProperties = {
  minWidth: 0,
  overflowWrap: "anywhere",
  textAlign: "start",
  color: "var(--text-primary)",
  fontSize: 16,
  lineHeight: "20px",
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
