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
import { GOOGLE_VOICE_KEY_NAME, voiceNameFor } from "../../shared/voice.ts";
import { useAgentLog } from "../agent-log.ts";
import { Data } from "../components/Data.tsx";
import { secondaryBorder, secondaryFill } from "../components/dialog-styles.ts";
import { MicIcon } from "../components/MicIcon.tsx";
import { NoticeCloseButton } from "../components/NoticeCloseButton.tsx";
import { PhoneIcon } from "../components/PhoneIcon.tsx";
import { VoiceVariablesLink } from "../components/VoiceVariablesLink.tsx";
import { elapsedClock } from "../elapsed-clock.ts";
import { useCan } from "../hooks/useCan.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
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
};

// On a phone: the space between the parts of the bar, and a button's width.
const PHONE_GAP = 6;
const PHONE_BUTTON = 40;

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
  const { drafts, isMobile, sessionContext } = useAppState();
  // Google reads on a call, also for a member whose read aloud is on another
  // engine.
  const voice = voiceNameFor(
    "google",
    useSelfUser()?.voiceName,
    sessionContext?.officeVoice?.voiceName,
  );
  const locale = useSpeechLocale();
  const draftsRef = useRef(drafts);
  useLayoutEffect(() => {
    draftsRef.current = drafts;
  });
  useLayoutEffect(() => {
    bindCallPage({
      line: (kind) => t(SAY[kind]),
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
  return (
    <div
      role={ended ? "alert" : undefined}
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
        padding: ended ? "6px 8px 6px 14px" : "6px 8px",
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
        ) : (
          <LiveCall
            call={call}
            isMobile={isMobile}
            onOpen={() => onOpenAgent(call.agentId)}
          />
        )}
      </div>
      {!view.end && view.voice !== "own" && (
        <VoiceNotice key={view.voice} voice={view.voice} />
      )}
    </div>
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
  // Also while it reconnects: the microphone opens again by itself.
  const mutable = view.liveAt !== null;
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
  const stop = { isMobile, label: t("call.stopWork"), icon: <StopIcon /> };
  const muteRoom = (["call.mute", "call.unmute"] as const).map((label) => (
    <BarButton isMobile={isMobile} label={t(label)} icon={<MicIcon />} />
  ));
  return (
    <>
      <span
        style={{
          display: "grid",
          ...(isMobile
            ? // As wide as Mute and Hang up together, so "Talk now" is in the
              // middle of the bar. Less on a phone under 360px, which needs the
              // width for the state.
              {
                flexShrink: 0,
                width: `clamp(58px, 100vw - 274px, ${2 * PHONE_BUTTON + PHONE_GAP}px)`,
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
      <RoomFor
        sizes={STATES.map((state) => (
          <StateRow
            isMobile={isMobile}
            chip={<StateChip state={state} isMobile={isMobile} still />}
            // The agent works in these, so Stop shows beside them.
            stop={
              (state === "working" || state === "speaking") && (
                <BarButton {...stop} />
              )
            }
            mute={<RoomFor sizes={muteRoom} />}
          />
        ))}
      >
        <StateRow
          isMobile={isMobile}
          chip={
            // The only part that a screen reader reads out by itself. It stays
            // for the whole call, and the chip in it is new with each state.
            <span
              role="status"
              data-call-state={shown}
              style={{ minWidth: 0, display: "inline-flex" }}
            >
              <StateChip key={shown} state={shown} isMobile={isMobile} />
            </span>
          }
          stop={
            live &&
            view.working && (
              <BarButton
                {...stop}
                action="stop"
                onClick={() => sendAbortDebounced(call.agentId)}
              />
            )
          }
          mute={
            mutable && (
              <RoomFor sizes={muteRoom}>
                <BarButton
                  action="mute"
                  isMobile={isMobile}
                  fill
                  pressed={view.muted}
                  label={t(view.muted ? "call.unmute" : "call.mute")}
                  icon={<MuteIcon muted={view.muted} />}
                  onClick={() => muteCall(!view.muted)}
                />
              </RoomFor>
            )
          }
        />
      </RoomFor>
      <BarButton
        action="hang-up"
        isMobile={isMobile}
        danger
        label={t("call.hangUp")}
        icon={<HangUpIcon />}
        onClick={hangUp}
      />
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

// The state in the middle of all the width that the buttons leave, and the
// buttons always at the end.
function StateRow({
  isMobile,
  chip,
  stop,
  mute,
}: {
  isMobile: boolean;
  chip: ReactNode;
  stop: ReactNode;
  mute: ReactNode;
}) {
  return (
    <span
      style={{
        flex: 1,
        minWidth: 0,
        display: "flex",
        alignItems: "center",
        gap: isMobile ? PHONE_GAP : 8,
      }}
    >
      <span
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          justifyContent: "center",
          lineHeight: 1.2,
        }}
      >
        {chip}
      </span>
      {stop}
      {mute}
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
  const talk = state === "listening";
  const words = t(STATE[state]);
  if (!waits && !talk)
    return (
      <span
        style={{
          textAlign: "center",
          // Green only when the member can talk.
          color:
            state === "prompt" || state === "noWords"
              ? "var(--orange-text)"
              : "var(--text-secondary)",
        }}
      >
        {words}
      </span>
    );
  return (
    <span
      className={talk && !still ? "call-talk-now" : undefined}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: isMobile ? 5 : 6,
        padding: isMobile ? "2px 8px" : "3px 10px",
        borderRadius: 16,
        // Two lines of it are not higher than the buttons.
        fontSize: isMobile ? 13 : undefined,
        fontWeight: 600,
        textWrap: "balance",
        whiteSpace: talk ? "nowrap" : undefined,
        // The text colour of a theme reads well on its surface, and so does the
        // surface's colour on it.
        color: talk ? "var(--bg-surface-solid)" : "var(--orange-text)",
        background: talk ? "var(--green-text)" : "var(--orange-bg)",
      }}
    >
      {talk ? <MicIcon /> : <WaitRing still={still} />}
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

// Words on a desktop; on a phone an icon, so the bar stays one row.
function BarButton({
  action,
  isMobile,
  fill,
  pressed,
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
  pressed?: boolean;
  danger?: boolean;
  label: string;
  icon: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      data-call-action={action}
      aria-pressed={pressed}
      aria-label={isMobile ? label : undefined}
      onClick={onClick}
      style={{
        ...(isMobile
          ? { width: PHONE_BUTTON, height: 36, padding: 0 }
          : { padding: "4px 10px" }),
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexGrow: fill ? 1 : undefined,
        flexShrink: 0,
        borderRadius: 999,
        border: danger ? "1px solid var(--red)" : secondaryBorder,
        background: danger ? "var(--red-bg)" : secondaryFill,
        color: danger ? "var(--red-text)" : "var(--text-secondary)",
        font: "inherit",
        fontWeight: 600,
        whiteSpace: "nowrap",
        cursor: "pointer",
      }}
    >
      {isMobile ? icon : label}
    </button>
  );
}

function MuteIcon({ muted }: { muted: boolean }) {
  return (
    <span style={{ position: "relative", display: "inline-flex" }}>
      <MicIcon />
      {muted && (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          stroke="var(--red)"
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
