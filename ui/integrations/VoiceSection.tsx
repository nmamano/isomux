// The Voice tab of Integrations (tasks 4481e64b, 29f0c0b1): what the member's
// mic and read aloud use, saved on each change, what each engine costs, and
// which variable holds the key of each engine in use. The status names the
// variable and its source, never a value. On another member's card (an owner,
// task 7a3b4114) it reads and saves that member's choices on their route.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { canUse } from "../hooks/useCan.ts";
import type {
  MemberVoiceReq,
  MemberVoiceRes,
  PreferencesReq,
} from "../../shared/contract-shapes.ts";
import type { EnvVariableSource } from "../../shared/types.ts";
import {
  DEFAULT_VOICE_NAME,
  VOICE_CENTS_PER_MINUTE,
  VOICE_INPUTS,
  VOICE_KEY_NAMES,
  VOICE_NAMES,
  VOICE_OUTPUT_CHOICES,
  VOICE_PROVIDERS,
  voiceKeySourceUsable,
  type VoiceInput,
  type VoiceName,
  type VoiceOutput,
  type VoiceProvider,
  type VoiceStatusRes,
} from "../../shared/voice.ts";
import { formatNumber } from "../../shared/i18n/number.ts";
import { Data } from "../components/Data.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import { VOICE_ENGINE_LABEL } from "../voice-engines.ts";
import {
  SavedMark,
  useSavedMark,
  type SavedMarkState,
} from "../components/SavedMark.tsx";
import { hintText, input } from "./kit.tsx";
import { basePath, isGone, type Target } from "./target.ts";

type UsableKey =
  | "integrations.voice.key.member"
  | "integrations.voice.key.office"
  | "integrations.voice.key.server";

const USABLE: Partial<Record<EnvVariableSource, UsableKey>> = {
  member_variable: "integrations.voice.key.member",
  office_variable: "integrations.voice.key.office",
  server: "integrations.voice.key.server",
};

const CALLS_NEED = {
  both: "integrations.voice.callsNeed.both",
  google: "integrations.voice.callsNeed.google",
  key: "integrations.voice.callsNeed.key",
  ready: "integrations.voice.callsReady",
} as const;

type Prefs = {
  voiceInput: VoiceInput;
  voiceOutput: VoiceOutput;
  voiceName: VoiceName;
};

// onVariables switches the page to the Variables tab; without it the link
// opens that tab's address. `target` is whose choices: the viewer's own (the
// default) or, for an owner, another member's; onGone runs when that member
// is no longer in the office. `forCalls` adds the line that says what a call
// still needs, for a member who came from a chat's phone button.
export function VoiceSection({
  onVariables,
  target,
  onGone,
  forCalls,
}: {
  onVariables?: () => void;
  target?: Target;
  onGone?: () => void;
  forCalls?: boolean;
} = {}) {
  const { t, rich, language } = useI18n();
  const { isMobile } = useAppState();
  const self = useSelfUser();
  const member = target?.kind === "member" ? target : null;
  const path = member ? `${basePath(member)}/voice` : null;
  // Another member's choices and key line, read from their route.
  const [theirs, setTheirs] = useState<MemberVoiceRes | null>(null);
  const record = member ? theirs : self;
  const saved: Prefs = {
    voiceInput: record?.voiceInput ?? "browser",
    voiceOutput: record?.voiceOutput ?? "browser",
    voiceName: record?.voiceName ?? DEFAULT_VOICE_NAME,
  };
  // A change shows at once; the self record catches up over the socket.
  const [pending, setPending] = useState<Partial<Prefs>>({});
  const prefs = { ...saved, ...pending };
  // Each row's mark shows the result of that row's latest write.
  const micMark = useSavedMark();
  const readAloudMark = useSavedMark();
  // Writes are not serialized: a result that settles after a later write
  // must not undo it. Numbered per row (the mark) and per key (the choice).
  const writes = useRef<{
    count: number;
    row: Record<"mic" | "readAloud", number>;
    key: Partial<Record<keyof Prefs, number>>;
  }>({ count: 0, row: { mic: 0, readAloud: 0 }, key: {} });
  // When the self record changes (this save landing, or a change from
  // another device), the keys it changed leave pending, so it shows here.
  const [seen, setSeen] = useState(saved);
  const changedKeys = (Object.keys(saved) as (keyof Prefs)[]).filter(
    (key) => saved[key] !== seen[key],
  );
  if (changedKeys.length > 0) {
    setSeen(saved);
    setPending((prev) => {
      const next = { ...prev };
      for (const key of changedKeys) delete next[key];
      return next;
    });
  }
  // "unknown" after a failed read, and for the answer of an older server,
  // which has no `keys`: then the tab says nothing about a key.
  const [status, setStatus] = useState<VoiceStatusRes | "loading" | "unknown">(
    "loading",
  );

  useEffect(() => {
    let live = true;
    if (path) {
      apiFetch<MemberVoiceRes>("GET", path)
        .then((res) => {
          if (!live) return;
          setTheirs(res);
          setStatus(res.keys ? { keys: res.keys } : "unknown");
        })
        .catch((caught) => {
          if (live && member && isGone(caught, member)) onGone?.();
        });
    } else {
      apiFetch<VoiceStatusRes>("GET", "/api/voice")
        .then((res) => {
          if (live) setStatus(res.keys ? res : "unknown");
        })
        .catch(() => {
          if (live) setStatus("unknown");
        });
    }
    return () => {
      live = false;
    };
    // The member's route is the whole input; onGone and member follow it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  function save(change: MemberVoiceReq) {
    const row = "voiceInput" in change ? "mic" : "readAloud";
    const mark = row === "mic" ? micMark : readAloudMark;
    const keys = Object.keys(change) as (keyof Prefs)[];
    const id = ++writes.current.count;
    writes.current.row[row] = id;
    for (const key of keys) writes.current.key[key] = id;
    setPending((prev) => ({ ...prev, ...change }));
    mark.clear();
    const write = path
      ? apiFetch("PATCH", path, change satisfies MemberVoiceReq).then(() => {
          // No socket event carries another member's record to this card:
          // the saved choice is what this card just sent.
          setTheirs((prev) => (prev ? { ...prev, ...change } : prev));
        })
      : apiFetch(
          "PATCH",
          "/api/me/preferences",
          change satisfies PreferencesReq,
        );
    write.then(
      () => {
        if (writes.current.row[row] === id) mark.saved();
      },
      (caught) => {
        // Only the keys no later write changed go back.
        const lost = keys.filter((key) => writes.current.key[key] === id);
        if (lost.length === 0) return;
        setPending((prev) => {
          const next = { ...prev };
          for (const key of lost) delete next[key];
          return next;
        });
        if (member && isGone(caught, member)) onGone?.();
        else mark.failed(t("integrations.voice.saveFailed"));
      },
    );
  }

  const memberName = member ? <Data>{member.username}</Data> : null;
  // The providers in use, each once. A stored read-aloud "openai" uses none.
  const engines = VOICE_PROVIDERS.filter(
    (provider) =>
      prefs.voiceInput === provider ||
      (provider === "google" && prefs.voiceOutput === "google"),
  );
  const keyLine = (provider: VoiceProvider) => {
    if (status === "unknown") return null;
    if (status === "loading") return <LoadingDots />;
    const found = status.keys[provider];
    const source = found?.source ?? null;
    const usable = source ? USABLE[source] : undefined;
    const engine = t(VOICE_ENGINE_LABEL[provider]);
    const name = <Data>{found?.name ?? VOICE_KEY_NAMES[provider][0]}</Data>;
    if (member && source === "member_variable")
      return rich("integrations.voice.key.theirs", {
        name,
        engine,
        member: memberName,
      });
    if (usable) return rich(usable, { name, engine });
    if (source) return rich("integrations.voice.key.secret", { name, engine });
    if (member)
      return rich("integrations.voice.key.noneTheirs", {
        name,
        engine,
        member: memberName,
      });
    return rich(
      canUse(self, "environment", "write")
        ? "integrations.voice.key.none"
        : "voice.keyMissing.askOwner",
      { name, engine },
    );
  };
  // A member whose permission pack hides the Variables tab gets no link to it
  // (task 93191798). An owner on another member's card has no pack.
  const variablesShown = canUse(self, "environment", "read");
  const keyLines = status === "unknown" && !variablesShown ? [] : engines;
  const googleKey =
    typeof status === "string" ? null : (status.keys.google ?? null);
  // What a call still needs. A failed read says nothing about a key.
  const callsNeed = ():
    "loading" | "both" | "google" | "key" | "ready" | null => {
    if (status === "loading") return "loading";
    const picked = engines.includes("google");
    if (status === "unknown") return picked ? null : "google";
    if (voiceKeySourceUsable(googleKey?.source ?? null))
      return picked ? "ready" : "google";
    return picked ? "key" : "both";
  };
  const calls = forCalls ? callsNeed() : null;
  // Another member's choices show once read, so nothing is set on a guess.
  const loading = !!member && !theirs;

  return (
    <section data-integrations-card="voice" inert={loading} aria-busy={loading}>
      {calls && (
        <p
          data-voice-calls={calls}
          style={{
            margin: "0 0 14px",
            fontSize: 12.5,
            lineHeight: 1.45,
            color: "var(--text-primary)",
            // Two rows on a phone, kept like the key line's.
            minHeight: isMobile ? "2.9em" : undefined,
          }}
        >
          {calls === "loading" ? (
            <LoadingDots />
          ) : (
            rich(CALLS_NEED[calls], {
              name: <Data>{googleKey?.name ?? VOICE_KEY_NAMES.google[0]}</Data>,
            })
          )}
        </p>
      )}
      <Row label={t("integrations.voice.mic")} mark={micMark.state}>
        <Radios
          name="voiceInput"
          options={VOICE_INPUTS}
          cents={VOICE_CENTS_PER_MINUTE.mic}
          value={prefs.voiceInput}
          onChange={(voiceInput) => save({ voiceInput })}
        />
      </Row>
      <p style={{ ...hintText, margin: "6px 0 0" }}>
        {t("integrations.voice.micBrowser")}
      </p>
      <p style={{ ...hintText, margin: "2px 0 0" }}>
        {t("integrations.voice.micRecorded")}
      </p>
      <Row label={t("integrations.voice.readAloud")} mark={readAloudMark.state}>
        <Radios
          name="voiceOutput"
          options={VOICE_OUTPUT_CHOICES}
          cents={VOICE_CENTS_PER_MINUTE.readAloud}
          value={prefs.voiceOutput}
          onChange={(voiceOutput) => save({ voiceOutput })}
        />
        {prefs.voiceOutput === "google" && (
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={hintText}>{t("integrations.voice.voiceName")}</span>
            <select
              name="voiceName"
              value={prefs.voiceName}
              onChange={(e) => save({ voiceName: e.target.value as VoiceName })}
              style={{ ...input, width: "auto", padding: "4px 8px" }}
            >
              {VOICE_NAMES.map((voice) => (
                <option key={voice} value={voice}>
                  {voice}
                </option>
              ))}
            </select>
          </label>
        )}
      </Row>
      {engines.includes("google") && (
        <p data-voice-note="calls" style={{ ...hintText, margin: "10px 0 0" }}>
          {t("integrations.voice.calls", {
            cents: formatNumber(language, VOICE_CENTS_PER_MINUTE.call.google),
          })}
        </p>
      )}
      {prefs.voiceOutput === "openai" && (
        <p data-voice-ended style={{ ...hintText, margin: "6px 0 0" }}>
          {t("voice.speak.openaiEnded")}
        </p>
      )}
      {keyLines.map((provider) => (
        <p
          key={provider}
          data-key-engine={provider}
          data-key-source={
            typeof status === "string"
              ? undefined
              : (status.keys[provider]?.source ?? "none")
          }
          // At phone width the line takes two rows once the status is there:
          // their height is kept from the start, so nothing under it moves.
          style={{
            ...hintText,
            margin: "14px 0 0",
            minHeight: isMobile ? "2.9em" : undefined,
          }}
        >
          {keyLine(provider)}
          {variablesShown && (
            <>
              {" "}
              <a
                href="/integrations/variables"
                onClick={(e) => {
                  if (!onVariables) return;
                  e.preventDefault();
                  onVariables();
                }}
                style={{ color: "var(--accent-text)" }}
              >
                {t("voice.openVariables")}
              </a>
            </>
          )}
        </p>
      ))}
      {prefs.voiceOutput === "google" && (
        <p
          data-voice-note="google-limit"
          style={{ ...hintText, margin: "6px 0 0" }}
        >
          {t("integrations.voice.googleLimit")}
        </p>
      )}
      {engines.includes("google") && (
        <p
          data-voice-note="google-free"
          style={{ ...hintText, margin: "6px 0 0" }}
        >
          {t("integrations.voice.googleFree")}
        </p>
      )}
      <p style={{ ...hintText, margin: "14px 0 0" }}>
        {member
          ? rich("integrations.voice.whereTheirs", { member: memberName })
          : t("integrations.voice.where")}
      </p>
    </section>
  );
}

function Row({
  label,
  mark,
  children,
}: {
  label: string;
  mark: SavedMarkState;
  children: ReactNode;
}) {
  const { isMobile } = useAppState();
  // At phone width the choices take their own rows, and the mark's kept space
  // under them would be an empty one.
  const savedMark = <SavedMark state={mark} />;
  return (
    <div
      role="group"
      aria-label={label}
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "8px 16px",
        marginTop: 10,
      }}
    >
      <span style={{ fontSize: 12, fontWeight: 600, minWidth: 90 }}>
        {label}
      </span>
      {isMobile && savedMark}
      {children}
      {!isMobile && savedMark}
    </div>
  );
}

function Radios<T extends VoiceOutput>({
  name,
  options,
  cents,
  value,
  onChange,
}: {
  name: string;
  options: readonly T[];
  // What a minute costs; an engine not named here is free.
  cents: Partial<Record<VoiceOutput, number>>;
  // No radio is checked for a stored value that is no longer a choice.
  value: VoiceOutput;
  onChange: (value: T) => void;
}) {
  const { t, language } = useI18n();
  const priceOf = (engine: VoiceOutput) => {
    const price = cents[engine];
    return price === undefined
      ? t("integrations.voice.free")
      : t("integrations.voice.price", { cents: formatNumber(language, price) });
  };
  const labelOf = (engine: VoiceOutput) => t(VOICE_ENGINE_LABEL[engine]);
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "4px 14px" }}>
      {options.map((option) => (
        <label
          key={option}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 12.5,
            cursor: "pointer",
          }}
        >
          <input
            type="radio"
            name={name}
            value={option}
            checked={value === option}
            onChange={() => onChange(option)}
          />
          {labelOf(option)}
          <span data-voice-price={option} style={hintText}>
            {priceOf(option)}
          </span>
        </label>
      ))}
    </span>
  );
}
