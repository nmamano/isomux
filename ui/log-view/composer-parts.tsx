// The parts of the chat's composer around its textarea.
import { useState } from "react";
import { MicIcon } from "../components/MicIcon.tsx";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import type { useComposerVoice } from "../hooks/useComposerVoice.ts";
import { reasonText } from "../error-text.ts";
import { useI18n } from "../i18n.tsx";
import { sendFailureNode } from "../send-failure-node.tsx";
import type { DraftAttachment } from "./draft-attachments.ts";
import { VoiceInputAlert } from "./VoiceInputAlert.tsx";

export function SessionSwapIndicator({ swapping }: { swapping: boolean }) {
  const i18n = useI18n();
  if (!swapping) return null;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        marginBottom: 8,
        color: "var(--text-muted)",
        fontSize: 12,
        animation: "fadeIn 0.2s ease-out",
      }}
    >
      <span style={{ display: "inline-flex", gap: 3 }}>
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0s",
          }}
        />
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0.2s",
          }}
        />
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0.4s",
          }}
        />
      </span>
      <span>{i18n.t("logView.restartingSession")}</span>
    </div>
  );
}

// Why an edit, a message or a dictation did not go through.
export function ComposerNotices({
  editError,
  showSendError,
  saveError,
  voice,
  isMobile,
}: {
  editError: string | null;
  showSendError: boolean;
  saveError: boolean;
  voice: ReturnType<typeof useComposerVoice>;
  isMobile: boolean;
}) {
  const i18n = useI18n();
  const { path, recorded } = voice;
  return (
    <>
      {editError !== null && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginBottom: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--red-bg, rgba(192,57,43,0.12))",
            border: "1px solid var(--red, #c0392b)",
            color: "var(--red-text)",
            fontSize: isMobile ? 12 : 11,
            fontWeight: 600,
          }}
        >
          <span>⚠</span>
          <span>
            {i18n.rich("logView.editFailedBanner", {
              error: sendFailureNode(editError),
            })}
          </span>
        </div>
      )}
      {showSendError && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginBottom: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--red-bg, rgba(192,57,43,0.12))",
            border: "1px solid var(--red, #c0392b)",
            color: "var(--red-text)",
            fontSize: isMobile ? 12 : 11,
            fontWeight: 600,
          }}
        >
          <span>⚠</span>
          <span>{i18n.t("logView.sendFailedBanner")}</span>
        </div>
      )}
      {saveError && (
        <div
          role="alert"
          data-outbox-save-failed
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginBottom: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--red-bg, rgba(192,57,43,0.12))",
            border: "1px solid var(--red, #c0392b)",
            color: "var(--red-text)",
            fontSize: isMobile ? 12 : 11,
            fontWeight: 600,
          }}
        >
          <span>⚠</span>
          <span>{i18n.t("logView.outbox.saveFailed")}</span>
        </div>
      )}
      {path === "recorded" && (
        <VoiceInputAlert dictation={recorded} isMobile={isMobile} />
      )}
      {path === "browser" && voice.error && (
        <div
          role="alert"
          style={{
            marginBottom: 8,
            color: "var(--red-text)",
            fontSize: isMobile ? 12 : 11,
          }}
        >
          {voice.error}
        </div>
      )}
    </>
  );
}

// The files that wait in the draft.
export function StagedAttachments({
  attachments,
  onRemove,
  isMobile,
}: {
  attachments: DraftAttachment[];
  onRemove: (id: string) => void;
  isMobile: boolean;
}) {
  const i18n = useI18n();
  if (attachments.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        marginBottom: 8,
      }}
    >
      {attachments.map((att) => (
        <div
          key={att.id}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 8px",
            borderRadius: 6,
            background: att.error ? "var(--red-bg)" : "var(--bg-hover)",
            border: `1px solid ${att.error ? "var(--red)" : "var(--border)"}`,
            fontSize: isMobile ? 13 : 11,
            fontFamily: "var(--font-ui)",
            color: att.error ? "var(--red-text)" : "var(--text-secondary)",
            maxWidth: "100%",
          }}
        >
          {att.mediaType.startsWith("image/")
            ? "🖼️"
            : att.mediaType === "application/pdf"
              ? "📄"
              : "📎"}
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: 150,
            }}
          >
            {att.originalName}
          </span>
          {att.uploading && (
            <span style={{ color: "var(--text-ghost)" }}>
              {i18n.t("logView.attachUploading")}
            </span>
          )}
          {att.error && (
            <span style={{ fontSize: isMobile ? 11 : 10 }}>
              {att.error.kind === "key"
                ? i18n.t(att.error.key)
                : att.error.kind === "status"
                  ? i18n.t("logView.uploadFailed", {
                      status: att.error.status,
                    })
                  : reasonText(i18n.t, att.error)}
            </span>
          )}
          <button
            onClick={() => onRemove(att.id)}
            style={{
              background: "none",
              border: "none",
              color: att.error ? "var(--red-text)" : "var(--text-ghost)",
              cursor: "pointer",
              padding: "0 2px",
              fontSize: 14,
              lineHeight: 1,
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

// The mic, the button that sets it up, or the hint that it needs HTTPS. Always
// mounted, so the hint keeps its state while none of them shows.
export function ComposerMic({
  voice,
}: {
  voice: ReturnType<typeof useComposerVoice>;
}) {
  const i18n = useI18n();
  const { recorded, listening, micShown, micNeedsHttps, setUp } = voice;
  const [showMicHint, setShowMicHint] = useState(false);
  return micShown || setUp ? (
    <button
      type="button"
      data-mic-setup={setUp ? "" : undefined}
      // Toggle: click to start dictation, click again to stop.
      onClick={setUp ?? voice.toggle}
      aria-busy={recorded.state === "transcribing" || undefined}
      style={{
        flexShrink: 0,
        // Pin to the row's bottom edge (viewport-stable) so the
        // button doesn't ride up as dictation fills the textarea.
        // marginTop -9 keeps the single-line position unchanged.
        alignSelf: "flex-end",
        width: 36,
        height: 36,
        marginTop: -9,
        touchAction: "none",
        borderRadius: 6,
        border: listening ? "1px solid var(--red)" : secondaryBorder,
        background: listening ? "rgba(255,50,50,0.15)" : secondaryFill,
        color: listening ? "var(--red-text)" : "var(--text-muted)",
        cursor: recorded.state === "transcribing" ? "progress" : "pointer",
        opacity: recorded.state === "transcribing" ? 0.6 : 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        transition: "all 0.15s",
        animation: listening ? "mic-pulse 1.5s ease-in-out infinite" : "none",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
      title={i18n.t(
        setUp
          ? "voice.mic.setUp"
          : recorded.state === "transcribing"
            ? "voice.mic.transcribing"
            : "logView.voice.talkHint",
      )}
      aria-label={setUp ? i18n.t("voice.mic.setUp") : undefined}
    >
      <MicIcon />
    </button>
  ) : micNeedsHttps ? (
    <div
      style={{
        position: "relative",
        flexShrink: 0,
        alignSelf: "flex-end",
      }}
    >
      <button
        onClick={() => setShowMicHint((v) => !v)}
        style={{
          width: 36,
          height: 36,
          marginTop: -9,
          borderRadius: 6,
          border: secondaryBorder,
          background: secondaryFill,
          color: "var(--text-muted)",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 0,
          opacity: 0.4,
        }}
        title={i18n.t("logView.voice.httpsTitle")}
      >
        <MicIcon />
      </button>
      {showMicHint && (
        <div
          style={{
            position: "absolute",
            bottom: "calc(100% + 8px)",
            right: 0,
            width: 320,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-medium)",
            borderRadius: 8,
            padding: "12px 14px",
            fontSize: 12,
            color: "var(--text-secondary)",
            boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
            zIndex: 20,
            animation: "fadeIn 0.1s ease-out",
          }}
        >
          <div
            style={{
              fontWeight: 600,
              marginBottom: 8,
              color: "var(--text-primary)",
            }}
          >
            {i18n.t("logView.voice.httpsTitle")}
          </div>
          <div style={{ marginBottom: 8, lineHeight: 1.5 }}>
            {i18n.rich("logView.voice.httpsStep1", {
              console: (chunk) => (
                <span style={{ color: "var(--text-primary)" }}>{chunk}</span>
              ),
            })}
          </div>
          <code
            style={{
              display: "block",
              background: "var(--bg-base)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              padding: "8px 10px",
              fontSize: 11,
              fontFamily: "'JetBrains Mono',monospace",
              color: "var(--text-secondary)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
              lineHeight: 1.6,
            }}
          >
            {`sudo tailscale set --operator=$USER\ntailscale serve --bg http://localhost:${window.location.port || "4000"}`}
          </code>
          <div
            style={{
              marginTop: 8,
              lineHeight: 1.5,
              color: "var(--text-muted)",
            }}
          >
            {/* The example URL is code and carries angle
              brackets, so it is passed in rather than written
              into the catalog (ruling 19). */}
            {i18n.rich("logView.voice.httpsStep2", {
              example: "https://my-mac-mini.<tailnet>.ts.net",
              url: (chunk) => (
                <code
                  style={{
                    background: "var(--bg-base)",
                    padding: "1px 5px",
                    borderRadius: 3,
                    fontFamily: "'JetBrains Mono',monospace",
                    fontSize: 11,
                  }}
                >
                  {chunk}
                </code>
              ),
            })}
          </div>
          <button
            onClick={() => setShowMicHint(false)}
            style={{
              position: "absolute",
              top: 8,
              right: 10,
              background: "none",
              border: "none",
              color: "var(--text-ghost)",
              cursor: "pointer",
              fontSize: 14,
              padding: 0,
            }}
          >
            &times;
          </button>
        </div>
      )}
    </div>
  ) : null;
}
