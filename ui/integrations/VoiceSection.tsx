// The Voice tab of Integrations (tasks 4481e64b, 29f0c0b1): what the member's
// mic and read aloud use, saved on each change, what each engine costs, whether
// calls are ready, and which variable holds the key of each engine in use. The status names the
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
  VOICE_CENTS_PER_MINUTE,
  VOICE_INPUTS,
  VOICE_KEY_NAMES,
  VOICE_NAMES,
  VOICE_OUTPUTS,
  VOICE_PROVIDERS,
  savedVoiceName,
  voiceKeySourceUsable,
  voiceNameFor,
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

// Who carries a call: one engine, so the Calls row shows it with no choice.
const CALL_PROVIDER = "google" satisfies VoiceProvider;

type Prefs = {
  voiceInput: VoiceInput;
  voiceOutput: VoiceOutput;
  voiceName: VoiceName;
};

// onVariables switches the page to the Variables tab; without it the link
// opens that tab's address. `target` is whose choices: the viewer's own (the
// default) or, for an owner, another member's; onGone runs when that member
// is no longer in the office. `forCalls` marks the Calls row, for a member who
// came from a chat's phone button.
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
  const { t, rich } = useI18n();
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
    voiceName: savedVoiceName(record ?? {}),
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
  // The providers in use, each once.
  const engines = VOICE_PROVIDERS.filter(
    (provider) =>
      prefs.voiceInput === provider || prefs.voiceOutput === provider,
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
  const keyRow = (provider: VoiceProvider, marginTop: number) =>
    status === "unknown" && !variablesShown ? null : (
      <p
        key={provider}
        data-key-engine={provider}
        data-key-source={
          typeof status === "string"
            ? undefined
            : (status.keys[provider]?.source ?? "none")
        }
        // At phone width the line takes two rows once the status is there:
        // their height is kept from the start, with the link on the second
        // one, so nothing moves.
        style={{
          ...hintText,
          margin: `${marginTop}px 0 0`,
          minHeight: isMobile ? "2.9em" : undefined,
        }}
      >
        {keyLine(provider)}
        {variablesShown && (
          <>
            {isMobile && status === "loading" ? <br /> : " "}
            <a
              href="/integrations/variables"
              onClick={(e) => {
                if (!onVariables) return;
                e.preventDefault();
                onVariables();
              }}
              style={{
                color: "var(--accent-text)",
                whiteSpace: "nowrap",
              }}
            >
              {t("voice.openVariables")}
            </a>
          </>
        )}
      </p>
    );
  const googleFree = (
    <p data-voice-note="google-free" style={{ ...hintText, margin: "4px 0 0" }}>
      {t("integrations.voice.googleFree")}
    </p>
  );
  // The call route refuses a pack that gives voice below write.
  const callsShown = !!member || canUse(self, "voice", "write");
  // A call needs a usable key, whatever the other rows use.
  const calls =
    typeof status === "string"
      ? status
      : voiceKeySourceUsable(status.keys[CALL_PROVIDER]?.source ?? null)
        ? "ready"
        : "key";
  // Another member's choices show once read, so nothing is set on a guess.
  const loading = !!member && !theirs;
  // The engine whose voices the select lists.
  const speaker = prefs.voiceOutput === "browser" ? null : prefs.voiceOutput;
  // It keeps its place on Browser, so a pick moves nothing.
  const voiceList = (
    <label
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        visibility: speaker ? undefined : "hidden",
      }}
    >
      {!isMobile && (
        <span style={hintText}>{t("integrations.voice.voiceName")}</span>
      )}
      <select
        name={speaker ? "voiceName" : undefined}
        aria-label={t("integrations.voice.voiceName")}
        disabled={!speaker}
        value={speaker ? voiceNameFor(speaker, prefs.voiceName) : ""}
        onChange={(e) => save({ voiceName: e.target.value as VoiceName })}
        // One width for the names of every engine.
        style={{ ...input, width: 130, padding: "4px 8px" }}
      >
        {speaker ? (
          VOICE_NAMES[speaker].map((voice) => (
            <option key={voice} value={voice}>
              {voice}
            </option>
          ))
        ) : (
          <option value="">-</option>
        )}
      </select>
    </label>
  );
  // The phone button's door: its row is the last one, so it can be off a
  // phone's screen.
  const callsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (forCalls) callsRef.current?.scrollIntoView({ block: "nearest" });
  }, [forCalls]);

  return (
    <section data-integrations-card="voice" inert={loading} aria-busy={loading}>
      <Row label={t("integrations.voice.mic")} mark={micMark.state}>
        <Radios
          name="voiceInput"
          options={VOICE_INPUTS}
          cents={VOICE_CENTS_PER_MINUTE.mic}
          value={prefs.voiceInput}
          onChange={(voiceInput) => save({ voiceInput })}
        />
      </Row>
      <MicNote recorded={prefs.voiceInput !== "browser"} />
      <Row
        label={t("integrations.voice.readAloud")}
        mark={readAloudMark.state}
        aside={voiceList}
      >
        <Radios
          name="voiceOutput"
          options={VOICE_OUTPUTS}
          cents={VOICE_CENTS_PER_MINUTE.readAloud}
          value={prefs.voiceOutput}
          onChange={(voiceOutput) => save({ voiceOutput })}
        />
      </Row>
      {callsShown && (
        <div
          ref={callsRef}
          data-voice-calls={calls}
          data-voice-marked={forCalls ? "" : undefined}
          style={{
            // The mark draws around the row, and moves nothing.
            margin: "8px -10px 0",
            padding: "4px 10px 8px",
            borderRadius: 8,
            ...(forCalls && {
              background: "var(--accent-bg)",
              boxShadow: "0 0 0 1px var(--accent)",
            }),
          }}
        >
          <Row label={t("integrations.voice.callsRow")}>
            <span style={{ fontSize: 12.5 }}>
              {t(VOICE_ENGINE_LABEL[CALL_PROVIDER])}{" "}
              <Price
                engine={CALL_PROVIDER}
                cents={VOICE_CENTS_PER_MINUTE.call[CALL_PROVIDER]}
              />
            </span>
            {calls === "loading" && <LoadingDots />}
            {calls === "ready" && (
              <span style={{ fontSize: 12.5, color: "var(--green-text)" }}>
                {t("integrations.voice.callsReady")}
              </span>
            )}
          </Row>
          {keyRow(CALL_PROVIDER, 4)}
          {googleFree}
        </div>
      )}
      {engines
        .filter((provider) => !(callsShown && provider === CALL_PROVIDER))
        .map((provider) => keyRow(provider, 14))}
      {!callsShown && engines.includes("google") && googleFree}
      {prefs.voiceOutput === "google" && (
        <p
          data-voice-note="google-limit"
          style={{ ...hintText, margin: "6px 0 0" }}
        >
          {t("integrations.voice.googleLimit")}
        </p>
      )}
      {engines.length > 0 && (
        <p data-voice-note="where" style={{ ...hintText, margin: "6px 0 0" }}>
          {member
            ? rich("integrations.voice.whereTheirs", { member: memberName })
            : t("integrations.voice.where")}
        </p>
      )}
    </section>
  );
}

// What the member's mic does, for the picked choice only. Both texts take the
// same place, so a pick moves nothing under it.
function MicNote({ recorded }: { recorded: boolean }) {
  const { t } = useI18n();
  const note = (name: string, shown: boolean, text: string) => (
    <p
      data-voice-note={name}
      aria-hidden={!shown}
      style={{
        ...hintText,
        margin: "6px 0 0",
        gridArea: "1 / 1",
        visibility: shown ? undefined : "hidden",
      }}
    >
      {text}
    </p>
  );
  return (
    <div style={{ display: "grid" }}>
      {note("mic-browser", !recorded, t("integrations.voice.micBrowser"))}
      {note("mic-recorded", recorded, t("integrations.voice.micRecorded"))}
    </div>
  );
}

// What a minute costs; no cents means free.
function Price({ engine, cents }: { engine: VoiceOutput; cents?: number }) {
  const { t, language } = useI18n();
  return (
    <span data-voice-price={engine} style={hintText}>
      {cents === undefined
        ? t("integrations.voice.free")
        : t("integrations.voice.price", {
            cents: formatNumber(language, cents),
          })}
    </span>
  );
}

function Row({
  label,
  mark,
  aside,
  children,
}: {
  label: string;
  // Absent for a row with nothing to save.
  mark?: SavedMarkState;
  // A second control: after the choices, or beside the label on a phone.
  aside?: ReactNode;
  children: ReactNode;
}) {
  const { isMobile } = useAppState();
  // At phone width the choices take their own rows, and the mark's kept space
  // under them would be an empty one.
  const savedMark = mark && <SavedMark state={mark} />;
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
      {isMobile && aside}
      {children}
      {!isMobile && aside}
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
  value: T;
  onChange: (value: T) => void;
}) {
  const { t } = useI18n();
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
          <Price engine={option} cents={cents[option]} />
        </label>
      ))}
    </span>
  );
}
