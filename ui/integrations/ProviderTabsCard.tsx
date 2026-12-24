// The Model providers card (task 92c30c31): the office's sign-ins and the
// viewer's own on two tabs of one card. An owner can pick another member on
// the Personal tab, which then names them in orange. A tab hides the other
// one, so each tab says whose Claude and Codex agents run on its sign-ins now
// (provider-use.ts). The member is the one the Personal tab shows.
//
// Both panels stay mounted in one grid cell: a typed key or a sign-in in
// progress survives a tab change, and the card keeps the height of the taller
// panel. A panel's `visibility: hidden` reaches everything in it, so nothing
// inside a panel may set `visibility: visible`.

import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { IntegrationChange } from "../../shared/contract-shapes.ts";
import type {
  ProviderAccountProvider,
  ProviderAccountScope,
} from "../../shared/types.ts";
import { useAppState } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { Data } from "../components/Data.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import { BuildingIcon, PersonIcon } from "../components/NavIcons.tsx";
import { ChangedForYou, changesOnTab } from "./ChangedForYou.tsx";
import {
  MemberProviders,
  ProvidersSection,
  useMemberSignIns,
  type useProviderAccounts,
} from "./ProvidersSection.tsx";
import { providerScopeUse, type ProviderScopeUse } from "./provider-use.ts";
import { MemberPicker } from "./MemberPicker.tsx";
import { Btn, card, errorText, hintText } from "./kit.tsx";
import type { Role, Target } from "./target.ts";

const SCOPES = ["office", "personal"] as const;

export function ProviderTabsCard({
  target,
  role,
  accounts,
  others,
  onPick,
  gone,
  onGone,
  changes,
}: {
  // Whose sign-ins the Personal tab shows.
  target: Target & { kind: "self" | "member" };
  role: Role;
  accounts: ReturnType<typeof useProviderAccounts>;
  // The other members' names, for the picker.
  others: string[];
  onPick: (member: string | null) => void;
  // A member who left while picked.
  gone: string | null;
  onGone: () => void;
  // What others changed for the viewer.
  changes: IntegrationChange[] | null;
}) {
  const { t, rich } = useI18n();
  const { isMobile } = useAppState();
  const environmentWrite = useCan("environment", "write");
  const other = target.kind === "member" ? target.username : null;
  const memberSignIns = useMemberSignIns(
    target.kind === "member" ? target : null,
    onGone,
  );
  // An owner starts on the office's sign-ins, a member on their own, and a
  // picked member (or one who just left) on Personal.
  const [chosen, setChosen] = useState<ProviderAccountScope | null>(null);
  const open: ProviderAccountScope =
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
  const tabs = useRef<Partial<Record<ProviderAccountScope, HTMLElement>>>({});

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

  // The wires of the member the Personal tab shows. A Refresh keeps the ones
  // it had, so the lines wait only for the first answer.
  const wires = other === null ? accounts.accounts : memberSignIns.accounts;
  const waiting =
    other === null
      ? accounts.accounts.length === 0 && !accounts.loaded
      : wires === null && !memberSignIns.failed;

  const orange = other !== null;
  const changed =
    other === null && changesOnTab("providers", changes).length > 0;
  const label: Record<ProviderAccountScope, ReactNode> = {
    office: t("integrations.office"),
    personal:
      other === null
        ? t("integrations.personal")
        : rich("integrations.providers.tabMember", {
            member: <Data>{other}</Data>,
          }),
  };
  const refresh = (
    <Btn
      small
      disabled={!environmentWrite || accounts.refreshing}
      onClick={accounts.refresh}
      style={{ flexShrink: 0 }}
      data-providers-refresh
    >
      {accounts.refreshing
        ? t("settings.connections.refreshing")
        : t("settings.connections.refresh")}
    </Btn>
  );
  // The line that says who a panel's sign-ins are for, with its controls. On
  // a phone the Personal one puts the words under the picker.
  const who = (scope: ProviderAccountScope) => {
    const wraps = isMobile && scope === "personal" && others.length > 0;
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
        {scope === "personal" && others.length > 0 && (
          <MemberPicker
            target={target}
            role={role}
            others={others}
            onPick={pick}
          />
        )}
        <div
          style={{
            ...hintText,
            flex: wraps ? "1 1 100%" : 1,
            order: wraps ? 1 : undefined,
            minWidth: 0,
          }}
        >
          {scope === "office"
            ? role === "owner"
              ? t("integrations.providers.whoOffice")
              : t("integrations.providers.whoOfficeMember")
            : other === null
              ? t("integrations.providers.whoSelf")
              : rich("integrations.providers.whoMember", {
                  member: <Data>{other}</Data>,
                })}
        </div>
        {scope === "personal" && other !== null ? (
          <Btn
            small
            onClick={() => pick(null)}
            style={{ flexShrink: 0 }}
            data-back-to-yours
          >
            {t("integrations.backToYours")}
          </Btn>
        ) : (
          refresh
        )}
      </div>
    );
  };

  return (
    <section
      data-provider-tabs=""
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
            <UseLine
              use={providerScopeUse(wires ?? [], scope)}
              waiting={waiting}
              member={other}
            />
          </button>
        ))}
      </div>
      {accounts.error && (
        <p role="alert" style={{ ...errorText, margin: "0 0 10px" }}>
          {accounts.error}
        </p>
      )}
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
            className="provider-rows"
            id={`${id}-panel-${scope}`}
            aria-labelledby={`${id}-tab-${scope}`}
            data-integrations-card={scope}
            data-integrations-member={
              scope === "personal" && other !== null ? other : undefined
            }
            inert={scope !== open}
            style={{
              gridArea: "1 / 1",
              minWidth: 0,
              visibility: scope === open ? undefined : "hidden",
            }}
          >
            {who(scope)}
            {scope === "office" ? (
              <ProvidersSection
                target={{ kind: "office" }}
                role={role}
                accounts={accounts}
              />
            ) : target.kind === "self" ? (
              <>
                <ChangedForYou tab="providers" items={changes} />
                <ProvidersSection
                  key={target.username}
                  target={target}
                  role={role}
                  accounts={accounts}
                />
              </>
            ) : (
              <MemberProviders
                key={target.username}
                target={target}
                role={role}
                signIns={memberSignIns}
                onGone={onGone}
              />
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const ENGINE_NAME: Record<ProviderAccountProvider, string> = {
  claude: "Claude",
  codex: "Codex",
};

// The second line of a tab. The longest sentences lie unseen in its cell, so
// the line has its height before the answer comes, at any width and in any
// language.
function UseLine({
  use,
  waiting,
  member,
}: {
  use: ProviderScopeUse;
  waiting: boolean;
  member: string | null;
}) {
  const state = waiting ? "loading" : use.state;
  const engines = (list: readonly ProviderAccountProvider[]) =>
    list.length > 0 ? list.join(" ") : undefined;
  const used = !waiting && use.state === "used" ? use : null;
  return (
    <span
      style={{ ...hintText, fontSize: 11.5, display: "grid", marginTop: 2 }}
    >
      <span
        data-scope-used={state}
        data-scope-works={used ? engines(used.works) : undefined}
        data-scope-broken={used ? engines(used.broken) : undefined}
        style={{ gridArea: "1 / 1", minWidth: 0 }}
      >
        {waiting ? <LoadingDots /> : <UseSentence use={use} member={member} />}
      </span>
      {LONGEST.map((sentence, index) => (
        <span
          key={index}
          aria-hidden
          style={{ gridArea: "1 / 1", minWidth: 0, visibility: "hidden" }}
        >
          <UseSentence use={sentence} member={member} />
        </span>
      ))}
    </span>
  );
}

const LONGEST: readonly ProviderScopeUse[] = [
  { state: "notUsed" },
  { state: "used", works: [], broken: ["claude", "codex"] },
  { state: "used", works: ["claude"], broken: ["codex"] },
];

function UseSentence({
  use,
  member: username,
}: {
  use: ProviderScopeUse;
  member: string | null;
}): ReactNode {
  const { t, rich } = useI18n();
  const member = username === null ? null : <ShortName name={username} />;
  if (use.state === "unknown") return null;
  if (use.state === "notUsed")
    return member
      ? rich("integrations.providers.notUsedMember", { member })
      : t("integrations.providers.notUsed");
  const [works, broken] = [use.works, use.broken].map((list) =>
    list.length === 1 ? ENGINE_NAME[list[0]] : null,
  );
  if (works && broken)
    return member
      ? rich("integrations.providers.mixedMember", { member, works, broken })
      : t("integrations.providers.mixed", { works, broken });
  if (use.broken.length === 0)
    return works
      ? member
        ? rich("integrations.providers.usedOneMember", {
            member,
            engine: works,
          })
        : t("integrations.providers.usedOne", { engine: works })
      : member
        ? rich("integrations.providers.usedBothMember", { member })
        : t("integrations.providers.usedBoth");
  return broken
    ? member
      ? rich("integrations.providers.needsOneMember", {
          member,
          engine: broken,
        })
      : t("integrations.providers.needsOne", { engine: broken })
    : member
      ? rich("integrations.providers.needsBothMember", { member })
      : t("integrations.providers.needsBoth");
}

// A member's name in a tab's second line: a long one ends in an ellipsis.
function ShortName({ name }: { name: string }) {
  return (
    <span
      title={name}
      style={{
        ...oneLine,
        display: "inline-block",
        maxWidth: "9em",
        verticalAlign: "bottom",
      }}
    >
      <Data>{name}</Data>
    </span>
  );
}

const oneLine: CSSProperties = {
  minWidth: 0,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const tabListStyle: CSSProperties = {
  display: "flex",
  gap: 4,
  padding: 3,
  borderRadius: 10,
  background: "var(--bg-subtle)",
  border: "1px solid var(--border-subtle)",
  margin: "0 0 12px",
};

const tabStyle = (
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
