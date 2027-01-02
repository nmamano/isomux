// The choice that an agent may answer a mailbox's email, as a draft in Gmail or
// by a Send (task 1afcdfba, part 4): the select of step 3 and the route form,
// what it needs of Google, and the sign-in on the row of a route that lost the
// permission.

import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import {
  GMAIL_REPLY_MODES,
  gmailAllows,
  type GmailReplyMode,
  type GmailStatus,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import {
  GmailPasteAddress,
  GmailSignInFailure,
  useGmailSignIn,
} from "./gmail-sign-in.tsx";
import { Btn, Field, hintText, input } from "./kit.tsx";

export const REPLIES_LABEL = {
  read: "integrations.messages.right.read",
  draft: "integrations.gmail.replies.draft",
  ask: "integrations.gmail.replies.ask",
} as const satisfies Record<GmailReplyMode, string>;

const line = { ...hintText, margin: "10px 0 0" } as const;
const warning = { ...line, color: "var(--orange-text)" } as const;

const NOTE = {
  draft: {
    text: "integrations.gmail.replies.draftNote",
    stays: "integrations.gmail.replies.staysDraft",
    hook: { "data-gmail-draft-note": "" },
  },
  ask: {
    text: "integrations.gmail.replies.note",
    stays: "integrations.gmail.replies.staysSend",
    hook: { "data-gmail-send-note": "" },
  },
} as const satisfies Record<GmailWriteMode, unknown>;

// What a sign-in asks Google for, beside nothing: by its modes, in the order of
// GMAIL_REPLY_MODES.
const ASKS = {
  read: "integrations.gmail.readOnly",
  draft: "integrations.gmail.readAndDraft",
  ask: "integrations.gmail.readAndSend",
  "draft ask": "integrations.gmail.readDraftAndSend",
} as const;

// `stored`: what the route that the form edits has now. `signsIn`: the form
// ends in a sign-in, which asks only for what is in use then.
export function RepliesField({
  value,
  stored = "read",
  signsIn = false,
  onChange,
}: {
  value: GmailReplyMode;
  stored?: GmailReplyMode;
  signsIn?: boolean;
  onChange: (value: GmailReplyMode) => void;
}) {
  const { t } = useI18n();
  const { gmailStatus } = useAppState();
  return (
    <>
      <Field label={t("integrations.gmail.replies")}>
        <select
          name="gmailReplies"
          value={value}
          onChange={(e) => onChange(e.target.value as GmailReplyMode)}
          style={input}
        >
          {GMAIL_REPLY_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {t(REPLIES_LABEL[mode])}
            </option>
          ))}
        </select>
      </Field>
      {value !== "read" && (
        <>
          <p {...NOTE[value].hook} style={line}>
            {t(NOTE[value].text)}
          </p>
          <p data-gmail-reply-limits="" style={line}>
            {t("integrations.gmail.replies.limits")}
          </p>
        </>
      )}
      {stored !== "read" &&
        stored !== value &&
        !signsIn &&
        gmailStatus &&
        gmailAllows(gmailStatus, stored) && (
          <p data-gmail-permission-stays={stored} style={line}>
            {t(NOTE[stored].stays)}
          </p>
        )}
    </>
  );
}

// Beside each sign-in: what Google's page will ask for.
export function GoogleAsks({ modes }: { modes: ReadonlySet<GmailWriteMode> }) {
  const { t } = useI18n();
  const asks =
    modes.has("draft") && modes.has("ask")
      ? "draft ask"
      : modes.has("draft")
        ? "draft"
        : modes.has("ask")
          ? "ask"
          : "read";
  return <span data-gmail-asks-google={asks}>{t(ASKS[asks])}</span>;
}

// A sign-in for a mode ended well, and Google kept its permission back.
export function NoPermission() {
  const { t } = useI18n();
  return (
    <p role="status" data-gmail-no-permission="" style={warning}>
      {t("integrations.gmail.replies.notGiven")}
    </p>
  );
}

// On the row of a route in this mode while Google does not allow it.
export function CannotSend({
  routeId,
  mode,
  write,
  onSignIn,
  onSignedIn,
}: {
  routeId: string;
  mode: GmailWriteMode;
  write: boolean;
  onSignIn: () => void;
  onSignedIn: (gmail: GmailStatus, mode: GmailWriteMode) => Promise<void>;
}) {
  const { t } = useI18n();
  const { gmailStatus } = useAppState();
  const signIn = useGmailSignIn(onSignIn);
  if (!gmailStatus) return null;
  return (
    <div data-gmail-cannot-send={routeId}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "6px 10px",
          marginTop: 6,
        }}
      >
        <span style={{ ...warning, margin: 0 }}>
          {t("integrations.gmail.replies.cannotSend")}
        </span>
        {write && (
          <Btn
            small
            disabled={signIn.busy}
            onClick={() =>
              void signIn.start(gmailStatus.keyType, null, {
                route: async () => routeId,
                mode,
              })
            }
            data-gmail-sign-in-to-send=""
          >
            {t("integrations.gmail.signIn")}
          </Btn>
        )}
      </div>
      {signIn.error && <GmailSignInFailure error={signIn.error} />}
      <GmailPasteAddress
        signIn={signIn}
        connected={(gmail) => onSignedIn(gmail, mode)}
      />
    </div>
  );
}
