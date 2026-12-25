// The Model providers card (task 92c30c31): the office's sign-ins and the
// viewer's own on two tabs of one card (ScopeTabsCard.tsx). A tab hides the
// other one, so each tab says whose Claude and Codex agents run on its sign-ins
// now (provider-use.ts). The member is the one the Personal tab shows.

import type { ReactNode } from "react";
import type { ProviderAccountProvider } from "../../shared/types.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { Data } from "../components/Data.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import {
  MemberProviders,
  ProvidersSection,
  useMemberSignIns,
  type useProviderAccounts,
} from "./ProvidersSection.tsx";
import { providerScopeUse, type ProviderScopeUse } from "./provider-use.ts";
import {
  ScopeTabsCard,
  oneLine,
  type ScopeTabsProps,
} from "./ScopeTabsCard.tsx";
import { Btn, errorText, hintText } from "./kit.tsx";

export function ProviderTabsCard({
  accounts,
  onGone,
  ...tabs
}: ScopeTabsProps & {
  accounts: ReturnType<typeof useProviderAccounts>;
  onGone: () => void;
}) {
  const { t, rich } = useI18n();
  const environmentWrite = useCan("environment", "write");
  const { target, role } = tabs;
  const other = target.kind === "member" ? target.username : null;
  const memberSignIns = useMemberSignIns(
    target.kind === "member" ? target : null,
    onGone,
  );

  // The wires of the member the Personal tab shows. A Refresh keeps the ones
  // it had, so the lines wait only for the first answer.
  const wires = other === null ? accounts.accounts : memberSignIns.accounts;
  const waiting =
    other === null
      ? accounts.accounts.length === 0 && !accounts.loaded
      : wires === null && !memberSignIns.failed;

  return (
    <ScopeTabsCard
      {...tabs}
      page="providers"
      panelClass="provider-rows"
      cardAttrs={{ "data-provider-tabs": "" }}
      tabLine={(scope) => (
        <UseLine
          use={providerScopeUse(wires ?? [], scope)}
          waiting={waiting}
          member={other}
        />
      )}
      who={(scope) =>
        scope === "office"
          ? role === "owner"
            ? t("integrations.providers.whoOffice")
            : t("integrations.providers.whoOfficeMember")
          : other === null
            ? t("integrations.providers.whoSelf")
            : rich("integrations.providers.whoMember", {
                member: <Data>{other}</Data>,
              })
      }
      action={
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
      }
      alert={
        accounts.error && (
          <p role="alert" style={{ ...errorText, margin: "0 0 10px" }}>
            {accounts.error}
          </p>
        )
      }
    >
      {(scope) =>
        scope === "office" ? (
          <ProvidersSection
            target={{ kind: "office" }}
            role={role}
            accounts={accounts}
          />
        ) : target.kind === "self" ? (
          <ProvidersSection
            key={target.username}
            target={target}
            role={role}
            accounts={accounts}
          />
        ) : (
          <MemberProviders
            key={target.username}
            target={target}
            role={role}
            signIns={memberSignIns}
            onGone={onGone}
          />
        )
      }
    </ScopeTabsCard>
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
