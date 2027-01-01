import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useShellTakes } from "../app-channel.ts";
import { pickVoice } from "../browser-voices.ts";
import { useSpeechLocale } from "../hooks/useSpeechLocale.ts";
import {
  isSupportedLanguage,
  languageLabelFor,
  type SupportedLanguageCode,
} from "../../shared/languages.ts";
import { useI18n } from "../i18n.tsx";
import { hasWords, spokenText, stripMarkdown } from "../spoken-text.ts";
import { useAppState } from "../store.tsx";
import { useAgentVoice, useVoiceChoice } from "../hooks/useVoiceChoice.ts";
import {
  useStreamedSpeech,
  type SpeechError,
} from "../hooks/useStreamedSpeech.ts";
import { apiFetch } from "../api.ts";
import {
  VOICE_KEY_NAMES,
  type VoiceName,
  type VoiceProvider,
} from "../../shared/voice.ts";
import type { PreferencesReq } from "../../shared/contract-shapes.ts";
import { VOICE_ENGINE_LABEL } from "../voice-engines.ts";
import { VoiceVariablesLink } from "./VoiceVariablesLink.tsx";
import { secondaryBorder, secondaryFill } from "./dialog-styles.ts";
import { useCan } from "../hooks/useCan.ts";
import { Data } from "./Data.tsx";
import type {
  PlainMessageKey,
  Translator,
} from "../../shared/i18n/translate.ts";

// The name of the language the voice would speak, in the reader's own
// language. An unsupported locale has no catalog entry, so it keeps the raw
// tag languageLabelFor already falls back to.
const LANGUAGE_NAME_KEYS: Record<SupportedLanguageCode, PlainMessageKey> = {
  en: "logView.voice.language.en",
  es: "logView.voice.language.es",
  ca: "logView.voice.language.ca",
  zh: "logView.voice.language.zh",
};

function spokenLanguageName(i18n: Translator, locale: string): string {
  const primary = locale.split("-")[0]?.toLowerCase() ?? "";
  const key = isSupportedLanguage(primary)
    ? LANGUAGE_NAME_KEYS[primary]
    : undefined;
  return key ? i18n.t(key) : languageLabelFor(locale);
}

const SPEAK_ICON = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polygon
      points="2,5.5 5,5.5 8,2.5 8,13.5 5,10.5 2,10.5"
      fill="currentColor"
      stroke="none"
    />
    <path d="M10.5 5.5a3.5 3.5 0 0 1 0 5" />
    <path d="M12.5 3.5a6.5 6.5 0 0 1 0 9" />
  </svg>
);

const STOP_ICON = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect
      x="3.5"
      y="3.5"
      width="9"
      height="9"
      rx="1.5"
      fill="currentColor"
      stroke="none"
    />
  </svg>
);

// The redactor never empties a text, so the markdown alone decides.
function useNothingToSpeak(getText: () => string): boolean {
  return useMemo(() => !hasWords(stripMarkdown(getText())), [getText]);
}

// getVoices() is populated ASYNCHRONOUSLY on Chrome: the first call after page
// load usually returns []. Subscribing to voiceschanged is what lets the button
// know, before it is clicked, whether a voice for the user's language exists.
function useVoices(): SpeechSynthesisVoice[] {
  // In our Android app the page gets speechSynthesis at the app's hello, which
  // can come after the first render (ui/app-speech.ts).
  const appSpeaks = useShellTakes("speak");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() =>
    typeof speechSynthesis === "undefined" ? [] : speechSynthesis.getVoices(),
  );
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    // Kept: the app can take it away again.
    const speech = speechSynthesis;
    const read = () => setVoices(speech.getVoices());
    read();
    speech.addEventListener("voiceschanged", read);
    return () => speech.removeEventListener("voiceschanged", read);
  }, [appSpeaks]);
  return voices;
}

export function SpeakButton({
  getText,
  agentId,
  size = 24,
}: {
  getText: () => string;
  // Whose reply it reads: an agent can have its own voice.
  agentId?: string;
  size?: number;
}) {
  const choice = useVoiceChoice();
  const agentVoice = useAgentVoice();
  const agent = useAppState().agents.find((a) => a.id === agentId);
  const output = choice?.voiceOutput ?? "browser";
  // The engine can change while the browser reads: the member picks another
  // one on another device, or an owner changes the office default. The button
  // that would stop the browser goes, so the reading does too.
  const outputRef = useRef(output);
  const browserReadsRef = useRef(false);
  useEffect(() => {
    const before = outputRef.current;
    outputRef.current = output;
    if (
      before === "browser" &&
      output !== "browser" &&
      browserReadsRef.current
    ) {
      browserReadsRef.current = false;
      speechSynthesis.cancel();
    }
  }, [output]);
  if (output === "browser")
    return (
      <BrowserSpeakButton
        getText={getText}
        size={size}
        readsRef={browserReadsRef}
      />
    );
  // Integrations > Voice. The provider reads the reply on the office server's
  // call; it never falls back to the device's voices without a word.
  return (
    <StreamedSpeakButton
      // A reading ends with its engine.
      key={output}
      getText={getText}
      size={size}
      provider={output}
      voice={agentVoice(output, agent?.voiceNames)}
    />
  );
}

function BrowserSpeakButton({
  getText,
  size,
  readsRef,
}: {
  getText: () => string;
  size: number;
  // Whether this button's reading runs, for SpeakButton once this one is gone.
  readsRef: RefObject<boolean>;
}) {
  const [speaking, setSpeakingState] = useState(false);
  const setSpeaking = useCallback(
    (next: boolean) => {
      readsRef.current = next;
      setSpeakingState(next);
    },
    [readsRef],
  );
  const i18n = useI18n();
  const locale = useSpeechLocale();
  const voices = useVoices();
  const voice = pickVoice(voices, locale);
  // Only a real "we looked and there is nothing" counts as missing. An empty
  // list means the voices have not loaded yet (or this browser doesn't expose
  // them), in which case we still speak and let the browser choose from
  // utterance.lang - what we must never do is read Spanish text aloud in an
  // English voice, which is what the old unconditional en-only filter did.
  const noVoiceForLanguage = voices.length > 0 && !voice;
  const languageName = spokenLanguageName(i18n, locale);
  const silent = useNothingToSpeak(getText);

  const handleClick = useCallback(() => {
    if (speaking) {
      speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    if (noVoiceForLanguage) return;

    const text = spokenText(getText());
    if (!text) return;

    const utterance = new SpeechSynthesisUtterance(text);
    // Set the language even when we picked a voice: it is what the browser
    // falls back on if the voice is unavailable by the time it speaks.
    utterance.lang = locale;
    if (voice) utterance.voice = voice;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);

    setSpeaking(true);
    speechSynthesis.speak(utterance);
  }, [getText, speaking, setSpeaking, locale, voice, noVoiceForLanguage]);

  if (typeof speechSynthesis === "undefined") return null;

  // Never take Stop away from someone mid-utterance: the voice list can change
  // (voiceschanged), or the language preference can, WHILE audio is playing,
  // and a disabled button would leave them with no way to shut it up.
  const disabled = !speaking && (noVoiceForLanguage || silent);
  const label =
    !speaking && noVoiceForLanguage
      ? i18n.t("logView.voice.noVoice", { language: languageName })
      : i18n.t(speaking ? "logView.voice.stop" : "logView.voice.speak");

  // The title lives on a wrapper, not the button: browsers do not reliably show
  // a tooltip for a DISABLED button, which is the one case where the
  // explanation actually matters.
  return (
    <span
      title={label}
      // Not in the chat's HTML file (chat-export.ts).
      data-chat-export="omit"
      style={{ display: "inline-flex", flexShrink: 0 }}
    >
      <button
        onClick={(e) => {
          handleClick();
          (e.target as HTMLElement).blur();
        }}
        className="copy-btn"
        disabled={disabled}
        aria-label={label}
        style={speakButtonStyle(size, speaking)}
      >
        {speaking ? STOP_ICON : SPEAK_ICON}
      </button>
    </span>
  );
}

// Plays a voice for a member who picks one: with their own key, and with no
// offer to change what reads aloud for them.
export function VoiceSampleButton({
  text,
  provider,
  voice,
}: {
  text: string;
  provider: VoiceProvider;
  voice: VoiceName;
}) {
  return (
    <StreamedSpeakButton
      // A sample ends with its voice.
      key={voice}
      getText={() => text}
      size={34}
      provider={provider}
      voice={voice}
      sample
    />
  );
}

function StreamedSpeakButton({
  getText,
  size,
  provider,
  voice,
  sample = false,
}: {
  getText: () => string;
  size: number;
  provider: VoiceProvider;
  voice: VoiceName;
  sample?: boolean;
}) {
  const i18n = useI18n();
  const speech = useStreamedSpeech();
  const error = speech.error;
  // Stop stays clickable whatever the reply now holds.
  const silent = useNothingToSpeak(getText);
  // A member whose permission pack cannot add variables asks an owner.
  const canAddKey = useCan("environment", "write");
  const keyName = <Data>{VOICE_KEY_NAMES[provider][0]}</Data>;
  const engine = i18n.t(VOICE_ENGINE_LABEL[provider]);
  const errorText = (kind: SpeechError["kind"]): ReactNode => {
    switch (kind) {
      case "keyMissing":
        return i18n.rich(
          canAddKey ? "voice.speak.keyMissing" : "voice.keyMissing.askOwner",
          { name: keyName, engine },
        );
      case "keyRejected":
        return i18n.t("voice.keyRejected", { engine });
      case "quotaReached":
        return i18n.t("voice.quotaReached", { engine });
      case "rejected":
        return sample
          ? i18n.t("voice.speak.failed")
          : i18n.t("voice.speak.rejected", { engine });
      case "failed":
        return i18n.t("voice.speak.failed");
    }
  };
  return (
    <SpeakControl
      sampleOf={sample ? provider : undefined}
      size={size}
      speaking={speech.speaking}
      disabled={!speech.speaking && silent}
      onClick={() => {
        if (speech.speaking) {
          speech.stop();
          return;
        }
        const text = spokenText(getText());
        if (text) speech.speak(text, provider, voice);
      }}
      alert={
        error && (
          <>
            <span>{errorText(error.kind)}</span>
            {(error.kind === "keyMissing" || error.kind === "keyRejected") && (
              <VoiceVariablesLink />
            )}
            {!sample && <UseBrowserVoices />}
          </>
        )
      }
    />
  );
}

// The line opens under the button, which for the last reply is below the
// visible part of the chat. A failure can come long after the click, so a
// member who has scrolled away from the button stays where they are.
function showAlert(alert: HTMLElement | null): void {
  const control = alert?.parentElement?.getBoundingClientRect();
  if (control && control.bottom > 0 && control.top < window.innerHeight)
    alert?.scrollIntoView?.({ block: "nearest" });
}

// A sample is short, so its failure comes while the member looks at it.
function showSampleAlert(alert: HTMLElement | null): void {
  alert?.scrollIntoView?.({ block: "nearest" });
}

// Speak or Stop, with a line under it. A reply's line lies over the text below.
// A sample's line takes its own room in the row, which wraps, so it covers no
// other field.
function SpeakControl({
  sampleOf,
  size,
  speaking,
  disabled,
  onClick,
  alert,
}: {
  // The provider whose voice this button samples; absent for a reply.
  sampleOf?: VoiceProvider;
  size: number;
  speaking: boolean;
  disabled: boolean;
  onClick: () => void;
  alert: ReactNode;
}) {
  const i18n = useI18n();
  const label = i18n.t(
    speaking
      ? "logView.voice.stop"
      : sampleOf
        ? "dialogs.agent.voice.sample"
        : "logView.voice.speak",
  );
  return (
    <span
      data-chat-export="omit"
      style={
        sampleOf
          ? { display: "contents" }
          : { display: "inline-flex", flexShrink: 0, position: "relative" }
      }
    >
      <span title={label} style={{ display: "inline-flex", flexShrink: 0 }}>
        <button
          type="button"
          data-voice-sample={sampleOf}
          onClick={(e) => {
            onClick();
            (e.target as HTMLElement).blur();
          }}
          className="copy-btn"
          disabled={disabled}
          aria-label={label}
          style={speakButtonStyle(size, speaking)}
        >
          {speaking ? STOP_ICON : SPEAK_ICON}
        </button>
      </span>
      {alert && (
        <span
          ref={sampleOf ? showSampleAlert : showAlert}
          role="alert"
          style={{
            ...(sampleOf
              ? { flexBasis: "100%" }
              : {
                  position: "absolute",
                  top: size + 4,
                  right: 0,
                  zIndex: 5,
                  width: "max-content",
                  maxWidth: 260,
                }),
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid var(--border-medium)",
            background: "var(--bg-base)",
            color: "var(--red-text)",
            fontSize: 11,
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          {alert}
        </span>
      )}
    </span>
  );
}

// Changes what reads aloud, for every reply.
function UseBrowserVoices() {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-voice-action="use-browser"
      onClick={() => {
        void apiFetch("PATCH", "/api/me/preferences", {
          voiceOutput: "browser",
        } satisfies PreferencesReq).catch(() => {});
      }}
      // The look of the mic line's Discard (VoiceInputAlert.tsx).
      style={{
        padding: "0 8px",
        borderRadius: 4,
        border: secondaryBorder,
        background: secondaryFill,
        color: "var(--text-secondary)",
        font: "inherit",
        fontWeight: 600,
        whiteSpace: "nowrap",
        cursor: "pointer",
      }}
    >
      {t("voice.useBrowser")}
    </button>
  );
}

function speakButtonStyle(size: number, speaking: boolean): CSSProperties {
  return {
    width: size,
    height: size,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    border: "1px solid var(--border-medium)",
    borderRadius: 6,
    background: speaking
      ? "var(--accent-bg, var(--green-bg))"
      : "var(--btn-surface)",
    color: speaking ? "var(--accent-text)" : "var(--text-dim)",
    cursor: "pointer",
    padding: 0,
    flexShrink: 0,
    transition: "color 0.15s, background 0.15s, border-color 0.15s",
  };
}
