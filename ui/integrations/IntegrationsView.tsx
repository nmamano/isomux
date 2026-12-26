// The Integrations page (task 911c9bbb, design A of the mocks): what agents
// can use, and how the office reaches the viewer. A sidebar like Settings'
// (task db800fd8) lists the tabs. The settings that the office and a member
// both have are on two tabs of one card (ScopeTabsCard.tsx). Browser pairs only
// the viewer's own Chrome (task f2d5cf9f moved it here from Settings); Pager and
// API tokens are the viewer's own too (they moved here from Settings in task
// db800fd8), so they need a session, and API tokens never follow the member
// picker. GitHub issues links a room to a repo and shows only to an owner (it
// moved here from Room settings in task 7ac5ba2e). A member with a permission
// pack sees only the tabs of its areas (task a1d3fa5f). An owner can pick
// another member's personal ones; the card then turns orange, names the member
// and offers a way back, and every form names the member, so an owner cannot
// forget whose items they are changing (Nil, 2026-10-13).
//
// The member choice lives in this component only. Each open starts on You.
// The tab is remembered on the device: an open starts on the last one, except
// an MCP sign-in that came back, which opens MCP servers on the scope of the
// server it signed in to, and a request that names a tab. The page can mount
// before the session: it then holds the tab the open asks for, and falls back
// once it knows that the viewer may not have it. On a phone the list shows
// first, like Settings, unless the open names a tab.

import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useAppState } from "../store.tsx";
import { canUse } from "../hooks/useCan.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import type { ApiTokenArea } from "../../shared/api-token-limits.ts";
import { useI18n } from "../i18n.tsx";
import {
  MyConnectionsProvider,
  useMyConnectionsFailed,
} from "./my-connections.tsx";
import { useProviderAccounts } from "./ProvidersSection.tsx";
import { ProviderTabsCard } from "./ProviderTabsCard.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { AccountUsageCard } from "../components/AccountUsageCard.tsx";
import { MemberUsageCard } from "../components/MemberUsageCard.tsx";
import { McpSection, SignInNotice } from "./McpSection.tsx";
import { SecretsSection } from "./SecretsSection.tsx";
import { VariablesSection } from "./VariablesSection.tsx";
import { VoiceTabsCard } from "./VoiceTabsCard.tsx";
import { ScopeTabsCard, type Scope } from "./ScopeTabsCard.tsx";
import { WhatsAppSection } from "./WhatsAppSection.tsx";
import { DiscordSection } from "./DiscordSection.tsx";
import { TelegramSection } from "./TelegramSection.tsx";
import { ChangedForYou, useIntegrationChanges } from "./ChangedForYou.tsx";
import { GithubSection } from "./GithubSection.tsx";
import {
  ConnectorList,
  EngineMcpList,
  MemberClaudeLists,
} from "./ClaudeLists.tsx";
import { takeSignIn, type SignInNote } from "./sign-in-return.ts";
import { Btn, card, hintText } from "./kit.tsx";
import { Data } from "../components/Data.tsx";
import { targetKey, type Role, type Target } from "./target.ts";
import { PersonIcon } from "../components/NavIcons.tsx";
import {
  getIntegrationsLayout,
  getIntegrationsTab,
  setIntegrationsLayout,
  setIntegrationsTab,
} from "../device-settings.ts";
import { BrowserPane } from "../components/BrowserPane.tsx";
import { ComputerPane } from "../components/ComputerPane.tsx";
import { PagerSettingsPane } from "../components/PagerSettingsPane.tsx";
import { TAB_LABEL } from "../office-link.tsx";
import { hasRequestSupport, RequestSupport } from "./RequestSupport.tsx";
import { ApiTokensPane } from "../components/ApiTokensPane.tsx";
import { isExpandedEditorOpen } from "../components/ExpandableTextarea.tsx";
import { isConfirmArmed } from "../hooks/useConfirmStep.ts";
import {
  SidebarGroupRows,
  type SidebarGroup,
} from "../components/SidebarGroups.tsx";
import { SidebarPage } from "../components/SidebarPage.tsx";
import {
  INTEGRATIONS_TABS,
  type IntegrationsTab,
} from "../../shared/office-links.ts";

export type IntegrationsRequest = {
  // The result code of an MCP sign-in that came back (?mcpSignIn=<code>).
  signIn?: string;
  // The tab to open on, for a door that names one.
  tab?: IntegrationsTab;
  // The Voice tab marks its Calls row (the phone button's door).
  forCalls?: true;
};

export type { IntegrationsTab };
// The tabs shown only with a session.
const SELF_TABS: readonly IntegrationsTab[] = [
  "pager",
  "api-tokens",
  "messaging",
];
// The tabs with a personal card and no office card: a member's own setting,
// which an owner can also set for a member (task 7a3b4114).
const MEMBER_TABS: readonly IntegrationsTab[] = ["pager"];

// The area of the routes each tab calls; null for none (API tokens) or for
// owners only (GitHub issues: an owner has no pack).
const TAB_AREA: Record<IntegrationsTab, ApiTokenArea | null> = {
  providers: "environment",
  mcp: "environment",
  secrets: "environment",
  variables: "environment",
  voice: "voice",
  browser: "agents",
  computer: "agents",
  github: null,
  pager: "pager",
  "api-tokens": null,
  messaging: "environment",
};

const TAB_INTRO = {
  providers: "integrations.tabIntro.providers",
  mcp: "integrations.tabIntro.mcp",
  secrets: "integrations.tabIntro.secrets",
  variables: "integrations.tabIntro.variables",
  voice: "integrations.tabIntro.voice",
  browser: "browser.intro",
  computer: "computer.intro",
  github: "integrations.tabIntro.github",
  // Pager and API tokens: the panes carry their own intro. Messaging has none.
  pager: null,
  "api-tokens": null,
  messaging: null,
} as const;

type IntegrationsProps = {
  onClose: () => void;
  request?: IntegrationsRequest | null;
  onRequestHandled?: () => void;
};

// The caller's connections list is read once for the whole page.
export function IntegrationsView(props: IntegrationsProps) {
  return (
    <MyConnectionsProvider>
      <IntegrationsPage {...props} />
    </MyConnectionsProvider>
  );
}

function IntegrationsPage({
  onClose,
  request = null,
  onRequestHandled,
}: IntegrationsProps) {
  const { isMobile, sessionContext, users, hasReceivedInitialState } =
    useAppState();
  const { t, rich } = useI18n();
  const role: Role = sessionContext?.role === "owner" ? "owner" : "member";
  const self = sessionContext?.username ?? "";
  // The member's line above a tab's intro. Until the session says who is
  // viewing, the page holds what it showed last, so the cards do not move.
  const [heldLayout] = useState(getIntegrationsLayout);
  const sessionRole = sessionContext?.role;
  const memberLine = sessionRole
    ? sessionRole !== "owner"
    : heldLayout.memberLine;
  useEffect(() => {
    if (sessionRole)
      setIntegrationsLayout({ memberLine: sessionRole !== "owner" });
  }, [sessionRole]);

  // Shared with the server, which checks an ask's link to a tab. Pager and
  // API tokens show only with a session, GitHub issues only to an owner, and
  // a tab outside the member's pack not at all; a remembered or requested one
  // the viewer lacks falls back like an unknown tab. While the session is
  // still to come, every tab is held as if the viewer may have it.
  const waiting = !sessionContext && !hasReceivedInitialState;
  const selfUser = useSelfUser();
  // The list draws GitHub issues for a member too, disabled, so the rows
  // keep their place; `tabs` holds only what the viewer may open.
  const listed = INTEGRATIONS_TABS.filter((id) => {
    const area = TAB_AREA[id];
    return (
      (sessionContext || waiting || !SELF_TABS.includes(id)) &&
      (area === null || canUse(selfUser, area, "read"))
    );
  });
  const tabs = listed.filter((id) => role === "owner" || id !== "github");
  const canEnvironment = canUse(selfUser, "environment", "read");

  // Read once: the request is one-shot, and App clears it below.
  const [initial] = useState(() => request);
  const requestedTab = initial?.tab ?? null;
  // The tabs to open on, best first; a pick replaces them all. Not filtered
  // here: the session, the role and the pack can arrive or change while the
  // page is open, and the device keeps the choice.
  const [wishes, setWishes] = useState<readonly IntegrationsTab[]>(() =>
    [
      initial?.signIn ? ("mcp" as const) : null,
      requestedTab,
      getIntegrationsTab(INTEGRATIONS_TABS),
    ].filter((id) => id !== null),
  );
  const tab =
    wishes.find((id) => waiting || tabs.includes(id)) ?? tabs[0] ?? "providers";
  // The panes of the viewer's own settings draw their held form meanwhile. A
  // page that has loaded with no session draws none.
  const ownPanes = !!sessionContext || waiting;
  const onRequestedTab = requestedTab !== null && tab === requestedTab;
  // On a phone the list and a tab take turns, like Settings: the list shows
  // first unless the open names a tab the viewer may have. Null until the
  // member goes to one of the two.
  const [openedOnPhone] = useState(isMobile);
  const [listChosen, setListShown] = useState<boolean | null>(null);
  const listShown =
    listChosen ?? (openedOnPhone && !initial?.signIn && !onRequestedTab);
  // The scope a link inside the page asks for; null opens the default one.
  const [door, setDoor] = useState<Scope | null>(null);
  const setTab = (next: IntegrationsTab, scope?: Scope) => {
    setWishes([next]);
    setDoor(scope ?? null);
    setIntegrationsTab(next);
    setListShown(false);
  };
  const others = [...users.values()]
    .filter((user) => user.id !== sessionContext?.userId)
    .sort((a, b) => a.name.localeCompare(b.name));
  // A card's member as a user id, for what is keyed by id (a secret's apps);
  // null for the office or a member the page does not know.
  const userIdOf = (target: Target): string | null =>
    target.kind === "office"
      ? null
      : target.kind === "self"
        ? (sessionContext?.userId ?? null)
        : ([...users.values()].find((user) => user.name === target.username)
            ?.id ?? null);
  // The result of an MCP sign-in that came back, with the note the page left
  // before it went: which server, on whose card. With the note it shows on
  // the server's row until the next action on that card; without one, at
  // the top of the tab.
  const [signIn, setSignIn] = useState<{
    code: string;
    note: SignInNote | null;
  } | null>(() =>
    initial?.signIn ? { code: initial.signIn, note: takeSignIn() } : null,
  );
  // Its tab on the MCP servers page. From the note, not the target: the roster
  // may not know the member yet.
  const signInScope: Scope | null =
    tab === "mcp" && signIn?.note
      ? signIn.note.target.kind === "office"
        ? "office"
        : "personal"
      : null;
  // The other member on the Personal tab. A sign-in for one opens on them; the
  // page can mount before the session says that the viewer is an owner, who
  // alone may pick.
  const [picked, setMember] = useState<string | null>(() =>
    signIn?.note?.target.kind === "member" ? signIn.note.target.username : null,
  );
  const member =
    role === "owner" && picked?.toLowerCase() !== self.toLowerCase()
      ? picked
      : null;
  // A member who left the office while picked: the card goes back to You and
  // says so, never an empty card under their name.
  const [gone, setGone] = useState<string | null>(null);
  const connectionsFailed = useMyConnectionsFailed();

  // A named tab counts as picked, so the next open starts there too: once the
  // viewer's own record, which carries the pack, says that they may have it.
  const requestOpened =
    onRequestedTab && (hasReceivedInitialState || selfUser !== null);
  useEffect(() => {
    if (requestOpened && requestedTab) setIntegrationsTab(requestedTab);
  }, [requestOpened, requestedTab]);

  useEffect(() => {
    if (request) onRequestHandled?.();
    // Once, on mount: the page has what it needs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A member who leaves the office (or is renamed) while picked: back to You.
  // Before the roster arrives nobody is known yet, which is not the same.
  const memberKnown =
    member !== null && others.some((user) => user.name === member);
  const goneMember =
    gone ?? (member !== null && !memberKnown && users.size > 0 ? member : null);
  const selfTarget = { kind: "self", username: self } as const;
  const personal: Target & { kind: "self" | "member" } =
    member !== null && memberKnown
      ? { kind: "member", username: member }
      : selfTarget;
  const pick = (next: string | null) => {
    setGone(null);
    setMember(next);
  };
  const memberGone = () => {
    if (personal.kind !== "member") return;
    setGone(personal.username);
    setMember(null);
  };
  const office: Target = { kind: "office" };

  // The sign-in result for this card's servers, if any.
  const signInFor = (target: Target) =>
    signIn?.note && targetKey(signIn.note.target) === targetKey(target)
      ? { code: signIn.code, server: signIn.note.server }
      : null;
  // The next action on that scope (a button, a link, a field) clears it.
  const actOn = (scope: Scope) => (e: MouseEvent) => {
    if (
      signInFor(scope === "office" ? office : personal) &&
      e.target instanceof Element &&
      e.target.closest("button, a, input, select, textarea, label, summary")
    )
      setSignIn(null);
  };

  const accounts = useProviderAccounts(canEnvironment);

  function section(target: Target): ReactNode {
    // What the office panel reads depends on the role, which can arrive after
    // the page: a new role reads again.
    const key = `${tab}:${targetKey(target)}${target.kind === "office" ? `:${role}` : ""}`;
    switch (tab) {
      case "mcp":
        return (
          <div key={key}>
            <McpSection
              target={target}
              role={role}
              onGone={memberGone}
              signIn={signInFor(target)}
            />
            {target.kind === "member" ? (
              <MemberClaudeLists username={target.username} />
            ) : (
              <>
                <ConnectorList
                  scope={target.kind === "office" ? "office" : "personal"}
                />
                <EngineMcpList
                  scope={target.kind === "office" ? "office" : "personal"}
                />
              </>
            )}
          </div>
        );
      case "secrets":
        return (
          <SecretsSection
            key={key}
            target={target}
            role={role}
            ownerUserId={userIdOf(target)}
            onGone={memberGone}
          />
        );
      case "variables":
        return (
          <VariablesSection
            key={key}
            target={target}
            role={role}
            onGone={memberGone}
          />
        );
      case "pager":
        // The pager is per signed-in member: until the session names them, the
        // pane reads nothing.
        return ownPanes ? (
          <PagerSettingsPane
            key={key}
            username={target.kind === "office" ? self : target.username}
            member={target.kind === "member" ? target.username : undefined}
          />
        ) : null;
      // These tabs draw their panes on the page below.
      case "providers":
      case "voice":
      case "browser":
      case "computer":
      case "github":
      case "api-tokens":
      case "messaging":
        return null;
    }
  }

  // The viewer's own card lists what others changed for them on this tab.
  const changes = useIntegrationChanges(!!sessionContext && canEnvironment);
  const otherNames = others.map((user) => user.name);
  const personalCard = (
    <PersonalCard
      target={personal}
      role={role}
      others={otherNames}
      onPick={pick}
      // The roster comes after the session, before the office state.
      waiting={!hasReceivedInitialState}
      gone={goneMember}
    >
      {personal.kind === "self" && <ChangedForYou tab={tab} items={changes} />}
      {section(personal)}
    </PersonalCard>
  );

  // Escape on a phone's tab goes back to the list, like Settings. Capture and
  // stopPropagation, so App's own Escape never closes the page instead.
  useEffect(() => {
    if (!isMobile || listShown) return;
    function handleKey(e: KeyboardEvent) {
      // An armed confirm step takes Escape to end itself.
      if (e.key !== "Escape" || isExpandedEditorOpen() || isConfirmArmed())
        return;
      e.stopPropagation();
      setListShown(true);
    }
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [isMobile, listShown]);

  // One unlabelled group: the page title already names it.
  const group: SidebarGroup<IntegrationsTab> = {
    id: "integrations",
    rows: listed.map((id) => ({
      key: id,
      label: t(TAB_LABEL[id]),
      selected: id === tab,
      target: id,
      disabled: !tabs.includes(id),
    })),
  };
  const intro = TAB_INTRO[tab];
  const applies = (
    <p style={{ ...hintText, marginTop: 8 }}>{t("integrations.applies")}</p>
  );
  return (
    <SidebarPage
      rootAttrs={{ "data-integrations-page": "" }}
      title={t("common.integrations")}
      onClose={onClose}
      listShown={listShown}
      onBackToList={() => setListShown(true)}
      backLabel={t("common.integrations")}
      backAttrs={{ "data-integrations-back": "" }}
      listLabel={t("common.integrations")}
      list={
        <SidebarGroupRows
          group={group}
          first
          onSelect={(next) => setTab(next)}
          rowAttrs={(row) => ({ "data-integrations-tab": row.target })}
        />
      }
    >
      <div
        style={{
          maxWidth: 900,
          padding: isMobile ? "14px 14px 40px" : "20px 24px 60px",
        }}
      >
        {intro !== null && (
          <>
            {memberLine && tab !== "browser" && (
              <p style={{ ...hintText, margin: "0 0 16px" }}>
                {t("integrations.memberIntro")}
              </p>
            )}
            <p style={{ ...hintText, margin: "0 0 16px" }}>
              {t(intro)}
              {tab === "secrets" && (
                <>
                  <br />
                  {t("integrations.secretsHonesty")}
                </>
              )}
            </p>
          </>
        )}
        {/* No note, or none for a card on this page. */}
        {signIn &&
          !signInFor(office) &&
          !signInFor(personal) &&
          tab === "mcp" && (
            <SignInNotice
              code={signIn.code}
              server={null}
              style={{ margin: "0 0 14px" }}
            />
          )}
        {connectionsFailed && tab === "mcp" && (
          <p
            role="alert"
            data-connections-failed
            style={{
              ...hintText,
              color: "var(--red-text)",
              margin: "0 0 14px",
            }}
          >
            {t("integrations.connectionsFailed")}
          </p>
        )}

        {MEMBER_TABS.includes(tab) ? (
          personalCard
        ) : tab === "browser" ? (
          // Only a session has its own Chrome to pair.
          ownPanes && <BrowserPane />
        ) : tab === "computer" ? (
          // Only a session pairs its own computer.
          ownPanes && <ComputerPane />
        ) : tab === "github" ? (
          // Its reads are an owner's, and its form needs the rooms. The token
          // is an office secret.
          <GithubSection
            waiting={role !== "owner" || !hasReceivedInitialState}
            onSecrets={() => setTab("secrets", "office")}
          />
        ) : tab === "api-tokens" ? (
          ownPanes && <ApiTokensPane />
        ) : tab === "messaging" ? (
          // The viewer's own phone and bots, on a Personal card: never
          // another member's, so the card has no picker.
          ownPanes && (
            <PersonalCard
              target={selfTarget}
              role={role}
              others={otherNames}
              gone={null}
            >
              <WhatsAppSection />
              <DiscordSection />
              <TelegramSection />
            </PersonalCard>
          )
        ) : tab === "providers" ? (
          <>
            {/* Usage of every account, above the sign-ins (Nil, 2026-11-20):
                the office's and, for an owner, every member's. */}
            {sessionContext && (
              <AccountUsageCard
                style={{ ...card, marginBottom: 16 }}
                viewer={{ username: self, owner: role === "owner" }}
              />
            )}
            <ProviderTabsCard
              target={personal}
              role={role}
              accounts={accounts}
              others={otherNames}
              onPick={pick}
              gone={goneMember}
              onGone={memberGone}
              changes={changes}
            />
            {/* The office's own switches, whichever tab is open (Nil,
                2026-12-22). */}
            <MemberUsageCard style={card} readOnly={role !== "owner"} />
            {applies}
          </>
        ) : tab === "voice" ? (
          <VoiceTabsCard
            target={personal}
            role={role}
            others={otherNames}
            onPick={pick}
            gone={goneMember}
            onGone={memberGone}
            changes={changes}
            onVariables={(scope) => setTab("variables", scope)}
            forCalls={initial?.forCalls}
          />
        ) : tab === "mcp" || tab === "secrets" || tab === "variables" ? (
          <>
            <ScopeTabsCard
              // Each page starts on its own first tab.
              key={tab}
              page={tab}
              target={personal}
              role={role}
              others={otherNames}
              onPick={pick}
              gone={goneMember}
              changes={changes}
              opensOn={signInScope ?? door ?? undefined}
              who={(scope) =>
                scope === "office"
                  ? role === "owner"
                    ? t("integrations.officeWho")
                    : t("integrations.officeWhoMember")
                  : personal.kind === "member"
                    ? rich("integrations.personalWhoMember", {
                        member: <Data>{personal.username}</Data>,
                      })
                    : t("integrations.personalWhoSelf")
              }
              onPanelClick={actOn}
            >
              {(scope) => section(scope === "office" ? office : personal)}
            </ScopeTabsCard>
            {applies}
          </>
        ) : null}
        {hasRequestSupport(tab) && <RequestSupport tab={tab} />}
      </div>
    </SidebarPage>
  );
}

// The card of a page with no office settings. An owner picks whose items it
// shows; another member's turn the card orange, put their name in the title and
// offer the way back.
function PersonalCard({
  target,
  role,
  others,
  onPick,
  waiting = false,
  gone,
  children,
}: {
  target: Target;
  role: Role;
  others: string[];
  // Absent: the items are the viewer's own only, and the card has no picker.
  onPick?: (member: string | null) => void;
  // The roster is still to come: the picker keeps its place.
  waiting?: boolean;
  // A member who left while picked.
  gone: string | null;
  children: ReactNode;
}) {
  const { t, rich } = useI18n();
  const other = target.kind === "member";
  const picker =
    onPick && (others.length > 0 || waiting) ? (
      <MemberPicker
        target={target}
        role={role}
        others={others}
        onPick={onPick}
      />
    ) : null;
  return (
    <section
      data-integrations-card="personal"
      data-integrations-member={other ? target.username : undefined}
      style={{
        ...card,
        marginTop: 14,
        ...(other
          ? {
              border: "1.5px solid var(--orange-border)",
              boxShadow: "inset 4px 0 0 var(--orange-border)",
            }
          : {}),
      }}
    >
      {/* The picker, then the way back, wrap under the title when they do not
          fit (Nil, 2026-10-14). */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          margin: "0 0 8px",
          flexWrap: "wrap",
        }}
      >
        <h2
          data-card-title
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 13,
            fontWeight: 700,
            margin: 0,
            color: other ? "var(--orange-text)" : undefined,
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span
            aria-hidden
            data-card-icon=""
            style={{
              color: other ? "var(--orange-text)" : "var(--text-muted)",
            }}
          >
            {PersonIcon}
          </span>
          {/* One flex item, so the name chip stays inside its sentence. */}
          <span>
            {other
              ? rich("integrations.memberTitle", {
                  member: <Data>{target.username}</Data>,
                })
              : t("integrations.personal")}
          </span>
          {picker}
        </h2>
        {other && onPick && (
          <Btn
            small
            onClick={() => onPick(null)}
            style={{ flexShrink: 0 }}
            data-back-to-yours
          >
            {t("integrations.backToYours")}
          </Btn>
        )}
      </div>
      {gone && (
        <p
          role="status"
          data-member-gone
          style={{
            ...hintText,
            color: "var(--orange-text)",
            margin: "0 0 8px",
          }}
        >
          {rich("integrations.memberGone", { member: <Data>{gone}</Data> })}
        </p>
      )}
      {children}
    </section>
  );
}
