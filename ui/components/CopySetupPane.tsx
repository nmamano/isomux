// Settings > "Finish the copy" (task 63490736): what this copied office still
// needs, one row for each thing. A value is typed in its row; what has a form
// of its own is linked. ui/copy-setup.ts holds the data.

import {
  useContext,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { CopyRow } from "../../shared/office-copy.ts";
import type {
  McpServerCreateReq,
  WebhookSecretRes,
} from "../../shared/contract-shapes.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import type { WebhookWire } from "../../shared/types.ts";
import { officeLinkFor } from "../../shared/office-links.ts";
import { apiFetch } from "../api.ts";
import { heldRows, isTyped, useCopySetup } from "../copy-setup.ts";
import {
  getCopySetupLayout,
  type CopySetupLayout,
} from "../device-settings.ts";
import { errorReason, reasonText } from "../error-text.ts";
import { useI18n } from "../i18n.tsx";
import { Btn, Placeholder } from "../integrations/kit.tsx";
import {
  failMcpSignIn,
  startMcpSignIn,
} from "../integrations/sign-in-return.ts";
import { basePath, type Target } from "../integrations/target.ts";
import { OfficeLinkOpener, officeLinkLabel } from "../office-link.tsx";
import { useAppState } from "../store.tsx";
import {
  cardStyle,
  hint,
  MintedSecretBox,
  MintedUrlBox,
} from "./access-shared.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { Data } from "./Data.tsx";
import { dialogInput } from "./dialog-styles.ts";
import { useMintSignInLink } from "./InvitesPane.tsx";
import { MaskedInput } from "./MaskedInput.tsx";

export { heldRows };

const line: CSSProperties = { ...hint, margin: "4px 0 0" };
const warning: CSSProperties = { ...line, color: "var(--red-text)" };
// One height with and without a name in it.
const titleStyle: CSSProperties = {
  fontSize: 13,
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  columnGap: 6,
  minHeight: 24,
};
const controls: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "center",
  marginTop: 8,
};

// Where the form of a kind is, for a row with no control of its own.
const LINKS: Partial<Record<CopyRow["kind"], string>> = {
  provider: "/integrations/providers",
  mail: "/settings/mail",
  "company-sign-in": "/settings/sign-in",
  "discord-bot": "/integrations/messages",
  "telegram-bot": "/integrations/messages",
  whatsapp: "/integrations/messages",
  gmail: "/integrations/messages",
  "pager-webhook": "/settings/notifications",
  "api-token": "/integrations/api-tokens",
  browser: "/integrations/browser",
  computer: "/integrations/computer",
};

const KIND_LABEL = {
  secret: "copySetup.kind.secret",
  variable: "copySetup.kind.variable",
  "mcp-server": "copySetup.kind.mcpServer",
  provider: "copySetup.kind.provider",
  mail: "copySetup.kind.mail",
  "company-sign-in": "copySetup.kind.companySignIn",
  "discord-bot": "copySetup.kind.discordBot",
  "telegram-bot": "copySetup.kind.telegramBot",
  whatsapp: "copySetup.kind.whatsapp",
  gmail: "copySetup.kind.gmail",
  "pager-webhook": "copySetup.kind.pagerWebhook",
  webhook: "copySetup.kind.webhook",
  "api-token": "copySetup.kind.apiToken",
  browser: "copySetup.kind.browser",
  computer: "copySetup.kind.computer",
  schedule: "copySetup.kind.schedule",
  app: "copySetup.kind.app",
  folder: "copySetup.kind.folder",
  "os-user": "copySetup.kind.osUser",
} as const satisfies Record<CopyRow["kind"], PlainMessageKey>;

const PROVIDERS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};

const membersHeading: CSSProperties = { fontSize: 13, margin: "20px 0 0" };
const typedInput: CSSProperties = {
  ...dialogInput,
  flex: "1 1 120px",
  minWidth: 0,
  width: "auto",
};

/** No answer yet: the cards that this device saw last, with no names. */
function Held({ rows, members }: CopySetupLayout) {
  const { t } = useI18n();
  const skip = (
    <Btn small disabled>
      {t("copySetup.skip")}
    </Btn>
  );
  return (
    <>
      {rows.map((typed, i) => (
        <section key={i} style={{ ...cardStyle, marginTop: 10 }}>
          <div style={titleStyle}>
            <Placeholder width="12em" />
          </div>
          {!typed && (
            <p style={line}>
              <Placeholder width="16em" />
            </p>
          )}
          <div style={controls}>
            {typed && <input disabled style={typedInput} />}
            {skip}
          </div>
        </section>
      ))}
      {members > 0 && <h4 style={membersHeading}>{t("copySetup.members")}</h4>}
      {Array.from({ length: members }, (_, i) => (
        <section key={i} style={{ ...cardStyle, marginTop: 10 }}>
          <div style={{ ...controls, marginTop: 0 }}>
            <span style={{ ...titleStyle, flex: 1 }}>
              <Placeholder width="8em" />
            </span>
            <Btn small disabled>
              {t("settings.invites.createLink")}
            </Btn>
          </div>
        </section>
      ))}
    </>
  );
}

const join = (items: ReactNode[]): ReactNode =>
  items.map((item, i) => (
    <span key={i}>
      {i > 0 && ", "}
      {item}
    </span>
  ));
const values = (names: string[]) => join(names.map((n) => <Data>{n}</Data>));

export function CopySetupPane({
  onOpenMember,
}: {
  /** Opens a member's own settings: their OS user is there. */
  onOpenMember?: (userId: string) => void;
}): React.ReactElement {
  const { t } = useI18n();
  const { sessionContext, users } = useAppState();
  const { res, rows, error, refresh } = useCopySetup();
  const [held] = useState(getCopySetupLayout);
  const nameOf = (userId: string) =>
    [...users.values()].find((u) => u.id === userId)?.name ?? userId;
  return (
    <div data-testid="copy-setup" aria-busy={res === null && error === null}>
      <h3 className="agent-settings-group-title">{t("copySetup.title")}</h3>
      <p style={{ ...hint, margin: "6px 0 0" }}>{t("copySetup.intro")}</p>
      <p style={{ ...hint, margin: "6px 0 0" }}>{t("copySetup.memory")}</p>
      {error !== null && (
        <p role="alert" style={warning}>
          {reasonText(t, errorReason(error))}
        </p>
      )}
      {res === null && error === null && <Held {...held} />}
      {res && rows.length === 0 && res.members.length === 0 && (
        <p style={{ ...line, marginTop: 16 }}>{t("copySetup.empty")}</p>
      )}
      {rows.map(({ row, done }) => (
        <Row
          key={row.id}
          row={row}
          done={done}
          target={
            row.owner.kind === "office"
              ? { kind: "office" }
              : { kind: "self", username: sessionContext?.username ?? "" }
          }
          memberName={row.kind === "os-user" ? nameOf(row.name) : null}
          secretWaits={rows.some(
            (other) =>
              !other.done &&
              other.row.kind === "secret" &&
              other.row.name === row.mcp?.secret &&
              other.row.owner.kind === row.owner.kind,
          )}
          onOpenMember={onOpenMember}
          onChanged={refresh}
        />
      ))}
      {res && res.members.length > 0 && (
        <>
          <h4 style={membersHeading}>{t("copySetup.members")}</h4>
          {res.members.map((m) => (
            <Member
              key={m.userId}
              userId={m.userId}
              name={nameOf(m.userId)}
              left={m.left}
            />
          ))}
        </>
      )}
      {res && res.cut.length > 0 && (
        <p style={{ ...line, marginTop: 16 }}>{t("copySetup.cut")}</p>
      )}
      {res && res.setAside.length > 0 && (
        <>
          <p style={{ ...line, marginTop: 16 }}>
            {t("officeMove.copy.report.setAside")}
          </p>
          <ul style={{ ...line, paddingLeft: 18, wordBreak: "break-all" }}>
            {res.setAside.map((path) => (
              <li key={path}>
                <Data>{path}</Data>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Row({
  row,
  done,
  target,
  memberName,
  secretWaits,
  onOpenMember,
  onChanged,
}: {
  row: CopyRow;
  done: boolean;
  target: Target;
  /** An os-user row: whose it is. */
  memberName: string | null;
  /** The secret of an MCP row still has no value. */
  secretWaits: boolean;
  onOpenMember?: (userId: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const openLink = useContext(OfficeLinkOpener);
  const [value, setValue] = useState("");
  const [url, setUrl] = useState(row.mcp ? `${row.mcp.origin}/` : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // A webhook's new address and secret: they stay after the row is done, until
  // the member leaves the page.
  const [hook, setHook] = useState<{ url: string; secret: string } | null>(
    null,
  );

  // A write of this row, then the list again.
  const run = async (write: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await write();
      setValue("");
    } catch (err) {
      setError(err);
    }
    // Also after a failure: a part of the write may have landed.
    await onChanged();
    setBusy(false);
  };
  const name = encodeURIComponent(row.name);
  const id = encodeURIComponent(row.target ?? "");
  const saveValue = () =>
    apiFetch(
      "PUT",
      row.kind === "secret"
        ? `${basePath(target)}/secrets/${name}/value`
        : `${basePath(target)}/env/${name}`,
      { value },
    );
  const saveServer = async () => {
    const { mcp } = row;
    if (!mcp) return;
    const body: McpServerCreateReq = {
      name: mcp.name,
      url: url.trim(),
      secret: mcp.oauth ? null : mcp.secret,
      note: mcp.note ?? null,
      ...(mcp.oauth
        ? {
            oauth: {
              ...(mcp.oauth.clientId ? { clientId: mcp.oauth.clientId } : {}),
              ...(value.trim() ? { clientSecret: value.trim() } : {}),
            },
          }
        : {}),
    };
    await apiFetch("POST", `${basePath(target)}/mcp-servers`, body);
    // The browser leaves for the server's sign-in, and comes back to
    // Integrations. A sign-in that does not start goes there too: this row is
    // done, and the server's row there offers it again.
    if (mcp.oauth)
      await startMcpSignIn(target, mcp.name).catch((caught: unknown) =>
        failMcpSignIn(target, mcp.name, caught),
      );
  };
  const turnOn = async () => {
    if (row.kind === "schedule")
      await apiFetch("PATCH", `/api/cronjobs/${id}`, { enabled: true });
    else if (row.kind === "app")
      await apiFetch("POST", `/api/apps/${id}/start`, {});
    else {
      const { secret } = await apiFetch<WebhookSecretRes>(
        "POST",
        `/api/webhooks/${id}/secret`,
      );
      const { url } = await apiFetch<WebhookWire>(
        "PATCH",
        `/api/webhooks/${id}`,
        { enabled: true },
      );
      setHook({ url, secret });
    }
  };

  const typed = isTyped(row);
  const needsClientSecret = row.mcp?.oauth?.clientSecret !== undefined;
  const link = officeLinkFor(LINKS[row.kind] ?? "");
  const button = (
    testId: string,
    label: string,
    onClick: () => void,
    disabled = false,
  ) => (
    <Btn
      small
      data-testid={testId}
      disabled={busy || disabled}
      onClick={onClick}
    >
      {label}
    </Btn>
  );
  return (
    <section
      data-testid="copy-row"
      data-row-id={row.id}
      data-done={done}
      style={{ ...cardStyle, marginTop: 10, opacity: done && !hook ? 0.6 : 1 }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
        <div
          style={{
            ...titleStyle,
            flex: 1,
            minWidth: 0,
            overflowWrap: "anywhere",
          }}
        >
          <Title row={row} memberName={memberName} />
        </div>
        {done && (
          <span style={{ ...hint, margin: 0 }}>{t("copySetup.done")}</span>
        )}
        {row.owner.kind === "office" && (
          <span style={{ ...hint, margin: 0 }}>{t("copySetup.office")}</span>
        )}
      </div>
      {!done && <Hint row={row} secretWaits={secretWaits} />}
      {hook && (
        <>
          <p style={line}>{t("copySetup.hookAddress")}</p>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <code style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
              {hook.url}
            </code>
            <CopyButton getText={() => hook.url} />
          </div>
          <MintedSecretBox
            value={hook.secret}
            label={t("webhooks.setup.secret")}
            hint={t("copySetup.hookSecret")}
            blocked={t("officeMove.out.clipboardBlocked")}
          />
        </>
      )}
      {!done && (
        <div style={controls}>
          {typed && (
            <>
              <MaskedInput
                data-testid="copy-row-value"
                aria-label={row.name}
                value={value}
                disabled={busy}
                onChange={(e) => setValue(e.currentTarget.value)}
                style={typedInput}
              />
              {button(
                "copy-row-save",
                t("common.save"),
                () => void run(saveValue),
                value === "",
              )}
            </>
          )}
          {row.mcp && !secretWaits && (
            <>
              <input
                data-testid="copy-row-url"
                aria-label={t("integrations.mcp.url")}
                value={url}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setUrl(e.currentTarget.value)}
                style={{
                  ...dialogInput,
                  flex: "1 1 240px",
                  width: "auto",
                  fontFamily: "monospace",
                }}
              />
              {needsClientSecret && (
                <MaskedInput
                  data-testid="copy-row-value"
                  aria-label={t("settings.companySignIn.clientSecret")}
                  placeholder={t("settings.companySignIn.clientSecret")}
                  value={value}
                  disabled={busy}
                  onChange={(e) => setValue(e.currentTarget.value)}
                  style={typedInput}
                />
              )}
              {button(
                "copy-row-save",
                t("common.save"),
                () => void run(saveServer),
                !url.trim() || (needsClientSecret && !value.trim()),
              )}
            </>
          )}
          {(row.kind === "schedule" ||
            row.kind === "app" ||
            row.kind === "webhook") &&
            button(
              "copy-row-turn-on",
              t("copySetup.turnOn"),
              () => void run(turnOn),
            )}
          {link &&
            openLink &&
            button(
              "copy-row-open",
              t("copySetup.open", { page: t(officeLinkLabel(link)) }),
              () => openLink(link),
            )}
          {row.kind === "os-user" &&
            onOpenMember &&
            button(
              "copy-row-open",
              t("copySetup.open", { page: t("common.settings") }),
              () => onOpenMember(row.name),
            )}
          {button(
            "copy-row-skip",
            t("copySetup.skip"),
            () =>
              void run(() =>
                apiFetch("POST", "/api/copy-setup/skip", { id: row.id }),
              ),
          )}
        </div>
      )}
      {error !== null && (
        <p role="alert" style={warning}>
          {reasonText(t, errorReason(error))}
        </p>
      )}
    </section>
  );
}

function Title({
  row,
  memberName,
}: {
  row: CopyRow;
  memberName: string | null;
}) {
  const { t } = useI18n();
  const name =
    row.kind === "provider"
      ? (PROVIDERS[row.name] ?? row.name)
      : (memberName ?? row.name);
  return (
    <>
      <span style={{ fontWeight: 600 }}>{t(KIND_LABEL[row.kind])}</span>
      {name !== "" && (
        <span style={{ minWidth: 0 }}>
          <Data>{name}</Data>
        </span>
      )}
    </>
  );
}

// What to do, or what the member cannot see from the title.
function Hint({ row, secretWaits }: { row: CopyRow; secretWaits: boolean }) {
  const { t, rich } = useI18n();
  const names = { names: values(row.names ?? []) };
  const text = (): ReactNode => {
    switch (row.kind) {
      case "secret":
      case "variable":
        return null;
      case "mcp-server":
        return secretWaits
          ? rich("copySetup.hint.mcpSecret", {
              secret: <Data>{row.mcp?.secret ?? ""}</Data>,
            })
          : t("copySetup.hint.mcp");
      case "discord-bot":
      case "telegram-bot":
        return t("copySetup.hint.bot");
      case "whatsapp":
        return t("copySetup.hint.whatsapp");
      case "gmail":
        return t("copySetup.hint.gmail");
      case "api-token":
        return rich("copySetup.hint.apiToken", names);
      case "browser":
      case "computer":
        return rich("copySetup.hint.pair", names);
      case "schedule":
      case "app":
        return t(
          row.wasPublic
            ? "copySetup.hint.appWasPublic"
            : "copySetup.hint.stillRuns",
        );
      case "folder":
        return rich("copySetup.hint.folder", names);
      case "provider":
        return t("copySetup.hint.provider");
      case "mail":
        return t("copySetup.hint.mail");
      case "company-sign-in":
        return t("copySetup.hint.company");
      case "pager-webhook":
        return t("copySetup.hint.pager");
      case "webhook":
        return t("copySetup.hint.webhook");
      case "os-user":
        return t("copySetup.hint.osUser");
    }
  };
  const said = text();
  return (
    <>
      {said !== null && <p style={line}>{said}</p>}
      {row.routes && row.routes.length > 0 && (
        <p style={line}>
          {rich("copySetup.routes", {
            routes: join(
              row.routes.map((r) => (
                <>
                  <Data>{r.place}</Data> → <Data>{r.agent}</Data>
                </>
              )),
            ),
          })}
        </p>
      )}
    </>
  );
}

function Member({
  userId,
  name,
  left,
}: {
  userId: string;
  name: string;
  left: number;
}) {
  const { t, tn } = useI18n();
  const { mint, mintedUrl, error, pending } = useMintSignInLink();
  return (
    <section
      data-testid="copy-member"
      data-user-id={userId}
      style={{ ...cardStyle, marginTop: 10 }}
    >
      <div style={{ ...controls, marginTop: 0 }}>
        <span style={{ ...titleStyle, flex: 1, minWidth: 0 }}>
          <Data>{name}</Data>
          <span style={{ ...hint, margin: 0 }}>
            {tn("copySetup.left", left)}
          </span>
        </span>
        <Btn small disabled={pending} onClick={() => mint(userId)}>
          {t("settings.invites.createLink")}
        </Btn>
      </div>
      {error && <p style={warning}>{error}</p>}
      {mintedUrl && <MintedUrlBox url={mintedUrl} />}
    </section>
  );
}
