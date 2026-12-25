// The lines of the mic on Google or OpenAI, above the composer (tasks
// 4481e64b, 29f0c0b1). The status line
// shows while it records or transcribes: this path writes no words until the
// end, so the button alone was the only sign (task 69a9b325). The error line
// says what went wrong, links to Variables when the key is the problem, and
// offers Retry and Discard while a clip is kept.

import { useI18n } from "../i18n.tsx";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { VOICE_KEY_NAMES, VOICE_MAX_RECORDING_MS } from "../../shared/voice.ts";
import { VOICE_ENGINE_LABEL } from "../voice-engines.ts";
import type { RecordedDictation } from "../hooks/useRecordedDictation.ts";
import { micProblemMessage } from "../mic-permission.ts";
import { VoiceVariablesLink } from "../components/VoiceVariablesLink.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import {
  armedConfirmLook,
  secondaryBorder,
  secondaryFill,
} from "../components/dialog-styles.ts";
import { Data } from "../components/Data.tsx";

const MESSAGE: Record<
  Exclude<
    NonNullable<RecordedDictation["error"]>["kind"],
    | "limitReached"
    | "keySecret"
    | "keyMissing"
    | "keyRejected"
    | "quotaReached"
    | "rejected"
    | "mic"
  >,
  PlainMessageKey
> = {
  tooLarge: "voice.mic.tooLarge",
  failed: "voice.mic.failed",
};

// Retry and Discard look like the outbox's Resend and Discard.
const actionStyle = {
  padding: "0 8px",
  borderRadius: 4,
  font: "inherit",
  fontWeight: 600,
  whiteSpace: "nowrap",
  cursor: "pointer",
} as const;

const retryStyle = {
  ...actionStyle,
  border: "1px solid var(--accent)",
  background: "var(--accent-bg)",
  color: "var(--accent-text)",
} as const;

const discardStyle = {
  ...actionStyle,
  border: secondaryBorder,
  background: secondaryFill,
  color: "var(--text-muted)",
} as const;

export function VoiceInputAlert({
  dictation,
  isMobile,
}: {
  dictation: RecordedDictation;
  isMobile: boolean;
}) {
  const i18n = useI18n();
  const { state } = dictation;
  const busy = state === "recording" || state === "transcribing";
  return (
    <>
      {busy && (
        <div
          role="status"
          style={{
            marginBottom: 8,
            color: "var(--text-muted)",
            fontSize: isMobile ? 12 : 11,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          {state === "recording" && (
            // A CSS circle: iOS Safari draws a dot glyph in the emoji font and
            // ignores its color.
            <span
              aria-hidden
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: "var(--red)",
                flexShrink: 0,
              }}
            />
          )}
          <span>
            {i18n.t(
              state === "recording"
                ? "voice.mic.recording"
                : "voice.mic.transcribing",
            )}
          </span>
        </div>
      )}
      <ErrorLine dictation={dictation} isMobile={isMobile} />
    </>
  );
}

function ErrorLine({
  dictation,
  isMobile,
}: {
  dictation: RecordedDictation;
  isMobile: boolean;
}) {
  const i18n = useI18n();
  const { error, hasClip } = dictation;
  // A member whose permission pack cannot add variables asks an owner.
  const canAddKey = useCan("environment", "write");
  if (!error) return null;
  const kind = error.kind;
  const engine =
    "provider" in error ? i18n.t(VOICE_ENGINE_LABEL[error.provider]) : "";
  const keyProblem =
    kind === "keyMissing" || kind === "keySecret" || kind === "keyRejected";
  const failedUpload = dictation.state === "failed";
  // Retry cannot fix a clip over the limit, nor one the provider refused. After
  // a refusal, the member can pick another provider and send it there.
  const refused = kind === "rejected" && dictation.provider === error.provider;
  const canRetry = failedUpload && hasClip && !refused && kind !== "tooLarge";
  return (
    <div
      role="alert"
      style={{
        marginBottom: 8,
        color: "var(--red-text)",
        fontSize: isMobile ? 12 : 11,
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
      }}
    >
      <span>
        {kind === "limitReached"
          ? i18n.t("voice.mic.limitReached", {
              minutes: VOICE_MAX_RECORDING_MS / 60_000,
            })
          : kind === "keySecret"
            ? i18n.rich("integrations.voice.key.secret", {
                name: <Data>{error.name}</Data>,
                engine,
              })
            : kind === "keyMissing"
              ? i18n.rich(
                  canAddKey
                    ? "voice.mic.keyMissing"
                    : "voice.keyMissing.askOwner",
                  {
                    name: <Data>{VOICE_KEY_NAMES[error.provider][0]}</Data>,
                    engine,
                  },
                )
              : kind === "keyRejected"
                ? i18n.t("voice.keyRejected", { engine })
                : kind === "quotaReached"
                  ? i18n.t("voice.quotaReached", { engine })
                  : kind === "rejected"
                    ? i18n.t("voice.mic.rejected", { engine })
                    : kind === "mic"
                      ? i18n.t(micProblemMessage(error.problem))
                      : i18n.t(MESSAGE[kind])}
        {failedUpload && hasClip ? ` ${i18n.t("voice.mic.kept")}` : ""}
      </span>
      {keyProblem && <VoiceVariablesLink />}
      {canRetry && (
        <button
          type="button"
          data-voice-action="retry"
          onClick={() => dictation.retry()}
          style={retryStyle}
        >
          {i18n.t("voice.retry")}
        </button>
      )}
      {failedUpload && hasClip && <DiscardButton dictation={dictation} />}
    </div>
  );
}

// Discard has no Undo, so it asks first. It mounts only while the clip is
// kept, so the armed state ends with the button.
function DiscardButton({ dictation }: { dictation: RecordedDictation }) {
  const i18n = useI18n();
  const step = useConfirmStep();
  const armed = step.armed === "discard";
  return (
    <button
      type="button"
      data-voice-action="discard"
      {...step.bind("discard")}
      onClick={() => step.confirm("discard", () => dictation.discard())}
      style={{
        ...discardStyle,
        ...(armed ? armedConfirmLook : null),
      }}
    >
      {i18n.t(armed ? "common.confirmQuestion" : "common.discard")}
    </button>
  );
}
