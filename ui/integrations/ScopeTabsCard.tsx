// One card with the office's settings and the viewer's own on two tabs, for the
// pages of Integrations that have both (tasks 92c30c31, 6b3e5565, bb346c62). An
// owner can pick another member on the Personal tab, which then names them in
// orange.
//
// Both panels stay mounted in one grid cell: typed text or a sign-in in
// progress survives a tab change, and the card keeps the height of the taller
// panel. A panel's `visibility: hidden` reaches everything in it, so nothing
// inside a panel may set `visibility: visible`.

import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { IntegrationChange } from "../../shared/contract-shapes.ts";
import type { IntegrationsTab } from "../../shared/office-links.ts";
import { useAppState } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";
import { BuildingIcon, PersonIcon } from "../components/NavIcons.tsx";
import { ChangedForYou, changesOnTab } from "./ChangedForYou.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { Btn, card, hintText } from "./kit.tsx";
import type { Role, Target } from "./target.ts";

export type Scope = "office" | "personal";
const SCOPES: readonly Scope[] = ["office", "personal"];

export type ScopeTabsProps = {
  // Whose settings the Personal tab shows.
  target: Target & { kind: "self" | "member" };
  role: Role;
  // The other members' names, for the picker.
  others: string[];
  onPick: (member: string | null) => void;
  // A member who left while picked.
  gone: string | null;
  // What others changed for the viewer.
  changes: IntegrationChange[] | null;
};

export function ScopeTabsCard({
  target,
  role,
  others,
  onPick,
  gone,
  changes,
  page,
  opensOn,
  tabLine,
  who,
  action,
  alert,
  panelClass,
  cardAttrs,
  onPanelClick,
  children,
}: ScopeTabsProps & {
  // The page the card is on, for its "Changed for you" list.
  page: IntegrationsTab;
  // The first tab, for a door that needs one.
  opensOn?: Scope;
  // A second line in a tab.
  tabLine?: (scope: Scope) => ReactNode;
  // Who a panel's settings are for.
  who: (scope: Scope) => ReactNode;
  // A button at the end of that line, where "Back to yours" does not stand.
  action?: ReactNode;
  // Above both panels.
  alert?: ReactNode;
  panelClass?: string;
  cardAttrs?: Record<`data-${string}`, string>;
  // Sees each click in a panel first; a click on a tab is not one.
  onPanelClick?: (scope: Scope) => (event: MouseEvent) => void;
  // A panel's content.
  children: (scope: Scope) => ReactNode;
}) {
  const { t, rich } = useI18n();
  const { isMobile } = useAppState();
  const other = target.kind === "member" ? target.username : null;
  // An owner starts on the office's settings, a member on their own, and a
  // picked member (or one who just left) on Personal.
  const [chosen, setChosen] = useState<Scope | null>(opensOn ?? null);
  const open: Scope =
    chosen ??
    (role !== "owner" || other !== null || gone !== null
      ? "personal"
      : "office");
  const id = useId();
  // A pick, or the way back from one, stays on Personal.
  const pick = (member: string | null) => {
    setChosen("personal");
    onPick(member);
  };
  const tabs = useRef<Partial<Record<Scope, HTMLElement>>>({});

  function onKeyDown(event: KeyboardEvent) {
    const next =
      event.key === "ArrowRight" || event.key === "ArrowLeft"
        ? open === "office"
          ? "personal"
          : "office"
        : event.key === "Home"
          ? "office"
          : event.key === "End"
            ? "personal"
            : null;
    if (next === null) return;
    event.preventDefault();
    setChosen(next);
    tabs.current[next]?.focus();
  }

  const orange = other !== null;
  const changed = other === null && changesOnTab(page, changes).length > 0;
  const label: Record<Scope, ReactNode> = {
    office: t("integrations.office"),
    personal:
      other === null
        ? t("integrations.personal")
        : rich("integrations.providers.tabMember", {
            member: <Data>{other}</Data>,
          }),
  };
  // The line that says who a panel's settings are for, with its controls. On
  // a phone the Personal one puts the words under the picker.
  const head = (scope: Scope) => {
    const words = who(scope);
    const picker = scope === "personal" && others.length > 0;
    const end =
      scope === "personal" && other !== null ? (
        <Btn
          small
          onClick={() => pick(null)}
          style={{ flexShrink: 0 }}
          data-back-to-yours
        >
          {t("integrations.backToYours")}
        </Btn>
      ) : (
        action
      );
    if (!words && !picker && !end) return null;
    const wraps = isMobile && picker && !!words;
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: wraps ? "wrap" : undefined,
          gap: wraps ? "6px 10px" : 10,
          margin: "0 0 10px",
          minHeight: 28,
        }}
      >
        {picker && (
          <MemberPicker
            target={target}
            role={role}
            others={others}
            onPick={pick}
          />
        )}
        {words && (
          <div
            style={{
              ...hintText,
              flex: wraps ? "1 1 100%" : 1,
              order: wraps ? 1 : undefined,
              minWidth: 0,
            }}
          >
            {words}
          </div>
        )}
        {end}
      </div>
    );
  };

  return (
    <section
      {...cardAttrs}
      style={{
        ...card,
        ...(orange && open === "personal"
          ? {
              border: "1px solid var(--orange-border)",
              boxShadow: "inset 4px 0 0 var(--orange-border)",
            }
          : null),
      }}
    >
      <div
        role="tablist"
        aria-label={t("integrations.picker")}
        onKeyDown={onKeyDown}
        style={tabListStyle}
      >
        {SCOPES.map((scope) => (
          <button
            key={scope}
            ref={(el) => {
              if (el) tabs.current[scope] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${scope}`}
            aria-controls={`${id}-panel-${scope}`}
            aria-selected={scope === open}
            tabIndex={scope === open ? 0 : -1}
            data-scope-tab={scope}
            onClick={() => setChosen(scope)}
            style={tabStyle(
              scope === open,
              orange && scope === "personal",
              isMobile,
            )}
          >
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: 7,
                fontSize: 13,
                fontWeight: 700,
                minWidth: 0,
              }}
            >
              <span aria-hidden style={{ display: "inline-flex" }}>
                {scope === "office" ? BuildingIcon : PersonIcon}
              </span>
              <span
                title={scope === "personal" ? (other ?? undefined) : undefined}
                style={oneLine}
              >
                {label[scope]}
              </span>
              {scope === "personal" && changed && (
                <span data-changes-dot="" style={{ position: "relative" }}>
                  <span aria-hidden style={dotStyle} />
                  <span style={screenReaderOnly}>
                    {t("integrations.changes.title")}
                  </span>
                </span>
              )}
            </span>
            {tabLine?.(scope)}
          </button>
        ))}
      </div>
      {alert}
      {gone && (
        <p
          role="status"
          data-member-gone
          style={{
            ...hintText,
            color: "var(--orange-text)",
            margin: "0 0 10px",
          }}
        >
          {rich("integrations.memberGone", { member: <Data>{gone}</Data> })}
        </p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)" }}>
        {SCOPES.map((scope) => (
          <div
            key={scope}
            role="tabpanel"
            className={panelClass}
            id={`${id}-panel-${scope}`}
            aria-labelledby={`${id}-tab-${scope}`}
            data-integrations-card={scope}
            data-integrations-member={
              scope === "personal" && other !== null ? other : undefined
            }
            inert={scope !== open}
            onClickCapture={onPanelClick?.(scope)}
            style={{
              gridArea: "1 / 1",
              minWidth: 0,
              visibility: scope === open ? undefined : "hidden",
            }}
          >
            {head(scope)}
            {scope === "personal" && other === null && (
              <ChangedForYou tab={page} items={changes} />
            )}
            {children(scope)}
          </div>
        ))}
      </div>
    </section>
  );
}

export const oneLine: CSSProperties = {
  minWidth: 0,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

// Also the tabs of the Messages page.
export const tabListStyle: CSSProperties = {
  display: "flex",
  gap: 4,
  padding: 3,
  borderRadius: 10,
  background: "var(--bg-subtle)",
  border: "1px solid var(--border-subtle)",
  margin: "0 0 12px",
};

export const tabStyle = (
  selected: boolean,
  orange: boolean,
  isMobile: boolean,
): CSSProperties => ({
  flex: "1 1 0",
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
  textAlign: "left",
  padding: isMobile ? 8 : "9px 12px",
  borderRadius: 7,
  cursor: "pointer",
  border: `1px solid ${
    !selected
      ? "transparent"
      : orange
        ? "var(--orange-border)"
        : "var(--accent)"
  }`,
  background: selected ? "var(--bg-input)" : "var(--bg-hover)",
  color: orange
    ? "var(--orange-text)"
    : selected
      ? "var(--text-primary)"
      : "var(--text-secondary)",
  fontFamily: "inherit",
});

const dotStyle: CSSProperties = {
  display: "block",
  width: 7,
  height: 7,
  borderRadius: "50%",
  background: "var(--accent)",
};

const screenReaderOnly: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};
