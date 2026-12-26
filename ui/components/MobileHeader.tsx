import { NavActions, type NavAction } from "./NavActions.tsx";
import { useI18n } from "../i18n.tsx";
import { SidebarIcon } from "./NavIcons.tsx";
import { SidebarUnreadDot } from "../members-chat/SidebarUnreadDot.tsx";
import type { AgentInfo } from "../../shared/types.ts";
import { PHONE_TOP } from "../safe-area.ts";

export type RoomCounts = {
  working: number;
  error: number;
};

export function getRoomCounts(roomAgents: AgentInfo[]): RoomCounts {
  return {
    working: roomAgents.filter((a) =>
      ["thinking", "tool_executing"].includes(a.state),
    ).length,
    error: roomAgents.filter((a) => a.state === "error").length,
  };
}

/** The office bar's counts row while the office state loads (task
 *  73b5c130): a dim bar of the width it last drew. */
export function BarCountsHold({ width }: { width: number }) {
  return (
    <span
      data-bar-counts-skeleton=""
      aria-hidden="true"
      style={{
        width: `${width}px`,
        height: 8,
        borderRadius: 4,
        background: "var(--bg-code)",
        flexShrink: 0,
      }}
    />
  );
}

export function MobileHeader({
  counts,
  countsHold = null,
  dotHold = null,
  actions,
  updateAvailable,
  security = false,
  restart = null,
  onOpenUpdate,
  onShowSidebar,
}: {
  counts: RoomCounts;
  // While the office loads (task 73b5c130): the counts row's last width,
  // drawn as a placeholder when > 0; null once the counts are in.
  countsHold?: number | null;
  // While the menu's badges load: whether its dot was last drawn; null once
  // they are in.
  dotHold?: boolean | null;
  actions: NavAction[];
  updateAvailable?: boolean;
  // The available update is a security update (securityUpdateDue).
  security?: boolean;
  // The restart notice this member sees (restartNotice).
  restart?: "server" | "office" | null;
  onOpenUpdate?: () => void;
  // Opens the phone's sidebar drawer (task 3cced5be); absent in the embed.
  onShowSidebar?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 12px",
        paddingTop: PHONE_TOP,
        height: `calc(40px + ${PHONE_TOP})`,
        background: "var(--bg-hud)",
        backdropFilter: "blur(16px)",
        borderBottom: "1px solid var(--border-subtle)",
        flexShrink: 0,
        zIndex: 500,
      }}
    >
      <div
        style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}
      >
        {onShowSidebar && (
          <button
            type="button"
            data-show-sidebar=""
            onClick={onShowSidebar}
            title={t("sidebar.show")}
            aria-label={t("sidebar.show")}
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 32,
              height: 30,
              borderRadius: 6,
              border: "1px solid var(--border-subtle)",
              background: "var(--btn-surface)",
              color: "var(--text-dim)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            {SidebarIcon}
            <SidebarUnreadDot />
          </button>
        )}
        {countsHold !== null && countsHold > 0 ? (
          <BarCountsHold width={countsHold} />
        ) : (
          <div
            data-bar-counts=""
            style={{ display: "flex", gap: 8, flexShrink: 0 }}
          >
            {(
              [
                {
                  n: counts.working,
                  c: "var(--green-text)",
                  label: "office.status.working",
                },
                {
                  n: counts.error,
                  c: "var(--red-text)",
                  label: "office.status.errShort",
                },
              ] as const
            )
              .filter((s) => s.n > 0)
              .map((s) => (
                <div
                  key={s.label}
                  title={security ? `${s.n} ${t(s.label)}` : undefined}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 3,
                    fontSize: 10,
                    fontWeight: 600,
                    color: s.c,
                    fontFamily: "var(--font-ui)",
                    letterSpacing: "0.02em",
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: s.c,
                      boxShadow: `0 0 6px ${s.c}`,
                    }}
                  />
                  {/* The security notice needs the room of the word. */}
                  {security ? s.n : `${s.n} ${t(s.label)}`}
                </div>
              ))}
          </div>
        )}
        {(updateAvailable || restart) && (
          <span
            onClick={onOpenUpdate}
            title={
              updateAvailable
                ? t(
                    security
                      ? "updateNotice.title.securityUpdate"
                      : "updateNotice.title.newRelease",
                  )
                : restart === "server"
                  ? t("settings.update.serverRestart.title")
                  : t("updateNotice.title.restartDue")
            }
            style={{
              height: 32,
              display: "flex",
              alignItems: "center",
              cursor: "pointer",
              ...(security
                ? { gap: 5, minWidth: 0 }
                : {
                    width: 32,
                    justifyContent: "center",
                    margin: "-12px -12px -12px -4px",
                    flexShrink: 0,
                  }),
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                flexShrink: 0,
                background: security ? "var(--orange)" : "var(--blue, #58a6ff)",
                boxShadow: security
                  ? "0 0 6px var(--orange)"
                  : "0 0 6px var(--blue, #58a6ff)",
              }}
            />
            {security && (
              <span
                data-security-notice=""
                style={{
                  fontSize: 11,
                  lineHeight: "13px",
                  fontWeight: 600,
                  color: "var(--orange-text)",
                  fontFamily: "var(--font-ui)",
                }}
              >
                {t("updateNotice.pill.securityUpdate")}
              </span>
            )}
          </span>
        )}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
        }}
      >
        <NavActions actions={actions} viewport="mobile" dotHold={dotHold} />
      </div>
    </div>
  );
}
