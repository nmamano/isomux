// The bar of the call that runs (task d49f6630), over every view of the
// office: who is on the line, how long, what happens now (first of all if the
// member is heard), Mute, Stop work and Hang up.
// After a call that ended by itself it says why, until the member closes it.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { GOOGLE_VOICE_KEY_NAME } from "../../shared/voice.ts";
import { useAgentVoice } from "../hooks/useVoiceChoice.ts";
import { useAgentLog } from "../agent-log.ts";
import { Data } from "../components/Data.tsx";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import { MicIcon } from "../components/MicIcon.tsx";
import { NoticeCloseButton } from "../components/NoticeCloseButton.tsx";
import { PhoneIcon } from "../components/PhoneIcon.tsx";
import { VoiceVariablesLink } from "../components/VoiceVariablesLink.tsx";
import { elapsedClock } from "../elapsed-clock.ts";
import { useCan } from "../hooks/useCan.ts";
import { useSpeechLocale } from "../hooks/useSpeechLocale.ts";
import { useI18n } from "../i18n.tsx";
import { sendAbortDebounced } from "../log-view/abort.ts";
import { micProblemMessage } from "../mic-permission.ts";
import { noTranslate } from "../no-translate.ts";
import { PHONE_TOP } from "../safe-area.ts";
import { useAppState, useDispatch } from "../store.tsx";
import {
  bindCallPage,
  callClock,
  dismissCall,
  goOnWithCall,
  hangUp,
  muteCall,
  useActiveCall,
  type ActiveCall,
} from "./active-call.ts";
import {
  SILENCE_ENDS_MS,
  type CallEnd,
  type CallView,
  type OfficeLine,
} from "./call.ts";

const STATE: Record<
  CallView["activity"] | "connecting" | "reconnecting" | "muted",
  PlainMessageKey
> = {
  connecting: "call.state.connecting",
  reconnecting: "call.state.reconnecting",
  muted: "call.state.muted",
  listening: "call.state.listening",
  working: "call.state.working",
  speaking: "call.state.speaking",
  prompt: "call.state.prompt",
  noWords: "call.state.noWords",
  noMic: "call.state.noMic",
};

// On a phone: the space between the parts of the bar, and a button's width.
const PHONE_GAP = 4;
const PHONE_BUTTON = 36;

type BarState = keyof typeof STATE;
const STATES = Object.keys(STATE) as BarState[];

// The widest time that the bar keeps room for.
const LONG_CALL = elapsedClock(3_600_000);

// What is read out for the office.
const SAY: Record<OfficeLine, PlainMessageKey> = {
  failed: "call.say.failed",
  onScreen: "call.say.onScreen",
  prompt: "call.say.prompt",
  notSent: "call.say.notSent",
  rest: "call.say.rest",
};

export function CallBar({
  onOpenAgent,
}: {
  onOpenAgent: (agentId: string) => void;
}) {
  const call = useActiveCall();
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { agents, drafts, isMobile } = useAppState();
  // Google reads on a call, also for a member whose read aloud is on another
  // engine.
  const voice = useAgentVoice()(
    "google",
    agents.find((a) => a.id === call?.agentId)?.voiceNames,
  );
  const locale = useSpeechLocale();
  const draftsRef = useRef(drafts);
  useLayoutEffect(() => {
    draftsRef.current = drafts;
  });
  useLayoutEffect(() => {
    bindCallPage({
      line: (kind) => t(SAY[kind]),
      withAgent: (agent) => t("call.withAgent", { agent }),
      voice: () => voice,
      locale: () => locale,
      appendDraft(agentId, text) {
        const draft = draftsRef.current.get(agentId) ?? "";
        dispatch({
          type: "set_draft",
          agentId,
          text: draft.trim() ? `${draft.trimEnd()} ${text}` : text,
        });
      },
    });
    return () => bindCallPage(null);
  }, [t, dispatch, voice, locale]);
  // The agent's entries keep coming after a reconnect, also when its chat is
  // not on screen.
  useAgentLog(call && call.view.phase !== "ended" ? call.agentId : null);
  if (!call) return null;

  const { view } = call;
  const ended = view.end !== null;
  const stopped = view.phase === "stopped";
  return (
    <div
      role={ended || stopped ? "alert" : undefined}
      data-call-bar={ended ? "ended" : view.phase}
      style={{
        position: "fixed",
        // Under the header of a chat.
        top: isMobile
          ? `calc(${PHONE_TOP} + 52px)`
          : "calc(env(safe-area-inset-top, 0px) + 56px)",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 8800,
        display: "grid",
        width: "max-content",
        maxWidth: "calc(100vw - 16px)",
        boxSizing: "border-box",
        padding: ended || stopped ? "6px 8px 6px 14px" : "6px 8px",
        borderRadius: 22,
        background: "var(--bg-surface-solid)",
        border: "1px solid var(--border-medium)",
        boxShadow: "0 4px 16px rgba(0,0,0,0.25)",
        color: "var(--text-primary)",
        fontSize: isMobile ? 14 : 12,
      }}
    >
      <div
        style={{
          display: "flex",
          // One row: on a phone the name gets shorter first, and long words
          // break in their own space, so no button falls onto a second row.
          alignItems: "center",
          justifyContent: "center",
          gap: isMobile ? PHONE_GAP : 8,
          minWidth: 0,
        }}
      >
        {view.end ? (
          <>
            <span style={{ minWidth: 0, color: "var(--red-text)" }}>
              <EndReason end={view.end} />
            </span>
            <NoticeCloseButton onClick={dismissCall} />
          </>
        ) : stopped ? (
          <StoppedCall isMobile={isMobile} />
        ) : (
          <LiveCall
            call={call}
            isMobile={isMobile}
            onOpen={() => onOpenAgent(call.agentId)}
          />
        )}
      </div>
      {!view.end && !stopped && view.voice !== "own" && (
        <VoiceNotice key={view.voice} voice={view.voice} />
      )}
    </div>
  );
}

// It waits for the member: a phone gives sound and microphone only to a press.
function StoppedCall({ isMobile }: { isMobile: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <span
        style={{
          minWidth: 0,
          marginRight: isMobile ? 4 : undefined,
          color: "var(--orange-text)",
        }}
      >
        {t("call.stopped")}
      </span>
      <BarButton
        action="continue"
        isMobile={isMobile}
        main
        label={t("common.continue")}
        onClick={goOnWithCall}
      />
      <HangUpButton isMobile={isMobile} />
    </>
  );
}

function HangUpButton({ isMobile }: { isMobile: boolean }) {
  const { t } = useI18n();
  return (
    <BarButton
      action="hang-up"
      isMobile={isMobile}
      danger
      label={t("call.hangUp")}
      icon={<HangUpIcon />}
      onClick={hangUp}
    />
  );
}

function LiveCall({
  call,
  isMobile,
  onOpen,
}: {
  call: ActiveCall;
  isMobile: boolean;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const { view } = call;
  const live = view.phase === "live";
  // Nobody hears the member: "Talk now" would be false.
  const muted = live && view.muted && view.activity === "listening";
  const shown = !live
    ? view.phase === "reconnecting"
      ? "reconnecting"
      : "connecting"
    : muted
      ? "muted"
      : view.activity;
  const time = view.liveAt !== null && (
    <CallTimer since={view.liveAt} isMobile={isMobile} />
  );
  return (
    <>
      <span
        style={{
          display: "grid",
          ...(isMobile
            ? // As wide as the three buttons, so the state is in the middle of
              // the bar. Less on a narrow phone, which needs the width for the
              // state.
              {
                flexShrink: 0,
                width: `clamp(58px, 100vw - 272px, ${3 * PHONE_BUTTON + 2 * PHONE_GAP}px)`,
              }
            : { flexShrink: 1000, minWidth: 58, maxWidth: 200 }),
        }}
      >
        <button
          type="button"
          data-call-agent=""
          onClick={onOpen}
          style={{
            gridArea: "1 / 1",
            minWidth: 0,
            minHeight: isMobile ? 36 : undefined,
            padding: !isMobile ? "4px 10px" : time ? "2px 8px 14px" : "2px 8px",
            borderRadius: 999,
            border: secondaryBorder,
            background: secondaryFill,
            color: "inherit",
            font: "inherit",
            fontWeight: 600,
            cursor: "pointer",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          <span {...noTranslate()}>{call.agentName}</span>
        </button>
        {isMobile && time}
      </span>
      {!isMobile && (
        <RoomFor sizes={[<span style={TIME_STYLE}>{LONG_CALL}</span>]}>
          {time}
        </RoomFor>
      )}
      <span
        style={{
          // All the width that the name and the buttons leave.
          flex: 1,
          minWidth: 0,
          display: "flex",
          justifyContent: "center",
          lineHeight: 1.2,
        }}
      >
        <RoomFor
          sizes={STATES.map((state) => (
            <StateChip state={state} isMobile={isMobile} still />
          ))}
        >
          {/* The only part that a screen reader reads out by itself. It stays
              for the whole call, and the chip in it is new with each state. */}
          <span
            role="status"
            data-call-state={shown}
            style={{ minWidth: 0, display: "inline-flex" }}
          >
            <StateChip key={shown} state={shown} isMobile={isMobile} />
          </span>
        </RoomFor>
      </span>
      {/* Each button is there for the whole call, dimmed when it has nothing to
          do, so the state never moves. */}
      <BarButton
        action="stop"
        isMobile={isMobile}
        disabled={!live || !view.working}
        label={t("call.stopWork")}
        icon={<StopIcon />}
        onClick={() => sendAbortDebounced(call.agentId)}
      />
      <RoomFor
        sizes={[false, true].map((muted) => (
          <BarButton
            isMobile={isMobile}
            pressed={muted}
            label={t(muted ? "call.unmute" : "call.mute")}
            icon={<MuteIcon muted={muted} isMobile={isMobile} />}
          />
        ))}
      >
        <BarButton
          action="mute"
          isMobile={isMobile}
          fill
          // Also while it reconnects: the microphone opens again by itself.
          disabled={view.liveAt === null}
          pressed={view.muted}
          label={t(view.muted ? "call.unmute" : "call.mute")}
          icon={<MuteIcon muted={view.muted} isMobile={isMobile} />}
          onClick={() => muteCall(!view.muted)}
        />
      </RoomFor>
      <HangUpButton isMobile={isMobile} />
    </>
  );
}

// Room for the largest of sizes, so the bar keeps its size and its buttons
// their places while the children change.
function RoomFor({
  sizes,
  children,
}: {
  sizes: readonly ReactNode[];
  children?: ReactNode;
}) {
  const cell = {
    gridArea: "1 / 1",
    minWidth: 0,
    display: "flex",
    justifyContent: "center",
  } as const;
  return (
    <span
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, max-content)",
        alignItems: "center",
        minWidth: 0,
      }}
    >
      {sizes.map((size, i) => (
        <span
          key={i}
          aria-hidden="true"
          style={{ ...cell, visibility: "hidden" }}
        >
          {size}
        </span>
      ))}
      <span style={cell}>{children}</span>
    </span>
  );
}

// Under the row, which has no free width on a phone.
function VoiceNotice({ voice }: { voice: "browser" | "none" }) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      data-call-voice={voice}
      style={{
        textAlign: "center",
        // With the browser's voice the call still works. With none, the member
        // hears nothing.
        color: voice === "browser" ? "var(--orange-text)" : "var(--red-text)",
      }}
    >
      {t(voice === "browser" ? "call.voice.browser" : "call.voice.none")}
    </div>
  );
}

const CHIP_ROW = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
} as const;

function StateChip({
  state,
  isMobile,
  still,
}: {
  state: BarState;
  isMobile: boolean;
  // It only keeps room, so nothing in it moves.
  still?: boolean;
}) {
  const { t } = useI18n();
  const waits = state === "connecting" || state === "reconnecting";
  const words = t(STATE[state]);
  if (state === "listening")
    return (
      <span
        className={still ? undefined : "call-talk-now"}
        style={{
          ...CHIP_ROW,
          padding: isMobile ? "2px 6px" : "3px 10px",
          borderRadius: 16,
          // Two lines of it are not higher than the buttons.
          fontSize: isMobile ? 13 : undefined,
          fontWeight: 600,
          textWrap: "balance",
          // The text colour of a theme reads well on its surface, and so does
          // the surface's colour on it.
          color: "var(--bg-surface-solid)",
          background: "var(--green-text)",
        }}
      >
        <MicIcon />
        {words}
      </span>
    );
  return (
    <span
      style={{
        ...CHIP_ROW,
        textAlign: waits ? undefined : "center",
        // The longest word fits beside the ring on a phone.
        fontSize: isMobile && waits ? 12 : undefined,
        fontWeight: waits ? 600 : undefined,
        textWrap: "balance",
        // Green only when the member can talk.
        color:
          waits ||
          state === "prompt" ||
          state === "noWords" ||
          state === "noMic"
            ? "var(--orange-text)"
            : "var(--text-secondary)",
      }}
    >
      {waits && <WaitRing still={still} />}
      {/* On a phone, two short lines leave room for the agent's name. */}
      <span style={{ maxWidth: isMobile && waits ? "8.5em" : undefined }}>
        {words}
      </span>
    </span>
  );
}

function WaitRing({ still }: { still?: boolean }) {
  return (
    <svg
      className={still ? undefined : "call-wait-ring"}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <circle cx="8" cy="8" r="6.5" opacity="0.25" />
      <path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5" />
    </svg>
  );
}

const TIME_STYLE = {
  color: "var(--text-muted)",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
} as const;

// On a phone it lies on the agent's button, under the name, so it takes no
// width of its own. It is not a part of the button: a screen reader would read
// the button again each second.
function CallTimer({ since, isMobile }: { since: number; isMobile: boolean }) {
  const [now, setNow] = useState(callClock);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    // At each whole second of the call.
    const wait = () => {
      timer = setTimeout(
        () => {
          setNow(callClock());
          wait();
        },
        1000 - ((callClock() - since) % 1000),
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [since]);
  return (
    <span
      role="timer"
      data-call-timer=""
      style={{
        ...TIME_STYLE,
        ...(isMobile && {
          gridArea: "1 / 1",
          placeSelf: "end center",
          paddingBottom: 4,
          fontSize: 11,
          lineHeight: 1,
          pointerEvents: "none",
        }),
      }}
    >
      {elapsedClock(now - since)}
    </span>
  );
}

// Words on a desktop; on a phone an icon, if it has one, so the bar stays one
// row. A pressed button on a desktop is solid and has its icon too.
function BarButton({
  action,
  isMobile,
  fill,
  disabled,
  pressed,
  main,
  danger,
  label,
  icon,
  onClick,
}: {
  // None: it only keeps room.
  action?: string;
  isMobile: boolean;
  // As wide as its room.
  fill?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  // The one that the call waits for.
  main?: boolean;
  danger?: boolean;
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
}) {
  const solid = main || (pressed && !isMobile);
  const iconOnly = isMobile && icon !== undefined;
  return (
    <button
      type="button"
      data-call-action={action}
      aria-pressed={pressed}
      aria-label={iconOnly ? label : undefined}
      disabled={disabled}
      onClick={onClick}
      style={{
        ...(iconOnly
          ? { width: PHONE_BUTTON, height: 36, padding: 0 }
          : isMobile
            ? { height: 36, padding: "0 14px" }
            : { padding: "4px 10px" }),
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        flexGrow: fill ? 1 : undefined,
        flexShrink: 0,
        borderRadius: 999,
        border: danger
          ? "1px solid var(--red)"
          : solid
            ? "1px solid var(--orange-text)"
            : secondaryBorder,
        background: danger
          ? "var(--red-bg)"
          : solid
            ? "var(--orange-text)"
            : secondaryFill,
        color: danger
          ? "var(--red-text)"
          : solid
            ? "var(--bg-surface-solid)"
            : "var(--text-secondary)",
        font: "inherit",
        fontWeight: 600,
        whiteSpace: "nowrap",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.45 : undefined,
      }}
    >
      {(isMobile || solid) && icon}
      {!iconOnly && label}
    </button>
  );
}

function MuteIcon({ muted, isMobile }: { muted: boolean; isMobile: boolean }) {
  return (
    <span style={{ position: "relative", display: "inline-flex" }}>
      <MicIcon />
      {muted && (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          // Red does not show on the solid button of a desktop.
          stroke={isMobile ? "var(--red)" : "currentColor"}
          strokeWidth="3"
          strokeLinecap="round"
          aria-hidden="true"
          style={{ position: "absolute", inset: 0 }}
        >
          <line x1="3" y1="3" x2="21" y2="21" />
        </svg>
      )}
    </span>
  );
}

function StopIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function HangUpIcon() {
  return (
    <span style={{ display: "inline-flex", transform: "rotate(135deg)" }}>
      <PhoneIcon />
    </span>
  );
}

function EndReason({ end }: { end: CallEnd }) {
  const { t, rich } = useI18n();
  // A member whose permission pack cannot add variables asks an owner.
  const canAddKey = useCan("environment", "write");
  switch (end.kind) {
    case "hungUp":
      return null;
    case "silence":
      return t("call.ended.silence", { minutes: SILENCE_ENDS_MS / 60_000 });
    case "connection":
      return t("call.ended.connection");
    case "mic":
      return t(micProblemMessage(end.problem));
    case "voice":
      switch (end.failure) {
        case "keyMissing": {
          const name = <Data>{GOOGLE_VOICE_KEY_NAME}</Data>;
          return (
            <>
              {canAddKey
                ? rich("call.ended.keyMissing", { name })
                : rich("voice.keyMissing.askOwner", {
                    name,
                    engine: "Google",
                  })}{" "}
              <VoiceVariablesLink />
            </>
          );
        }
        case "keyRejected":
          return (
            <>
              {t("voice.keyRejected", { engine: "Google" })}{" "}
              <VoiceVariablesLink />
            </>
          );
        case "quotaReached":
          return t("voice.quotaReached", { engine: "Google" });
        default:
          return t("call.ended.failed");
      }
  }
}
