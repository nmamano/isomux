// Owner sign-in links: an invite signs a device in as an EXISTING member.
// Members are created in the Members list first.

import { useMemo, useState } from "react";
import { useAppState } from "../store.tsx";
import { apiFetch, ApiError } from "../api.ts";
import type { InviteWire, UserRecord } from "../../shared/types.ts";
import type { MemberSignInLinkRes } from "../../shared/contract-shapes.ts";
import { Data } from "./Data.tsx";
import { useI18n } from "../i18n.tsx";
import { dialogInput, dialogSaveBtn } from "./dialog-styles.ts";
import {
  InvitesTable,
  MintedUrlBox,
  renderListSection,
  subsectionHeader,
  subLabel,
  hint,
  cardStyle,
} from "./access-shared.tsx";
import { noTranslate } from "../no-translate.ts";

// In Settings > Office > Sign-in.
export function InvitesPane() {
  const { invitesList, invitesLoaded } = useAppState();
  const i18n = useI18n();
  const { t, rich } = i18n;

  return (
    <div style={{ marginTop: 24 }}>
      <h5 style={subsectionHeader}>{t("settings.sidebar.signInLinks")}</h5>
      <p style={hint}>
        {rich("settings.invites.intro", { i: (chunk) => <i>{chunk}</i> })}
      </p>

      <SignInLinkForm />

      <h5 style={subsectionHeader}>{t("settings.invites.outstanding")}</h5>
      {renderListSection(i18n, invitesList, invitesLoaded, (rows) => (
        <InvitesTable invites={rows} extend />
      ))}
    </div>
  );
}

// Mints a member's sign-in link (POST /api/invites, target by stable userId;
// the server derives name/role and replaces any prior outstanding link for
// them). Shared by the Invites card and the button on a pending member's page.
export function useMintSignInLink() {
  const { t } = useI18n();
  const { users } = useAppState();
  const [mintedUrl, setMintedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function mint(userId: string, onMinted?: () => void) {
    if (pending) return;
    setPending(true);
    setError(null);
    setMintedUrl(null);
    apiFetch<{ url: string; invite: InviteWire }>("POST", "/api/invites", {
      userId,
    })
      .then((r) => {
        setMintedUrl(r.url);
        onMinted?.();
      })
      .catch((err) => {
        const name = [...users.values()].find((u) => u.id === userId)?.name;
        setError(
          !(err instanceof ApiError)
            ? t("settings.invites.createLinkFailed")
            : err.code === "company_account_only" && name
              ? t("settings.invites.companyAccountOnly", { name })
              : err.message,
        );
      })
      .finally(() => setPending(false));
  }

  return { mint, mintedUrl, error, setError, pending };
}

// Owner-only card: mint a sign-in link FOR an existing member, picked from a
// dropdown. The same link signs a new member in for the first time or gets a
// locked-out member back.
function SignInLinkForm() {
  const { users } = useAppState();
  const { t } = useI18n();
  const [userId, setUserId] = useState("");
  const { mint, mintedUrl, error, setError, pending } = useMintSignInLink();
  const userList = useMemo(
    () => [...users.values()].sort((a, b) => a.name.localeCompare(b.name)),
    [users],
  );

  function submit() {
    if (!userId) return;
    mint(userId, () => setUserId(""));
  }

  return (
    <div style={cardStyle}>
      <p style={{ ...hint, marginTop: 0 }}>{t("settings.invites.linkHint")}</p>
      <label style={subLabel}>{t("common.user")}</label>
      <select
        {...noTranslate()}
        value={userId}
        onChange={(e) => {
          setUserId(e.target.value);
          setError(null);
        }}
        style={dialogInput}
      >
        <option value="">{t("settings.invites.selectUser")}</option>
        {userList.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </select>
      {error && (
        <p
          style={{ fontSize: 11, color: "var(--red-text)", margin: "6px 0 0" }}
        >
          {error}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button
          onClick={submit}
          disabled={pending || !userId}
          style={{
            ...dialogSaveBtn,
          }}
        >
          {pending
            ? t("settings.invites.creatingLink")
            : t("settings.invites.createLink")}
        </button>
      </div>
      {mintedUrl && <MintedUrlBox url={mintedUrl} />}
    </div>
  );
}

// On an owner's view of a member who has not signed in yet (right after the
// create, too): the next step, their sign-in link minted in place (task
// 64653ac7), or an invite mailed to their saved sign-in email, which sends
// them to the office address to sign in with that email and a code (task
// c87cb819). Hidden while an unused owner's link for them is out, since a new
// one would replace the link the owner already sent (a link of another kind
// is not replaced). Once minted or mailed, the URL or the sent line stays
// until the page closes, though the invites_list broadcast now lists a
// minted link.
type MailState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; to: string }
  | { kind: "failed"; reason: string };

// Whether an unused owner's link for the member is out.
export function useOwnerLinkOut(username: string): boolean {
  const { invitesList } = useAppState();
  // The time the page opened: a link that expires while it stays open
  // shows the button on the next visit.
  const [now] = useState(() => Date.now());
  return invitesList.some(
    (i) => i.kind === "owner" && i.username === username && i.expiresAt > now,
  );
}

export function PendingMemberSignInLink({
  user,
  mailTo,
}: {
  user: UserRecord;
  // The member's saved sign-in email; null while there is nothing to mail
  // (it loads, none, or the field holds an unsaved edit). The button always
  // shows beside the mint button, so nothing moves; it is enabled only with
  // an address.
  mailTo: string | null;
}) {
  const { invitesLoaded, isMobile } = useAppState();
  const { t, rich } = useI18n();
  const { mint, mintedUrl, error, setError, pending } = useMintSignInLink();
  const [mail, setMail] = useState<MailState>({ kind: "idle" });
  const linkOut = useOwnerLinkOut(user.name);
  if (mail.kind === "sent")
    return (
      <p
        data-member-sign-in-link-sent=""
        style={{ ...hint, marginTop: 14 }}
        role="status"
      >
        {rich("settings.members.signInLink.emailed", {
          email: <Data>{mail.to}</Data>,
        })}
      </p>
    );
  if (!mintedUrl && (!user.pendingSignIn || linkOut)) return null;
  // One action at a time: a mint and a mail never both start here. Until the
  // invites list loads, the buttons hold their place, disabled.
  const busy = pending || mail.kind === "sending";
  const disabled = busy || !invitesLoaded;

  function send() {
    if (busy || !mailTo) return;
    setError(null);
    setMail({ kind: "sending" });
    apiFetch<MemberSignInLinkRes>(
      "POST",
      `/api/users/${encodeURIComponent(user.name)}/email/sign-in-link`,
    )
      .then((r) => setMail({ kind: "sent", to: r.sentTo }))
      .catch((err) =>
        setMail({
          kind: "failed",
          reason:
            err instanceof ApiError
              ? err.message
              : t("settings.invites.createLinkFailed"),
        }),
      );
  }
  const reason = mail.kind === "failed" ? mail.reason : error;

  return (
    <div data-member-sign-in-link="" style={{ marginTop: 14 }}>
      {mintedUrl ? (
        <MintedUrlBox url={mintedUrl} sendTo={user.name} />
      ) : (
        // A phone stacks the buttons from the start, so the email button's
        // address, which arrives later, never wraps it to a new line.
        <div
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            ...(isMobile && {
              flexDirection: "column",
              alignItems: "flex-start",
            }),
          }}
        >
          <button
            data-member-sign-in-link-create=""
            onClick={() => {
              if (busy) return;
              setMail({ kind: "idle" });
              mint(user.id);
            }}
            disabled={disabled}
            style={dialogSaveBtn}
          >
            {pending
              ? t("settings.invites.creatingLink")
              : t("settings.members.signInLink.create", { name: user.name })}
          </button>
          <button
            data-member-sign-in-link-email=""
            onClick={send}
            disabled={disabled || !mailTo}
            style={dialogSaveBtn}
          >
            {mail.kind === "sending"
              ? t("settings.members.signInLink.emailing")
              : mailTo
                ? rich("settings.members.signInLink.email", {
                    email: <Data onAccent>{mailTo}</Data>,
                  })
                : t("settings.members.signInLink.emailNoAddress")}
          </button>
        </div>
      )}
      {reason && (
        <p
          style={{ fontSize: 11, color: "var(--red-text)", margin: "6px 0 0" }}
        >
          {reason}
        </p>
      )}
    </div>
  );
}
