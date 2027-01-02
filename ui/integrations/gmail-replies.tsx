// The choice that an agent may answer a mailbox's email (task 1afcdfba, part
// 4): the select of step 3 and the route form, what it needs of Google, and
// the sign-in on the row of a route that lost the permission.

import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import {
  GMAIL_REPLY_MODES,
  type GmailReplyMode,
  type GmailStatus,
} from "../../shared/gmail.ts";
import {
  GmailPasteAddress,
  GmailSignInFailure,
  useGmailSignIn,
} from "./gmail-sign-in.tsx";
import { Btn, Field, hintText, input } from "./kit.tsx";

const REPLIES_LABEL = {
  read: "integrations.messages.right.read",
  ask: "integrations.gmail.replies.ask",
} as const satisfies Record<GmailReplyMode, string>;

const line = { ...hintText, margin: "10px 0 0" } as const;
const warning = { ...line, color: "var(--orange-text)" } as const;

// `stored`: what the route that the form edits has now.
export function RepliesField({
  value,
  stored = "read",
  onChange,
}: {
  value: GmailReplyMode;
  stored?: GmailReplyMode;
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
      {value === "ask" && (
        <p data-gmail-send-note="" style={line}>
          {t("integrations.gmail.replies.note")}
        </p>
      )}
      {value === "read" && stored === "ask" && gmailStatus?.canSend && (
        <p data-gmail-permission-stays="" style={line}>
          {t("integrations.gmail.replies.stays")}
        </p>
      )}
    </>
  );
}

// Beside each sign-in: what Google's page will ask for.
export function GoogleAsks({ replies }: { replies: GmailReplyMode }) {
  const { t } = useI18n();
  return (
    <span data-gmail-asks-google={replies}>
      {t(
        replies === "ask"
          ? "integrations.gmail.readAndSend"
          : "integrations.gmail.readOnly",
      )}
    </span>
  );
}

// The sign-in to send ended well, and Google kept the permission back.
export function NoPermission() {
  const { t } = useI18n();
  return (
    <p role="status" data-gmail-no-permission="" style={warning}>
      {t("integrations.gmail.replies.notGiven")}
    </p>
  );
}

// On the row of a route on "ask" while Google does not let Isomux send.
export function CannotSend({
  routeId,
  write,
  onSignIn,
  onSignedIn,
}: {
  routeId: string;
  write: boolean;
  onSignIn: () => void;
  onSignedIn: (gmail: GmailStatus) => Promise<void>;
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
              })
            }
            data-gmail-sign-in-to-send=""
          >
            {t("integrations.gmail.signIn")}
          </Btn>
        )}
      </div>
      {signIn.error && <GmailSignInFailure error={signIn.error} />}
      <GmailPasteAddress signIn={signIn} connected={onSignedIn} />
    </div>
  );
}
