// The steps that connect a member's Gmail (task 1afcdfba): 1, a key at Google;
// 2, the key for Isomux; 3, who reads the email. "New key" has the first two.
//
// The key is only in the form's own state, and stays until the sign-in ended
// well: Google shows the secret once.

import { useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useClipboardCopy } from "../components/CopyButton.tsx";
import { noTranslate } from "../no-translate.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  gmailAllows,
  gmailSignInModes,
  type GmailKeyType,
  type GmailStatus,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import {
  EMAIL_PICKS,
  KEY_FILE_MAX_BYTES,
  googleKeyUrl,
  keyTypeFor,
  readKeyFile,
  type EmailPick,
  type GmailChoice,
  type GmailKey,
  type KeyFileError,
  type SaveFailure,
} from "./gmail-setup.ts";
import {
  AgentField,
  AgentNotes,
  SaveFailureLine,
  useAgentChoice,
  useGmailSetup,
  type MadeAgent,
  type SetupAnswer,
} from "./gmail-agent.tsx";
import {
  GmailPasteAddress,
  GmailSignInFailure,
  useGmailSignIn,
  type GmailSignIn,
} from "./gmail-sign-in.tsx";
import { GoogleAsks, RepliesField } from "./gmail-replies.tsx";
import {
  Btn,
  Field,
  Placeholder,
  errorText,
  hintText,
  input,
  mono,
} from "./kit.tsx";

// `alone`: the step stands by itself, with no number.
function Step({
  n,
  alone,
  title,
  children,
}: {
  n: 1 | 2 | 3;
  alone?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      data-gmail-step={String(n)}
      style={{
        display: "flex",
        gap: 12,
        borderTop: "1px solid var(--border-subtle)",
        padding: "14px 2px",
      }}
    >
      {!alone && (
        <span
          aria-hidden
          style={{
            width: 22,
            height: 22,
            borderRadius: 999,
            flexShrink: 0,
            fontSize: 12,
            fontWeight: 700,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--accent-bg)",
            color: "var(--text-primary)",
          }}
        >
          {n}
        </span>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
          {title}
        </div>
        {children}
      </div>
    </div>
  );
}

const stepText = { ...hintText, margin: "0 0 8px" } as const;

// ------------------------------------------------------------- steps 1 and 2

// What steps 1 and 2 hold. Before the setup answers, the kind of key is the
// likely one, so that the steps do not change under the member.
function useKeySteps({ setup, failed }: SetupAnswer, likely?: GmailKeyType) {
  const keyType = setup
    ? keyTypeFor(setup.redirectUri, window.location.origin)
    : (likely ??
      (window.location.protocol === "https:" ||
      window.location.hostname === "localhost"
        ? "web"
        : "desktop"));
  const redirectUri = keyType === "web" ? (setup?.redirectUri ?? null) : null;
  const [file, setFile] = useState<{
    name: string;
    read: ReturnType<typeof readKeyFile>;
  } | null>(null);
  const [pasting, setPasting] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const pasted: GmailKey | null =
    clientId.trim() && clientSecret.trim()
      ? {
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim(),
          keyType,
        }
      : null;
  return {
    keyType,
    redirectUri,
    setup,
    failed,
    file,
    pasting,
    clientId,
    setClientId,
    clientSecret,
    setClientSecret,
    key: !setup
      ? null
      : pasting
        ? pasted
        : file?.read.ok
          ? file.read.key
          : null,
    async pick(chosen: File) {
      const read =
        chosen.size > KEY_FILE_MAX_BYTES
          ? ({ ok: false, error: "too_large" } as const)
          : readKeyFile(await chosen.text(), { keyType, redirectUri });
      setFile({ name: chosen.name, read });
    },
    paste(on: boolean) {
      setPasting(on);
      // A file that is no key has had its say.
      setFile((now) => (now?.read.ok ? now : null));
    },
  };
}
type KeySteps = ReturnType<typeof useKeySteps>;

const fileErrorKey = (
  error: KeyFileError,
  wanted: KeySteps["keyType"],
): PlainMessageKey =>
  error === "wrong_type"
    ? wanted === "web"
      ? "integrations.gmail.file.wantsWeb"
      : "integrations.gmail.file.wantsDesktop"
    : error === "return_address"
      ? "integrations.gmail.file.returnAddress"
      : "integrations.gmail.file.notAKey";

function KeyStepsFields({ steps }: { steps: KeySteps }) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  const { copied, failed: copyFailed, copy } = useClipboardCopy();
  const picker = useRef<HTMLInputElement>(null);
  const { keyType, redirectUri, setup, file, pasting } = steps;
  const openGoogle = (
    <Btn kind="primary" href={googleKeyUrl(keyType)} data-gmail-google="">
      {t("integrations.gmail.openGoogle")}
    </Btn>
  );
  return (
    <>
      <Step n={1} title={t("integrations.gmail.step1")}>
        <p style={stepText}>
          {t(
            keyType === "web"
              ? "integrations.gmail.step1.web"
              : "integrations.gmail.step1.desktop",
          )}
        </p>
        {keyType === "web" ? (
          <div
            style={{
              display: "flex",
              gap: 8,
              alignItems: "center",
              flexWrap: isMobile ? "wrap" : undefined,
            }}
          >
            <span
              data-gmail-redirect=""
              {...noTranslate()}
              style={{
                ...input,
                ...mono,
                flex: isMobile ? "1 1 100%" : 1,
                minWidth: 0,
                fontSize: 11.5,
                overflowWrap: "anywhere",
                userSelect: "all",
              }}
            >
              {redirectUri ?? <Placeholder width="16em" />}
            </span>
            <Btn
              disabled={redirectUri === null}
              onClick={() => redirectUri !== null && void copy(redirectUri)}
              data-gmail-redirect-copy=""
            >
              {t(
                copied
                  ? "common.copied"
                  : copyFailed
                    ? "common.copyFailed"
                    : "common.copy",
              )}
            </Btn>
            {openGoogle}
          </div>
        ) : (
          openGoogle
        )}
      </Step>
      <Step n={2} title={t("integrations.gmail.step2")}>
        <p style={stepText}>{t("integrations.gmail.step2.hint")}</p>
        {pasting ? (
          <>
            <Field label={t("integrations.gmail.clientId")}>
              <input
                name="gmailClientId"
                autoComplete="off"
                spellCheck={false}
                value={steps.clientId}
                onChange={(e) => steps.setClientId(e.target.value)}
                style={input}
              />
            </Field>
            <Field label={t("integrations.gmail.clientSecret")}>
              <input
                type="password"
                name="gmailClientSecret"
                autoComplete="off"
                value={steps.clientSecret}
                onChange={(e) => steps.setClientSecret(e.target.value)}
                style={input}
              />
            </Field>
            <div style={{ marginTop: 10 }}>
              <Btn small onClick={() => steps.paste(false)}>
                {t("integrations.gmail.useFile")}
              </Btn>
            </div>
          </>
        ) : (
          <div
            style={{
              display: "flex",
              gap: 8,
              alignItems: "center",
              flexWrap: "wrap",
            }}
          >
            <input
              ref={picker}
              type="file"
              name="gmailKeyFile"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const [chosen] = e.target.files ?? [];
                if (chosen) void steps.pick(chosen);
                // The same file again, after a change, is a new pick.
                e.target.value = "";
              }}
            />
            <Btn disabled={!setup} onClick={() => picker.current?.click()}>
              {t("integrations.gmail.chooseFile")}
            </Btn>
            {file && (
              <span
                {...noTranslate()}
                style={{ ...hintText, minWidth: 0, overflowWrap: "anywhere" }}
              >
                {file.name}
              </span>
            )}
            <span style={{ marginLeft: "auto" }}>
              <Btn small onClick={() => steps.paste(true)} data-gmail-paste="">
                {t("integrations.gmail.pasteInstead")}
              </Btn>
            </span>
          </div>
        )}
        {file && !file.read.ok && (
          <p
            role="alert"
            data-gmail-key-error={file.read.error}
            style={errorText}
          >
            {t(fileErrorKey(file.read.error, keyType))}
          </p>
        )}
      </Step>
      {steps.failed && (
        <p role="alert" style={{ ...errorText, margin: "0 2px 10px" }}>
          {t("integrations.whatsapp.error.failed")}
        </p>
      )}
    </>
  );
}

// The foot of both forms: what Google allows, Cancel and the sign-in.
function SignInFoot({
  ready,
  modes,
  signIn,
  onCancel,
  onSignIn,
  connected,
}: {
  ready: boolean;
  // What the sign-in asks Google for, beside reading.
  modes: ReadonlySet<GmailWriteMode>;
  signIn: GmailSignIn;
  onCancel: () => void;
  onSignIn: () => void;
  connected: (gmail: GmailStatus) => Promise<void>;
}) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  const { busy } = signIn;
  return (
    <div
      style={{
        borderTop: "1px solid var(--border-subtle)",
        padding: "14px 2px 10px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span
          style={{ ...hintText, flex: isMobile ? "1 1 100%" : 1, minWidth: 0 }}
        >
          <GoogleAsks modes={modes} />
        </span>
        <Btn disabled={busy} onClick={onCancel} data-gmail-connect-cancel="">
          {t("common.cancel")}
        </Btn>
        <Btn
          kind="primary"
          disabled={!ready || busy}
          onClick={onSignIn}
          data-gmail-connect=""
        >
          {t("integrations.gmail.signIn")}
        </Btn>
      </div>
      <GmailPasteAddress signIn={signIn} connected={connected} />
    </div>
  );
}

// --------------------------------------------------------------- step 3

const EMAILS_LABEL: Record<EmailPick, PlainMessageKey> = {
  primary: "integrations.gmail.emails.primary",
  primary_updates: "integrations.gmail.emails.primaryUpdates",
  chosen: "integrations.gmail.emails.chosen",
};

function useReaders(
  answer: SetupAnswer,
  start: GmailChoice | null,
  made: MadeAgent | null,
) {
  const [emails, setEmails] = useState<EmailPick>(start?.emails ?? "primary");
  const [replies, setReplies] = useState(start?.replies ?? "read");
  const agent = useAgentChoice(answer, start?.agent ?? null, made);
  return {
    answer,
    emails,
    setEmails,
    replies,
    setReplies,
    agent,
    choice:
      agent.pick && !agent.waiting
        ? ({ emails, agent: agent.pick, replies } satisfies GmailChoice)
        : null,
  };
}

function ReadersStep({
  readers: { answer, emails, setEmails, replies, setReplies, agent },
  alone,
  children,
}: {
  alone?: boolean;
  readers: ReturnType<typeof useReaders>;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  return (
    <Step n={3} alone={alone} title={t("integrations.gmail.step3")}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile
            ? "minmax(0, 1fr)"
            : "minmax(0, 1fr) minmax(0, 1fr)",
          columnGap: 12,
          marginTop: -8,
        }}
      >
        <Field label={t("integrations.gmail.emails")}>
          <select
            name="gmailEmails"
            value={emails}
            onChange={(e) => setEmails(e.target.value as EmailPick)}
            style={input}
          >
            {EMAIL_PICKS.map((pick) => (
              <option key={pick} value={pick}>
                {t(EMAILS_LABEL[pick])}
              </option>
            ))}
          </select>
        </Field>
        <AgentField choice={agent} answer={answer} />
      </div>
      <AgentNotes choice={agent} answer={answer} />
      <RepliesField value={replies} onChange={setReplies} />
      {children}
    </Step>
  );
}

// Step 3 by itself: a mailbox that no agent reads yet.
export function GmailReadersForm({
  start,
  made,
  failure,
  onSave,
  onSignIn,
  onSignedIn,
}: {
  start: GmailChoice | null;
  made: MadeAgent | null;
  // Why the last save did not work.
  failure: SaveFailure | null;
  onSave: (choice: GmailChoice) => void;
  // A sign-in for the permission of a mode begins, and ended well.
  onSignIn: () => void;
  onSignedIn: (choice: GmailChoice) => Promise<void>;
}) {
  const { t } = useI18n();
  const { gmailStatus } = useAppState();
  const readers = useReaders(useGmailSetup(), start, made);
  const signIn = useGmailSignIn(onSignIn);
  const { choice } = readers;
  // The sign-in comes first: it can switch one route, and these can be two.
  // The route form has its own.
  const toSend =
    readers.replies !== "read" &&
    readers.emails !== "chosen" &&
    (!gmailStatus ||
      !gmailAllows(gmailStatus, readers.replies) ||
      failure === "no_permission");
  return (
    <ReadersStep readers={readers} alone>
      <div
        style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}
      >
        <Btn
          kind="primary"
          disabled={!choice || signIn.busy}
          onClick={() => {
            if (!choice) return;
            if (toSend && gmailStatus)
              void signIn.start(gmailStatus.keyType, null, { choice });
            else onSave(choice);
          }}
          {...(toSend
            ? { "data-gmail-sign-in-to-send": "" }
            : { "data-gmail-save": "" })}
        >
          {t(
            toSend
              ? "integrations.gmail.signIn"
              : readers.emails === "chosen"
                ? "integrations.gmail.next"
                : "common.save",
          )}
        </Btn>
      </div>
      {failure && <SaveFailureLine failure={failure} />}
      {signIn.error && <GmailSignInFailure error={signIn.error} />}
      <GmailPasteAddress
        signIn={signIn}
        connected={async () => {
          if (choice) await onSignedIn(choice);
        }}
      />
    </ReadersStep>
  );
}

// -------------------------------------------------------------- the two forms

// The three steps, for a member with no mailbox. The sign-in is the section's:
// it outlives the form, which goes when the mailbox is there.
export function GmailConnectForm({
  signIn,
  start,
  onCancel,
  onConnected,
}: {
  signIn: GmailSignIn;
  start: GmailChoice | null;
  onCancel: () => void;
  onConnected: (choice: GmailChoice) => Promise<void>;
}) {
  const answer = useGmailSetup();
  const steps = useKeySteps(answer);
  const readers = useReaders(answer, start, null);
  const { key, keyType } = steps;
  const { choice } = readers;
  return (
    <div>
      {signIn.error && (
        <div style={{ paddingBottom: 12 }}>
          <GmailSignInFailure error={signIn.error} />
        </div>
      )}
      <KeyStepsFields steps={steps} />
      <ReadersStep readers={readers} />
      <SignInFoot
        ready={key !== null && choice !== null}
        modes={gmailSignInModes(
          [],
          readers.replies === "read" ? undefined : { mode: readers.replies },
        )}
        signIn={signIn}
        onCancel={onCancel}
        onSignIn={() => {
          if (key && choice) void signIn.start(keyType, key, { choice });
        }}
        connected={async () => {
          if (choice) await onConnected(choice);
        }}
      />
    </div>
  );
}

// Steps 1 and 2, for a mailbox that is there: its routes stay.
export function GmailNewKeyForm({
  modes,
  signIn,
  onCancel,
  onConnected,
}: {
  // What the stored routes need.
  modes: ReadonlySet<GmailWriteMode>;
  signIn: GmailSignIn;
  onCancel: () => void;
  onConnected: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { gmailStatus } = useAppState();
  const steps = useKeySteps(useGmailSetup(), gmailStatus?.keyType);
  const { key, keyType } = steps;
  return (
    <div style={{ textAlign: "left" }}>
      <p data-gmail-new-key-note="" style={{ ...hintText, margin: "0 0 12px" }}>
        {t("integrations.gmail.newKeyNote")}
      </p>
      {signIn.error && (
        <div style={{ paddingBottom: 12 }}>
          <GmailSignInFailure error={signIn.error} />
        </div>
      )}
      <KeyStepsFields steps={steps} />
      <SignInFoot
        ready={key !== null}
        modes={modes}
        signIn={signIn}
        onCancel={onCancel}
        onSignIn={() => {
          if (key) void signIn.start(keyType, key);
        }}
        connected={onConnected}
      />
    </div>
  );
}
