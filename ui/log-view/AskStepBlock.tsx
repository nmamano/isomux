// The step of a step ask, done in the card (task e3d1bc63, part 6): a
// provider sign-in, an MCP server sign-in, the browser pairing or a room's
// GitHub link, with the Integrations page's own controls. The server closes
// the ask when it sees the step done (server/step-asks.ts).
//
// A control acts as the viewer. A step on the member's own account (their
// provider sign-in, their browser) draws no control on another member's
// ask, only who does it. An MCP sign-in started here comes back to this
// ask (/inbox/asks/<askId>?mcpSignIn=<code>); a failure shows in the card.

import { useContext, useEffect, useState, type ReactNode } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { getGithubLayout, setGithubLayout } from "../device-settings.ts";
import { useAppState } from "../store.tsx";
import { OfficeLinkOpener } from "../office-link.tsx";
import { officeLinkFor } from "../../shared/office-links.ts";
import { DEFAULT_GITHUB_SYNC_SECRET } from "../../shared/github-sync.ts";
import {
  isActionStep,
  type AskMemberWire,
  type GithubLinkWire,
  type StepAskRequest,
} from "../../shared/types.ts";
import { ProviderSignInCard } from "../components/ProviderSignInCard.tsx";
import { BrowserPane } from "../components/BrowserPane.tsx";
import {
  RoomGithubLink,
  useGithubSecrets,
} from "../integrations/GithubSection.tsx";
import { signInErrorText } from "../integrations/McpSection.tsx";
import { startMcpSignIn } from "../integrations/sign-in-return.ts";
import type { Target } from "../integrations/target.ts";
import { AskSignInResult } from "./ask-sign-in.ts";

export interface McpSignInServer {
  target: Target;
  name: string;
}

// What the card draws for a step: its control, who does it, or null for a
// step this card cannot draw (a later release's kind, a server of a member
// the store does not know), which keeps the ask's link. AskCard reads it to
// decide the link, and AskStepBlock draws it, so the two cannot disagree.
export type StepView =
  | { kind: "others"; step: StepAskRequest["kind"]; name: string | null }
  | {
      kind: "provider-sign-in";
      provider: "claude" | "codex";
      scope: "personal" | "office";
    }
  | { kind: "browser-pairing" }
  // One server of a step ask, or those of the office's card for lost
  // sign-ins (task f4c08421).
  | { kind: "mcp-sign-in"; servers: McpSignInServer[] }
  | { kind: "github-link"; roomId: string };

export function useStepView({
  step,
  memberUserId,
  mcpSignIns,
}: Pick<
  AskMemberWire,
  "step" | "memberUserId" | "mcpSignIns"
>): StepView | null {
  const { sessionContext, users } = useAppState();
  const viewer = sessionContext?.userId ?? null;
  const own = !!viewer && viewer === memberUserId;
  const nameOf = (userId: string | undefined) =>
    [...users.values()].find((u) => u.id === userId)?.name ?? null;
  // Whose server a sign-in is for, or null for a member the store does not
  // know.
  const targetOf = (
    scope: "personal" | "office",
    owner: string | undefined,
  ): Target | null => {
    if (scope === "office") return { kind: "office" };
    const self = !!owner && owner === viewer;
    const username = self ? (sessionContext?.username ?? null) : nameOf(owner);
    if (!owner || username === null) return null;
    return self ? { kind: "self", username } : { kind: "member", username };
  };
  if (mcpSignIns) {
    const servers = mcpSignIns.flatMap(({ scope, name }) => {
      const target = targetOf(scope, memberUserId);
      return target ? [{ target, name }] : [];
    });
    return servers.length > 0 ? { kind: "mcp-sign-in", servers } : null;
  }
  if (!step || isActionStep(step)) return null;
  const others = (): StepView => ({
    kind: "others",
    step: step.kind,
    name: nameOf(memberUserId),
  });
  switch (step.kind) {
    case "provider-sign-in":
      return step.scope === "personal" && !own
        ? others()
        : { kind: step.kind, provider: step.provider, scope: step.scope };
    case "browser-pairing":
      return own ? { kind: step.kind } : others();
    case "mcp-sign-in": {
      const target = targetOf(step.scope, step.ownerUserId);
      return (
        target && { kind: step.kind, servers: [{ target, name: step.name }] }
      );
    }
    case "github-link":
      return { kind: step.kind, roomId: step.roomId };
    default:
      return null;
  }
}

export function AskStepBlock({
  askId,
  view,
  isMobile,
}: {
  askId: string;
  view: StepView;
  isMobile: boolean;
}) {
  let control: React.ReactNode;
  switch (view.kind) {
    case "others":
      control = <OthersStep name={view.name} />;
      break;
    case "provider-sign-in":
      control = (
        <AskProviderSignIn provider={view.provider} scope={view.scope} />
      );
      break;
    case "browser-pairing":
      control = <BrowserPane />;
      break;
    case "mcp-sign-in":
      control = (
        <AskMcpSignIn
          askId={askId}
          servers={view.servers}
          isMobile={isMobile}
        />
      );
      break;
    case "github-link":
      // Keyed by room: the agent can edit the ask to another room, and what
      // the member typed for the first one must not be saved to it.
      control = <AskGithubLink key={view.roomId} roomId={view.roomId} />;
      break;
  }
  return (
    <div
      data-ask-step={view.kind === "others" ? view.step : view.kind}
      style={{
        marginTop: 8,
        fontSize: isMobile ? 13 : 12,
        lineHeight: 1.5,
        color: "var(--text-primary)",
      }}
    >
      {control}
    </div>
  );
}

// A step only the ask's member can do.
function OthersStep({ name }: { name: string | null }) {
  const { t, rich } = useI18n();
  return (
    <p
      data-ask-step-others=""
      style={{ margin: 0, color: "var(--text-muted)" }}
    >
      {name
        ? rich("asks.step.others", { member: <Data>{name}</Data> })
        : t("asks.step.othersUnknown")}
    </p>
  );
}

function AskProviderSignIn({
  provider,
  scope,
}: {
  provider: "claude" | "codex";
  scope: "personal" | "office";
}) {
  const { providerAccounts, sessionContext } = useAppState();
  return (
    <ProviderSignInCard
      provider={provider}
      accounts={providerAccounts}
      scopes={[scope]}
      canChangeOffice={sessionContext?.role === "owner"}
      style={{ marginTop: 0 }}
    />
  );
}

// The Sign in of each MCP server, and the result of one that came back to
// this ask. The way back does not say which server it was for.
function AskMcpSignIn({
  askId,
  servers,
  isMobile,
}: {
  askId: string;
  servers: McpSignInServer[];
  isMobile: boolean;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const returned = useContext(AskSignInResult);
  const only = servers.length === 1 ? servers[0].name : null;
  const mixed =
    servers.some((s) => s.target.kind === "office") &&
    servers.some((s) => s.target.kind !== "office");
  const [busy, setBusy] = useState(false);
  // A fixed code from the way back, or the text of a refused start.
  const [failure, setFailure] = useState<
    { code: string } | { text: ReactNode } | null
  >(() =>
    returned.result?.askId === askId && returned.result.code !== "ok"
      ? { code: returned.result.code }
      : null,
  );
  // The code is this card's once: the next mount does not show it again.
  useEffect(() => {
    if (returned.result?.askId === askId) returned.take();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function signIn({ target, name }: McpSignInServer) {
    setBusy(true);
    setFailure(null);
    try {
      await startMcpSignIn(target, name, askId);
    } catch (caught) {
      setFailure({
        text:
          caught instanceof ApiError
            ? signInErrorText(i18n, caught.detail?.reason, name)
            : t("settings.mcpServers.signInFailed"),
      });
      setBusy(false);
    }
  }

  return (
    <>
      {failure && (
        <p
          role="alert"
          {...("code" in failure
            ? { "data-ask-mcp-sign-in-result": failure.code }
            : {})}
          style={{
            margin: "0 0 6px",
            color: "var(--red-text)",
            overflowWrap: "anywhere",
          }}
        >
          {"code" in failure
            ? signInErrorText(i18n, failure.code, only)
            : failure.text}
        </p>
      )}
      <div style={{ display: "grid", gap: 6 }}>
        {servers.map((server) => {
          const scope = server.target.kind === "office" ? "office" : "personal";
          return (
            <div
              key={`${scope}:${server.name}`}
              data-ask-mcp-server={`${scope}:${server.name}`}
              style={{ display: "flex", alignItems: "center", gap: 10 }}
            >
              {only === null && (
                <span
                  style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
                >
                  <Data>{server.name}</Data>
                  {mixed && scope === "office" && (
                    <span style={{ color: "var(--text-muted)" }}>
                      {" · "}
                      {t("asks.step.officeServer")}
                    </span>
                  )}
                </span>
              )}
              <button
                type="button"
                data-ask-mcp-sign-in=""
                disabled={busy}
                onClick={() => void signIn(server)}
                style={{
                  flexShrink: 0,
                  padding: isMobile ? "8px 14px" : "5px 14px",
                  borderRadius: 8,
                  border: "none",
                  background: "var(--accent-text)",
                  color: "var(--bg-base)",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {failure && only !== null
                  ? t("settings.mcpServers.signInAgain")
                  : t("settings.mcpServers.signIn")}
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

// The GitHub link form of the step's room, as on the Integrations page. While
// the reads are out it is held (dimmed, no typing): the form with the answers
// is a new one, and would drop what the member typed (task 8ca4fefc).
function AskGithubLink({ roomId }: { roomId: string }) {
  const usable = useGithubSecrets();
  const [held] = useState(getGithubLayout);
  // The next load holds the secret part this one ends with. `linked` is about
  // the room the Integrations page opens on, so the card leaves it.
  useEffect(() => {
    if (usable)
      setGithubLayout({ ...getGithubLayout(), secret: usable.length > 0 });
  }, [usable]);
  const openLink = useContext(OfficeLinkOpener);
  const [saved, setSaved] = useState<GithubLinkWire | null | undefined>(
    undefined,
  );
  useEffect(() => {
    let alive = true;
    void apiFetch<{ link: GithubLinkWire | null }>(
      "GET",
      `/api/rooms/${encodeURIComponent(roomId)}/github-link`,
    )
      .then((r) => r.link)
      .catch(() => null)
      .then((link) => {
        if (alive) setSaved(link);
      });
    return () => {
      alive = false;
    };
  }, [roomId]);
  const ready = saved !== undefined && usable !== null;
  const form = (
    <RoomGithubLink
      roomId={roomId}
      saved={saved ?? null}
      usable={usable ?? (held.secret ? [DEFAULT_GITHUB_SYNC_SECRET] : [])}
      waiting={!ready}
      onSecrets={() => {
        const secrets = officeLinkFor("/integrations/secrets");
        if (secrets && openLink) openLink(secrets);
      }}
      onSaved={() => {}}
    />
  );
  return ready ? form : <Reserved dim>{form}</Reserved>;
}
