// The Voice tab of Integrations (tasks 4481e64b, 29f0c0b1): what the member's
// mic and read aloud use, saved on each change, what each engine costs, whether
// calls are ready, and which variable holds the key of each engine in use. The status names the
// variable and its source, never a value. On another member's card (an owner,
// task 7a3b4114) it reads and saves that member's choices on their route. On
// the Office-wide tab (task d1333d7b) it is the default for the members who
// have not picked, from the office's keys; a member sees it, disabled. The
// notes for both tabs stand under them (VoiceTabsCard.tsx).

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { apiFetch } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useBuiltInRecognizer } from "../hooks/useBuiltInRecognizer.ts";
import { useSpeechLocale } from "../hooks/useSpeechLocale.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { canUse } from "../hooks/useCan.ts";
import type {
  MemberVoiceReq,
  MemberVoiceRes,
  OfficeVoiceRes,
  PreferencesReq,
} from "../../shared/contract-shapes.ts";
import type { VoiceRow } from "../../shared/office-links.ts";
import type { EnvVariableSource } from "../../shared/types.ts";
import {
  VOICE_CENTS_PER_MINUTE,
  VOICE_INPUTS,
  VOICE_KEY_NAMES,
  VOICE_NAMES,
  VOICE_OUTPUTS,
  VOICE_PROVIDERS,
  changedVoice,
  resolveVoice,
  voiceKeySourceUsable,
  voiceNameFor,
  type ResolvedVoice,
  type VoiceChoice,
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
import { errorText, hintText, input } from "./kit.tsx";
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

// What the card's member picked, or the office's default; null for none.
type Picks = { [K in keyof ResolvedVoice]: ResolvedVoice[K] | null };

const picksOf = (choice: VoiceChoice | null): Picks => ({
  voiceInput: choice?.voiceInput ?? null,
  voiceOutput: choice?.voiceOutput ?? null,
  voiceName: choice?.voiceName ?? null,
});

// The radio that follows the office default, beside the engines.
const FOLLOW = "office";

// The engines in use on a card.
export type VoiceUse = Pick<ResolvedVoice, "voiceInput" | "voiceOutput">;

// onVariables switches the page to the Variables tab; without it the link
// opens that tab's address. `target` is whose choices: the viewer's own (the
// default), the office's default or, for an owner, another member's; onGone
// runs when that member is no longer in the office. `voiceRow` is the row to
// mark, for a member who came from a chat's phone or mic button. onUse gets the engines
// in use, or null when the card shows none; pass a stable one.
export function VoiceSection({
  onVariables,
  target,
  onGone,
  voiceRow,
  onUse,
}: {
  onVariables?: () => void;
  target?: Target;
  onGone?: () => void;
  voiceRow?: VoiceRow;
  onUse?: (use: VoiceUse | null) => void;
} = {}) {
  const { t, rich } = useI18n();
  const { isMobile, sessionContext } = useAppState();
  const self = useSelfUser();
  const recognizer = useBuiltInRecognizer(useSpeechLocale());
  const member = target?.kind === "member" ? target : null;
  const forOffice = target?.kind === "office";
  const path =
    target && target.kind !== "self" ? `${basePath(target)}/voice` : null;
  // Another member's picks, or the office's default, read from their route.
  const [theirs, setTheirs] = useState<{
    picks: Picks;
    office?: VoiceChoice;
  } | null>(null);
  // The office default that applies to the viewer: live, since an owner's
  // change arrives over the socket. Until a route answers, its card draws this
  // one, disabled, so the answer seldom moves anything.
  const known = sessionContext?.officeVoice;
  const saved = !path
    ? picksOf(self)
    : theirs
      ? theirs.picks
      : picksOf((forOffice && known) || null);
  // The one that applies to the card's member.
  const office = forOffice ? undefined : theirs ? theirs.office : known;
  // A change shows at once; the self record catches up over the socket.
  const [pending, setPending] = useState<Partial<Picks>>({});
  const picks: Picks = { ...saved, ...pending };
  // What is in use.
  const prefs = resolveVoice(changedVoice({}, picks), office);
  // Each row's mark shows the result of that row's latest write.
  const micMark = useSavedMark();
  const readAloudMark = useSavedMark();
  // Writes are not serialized: a result that settles after a later write
  // must not undo it. Numbered per row (the mark) and per key (the choice).
  const writes = useRef<{
    count: number;
    row: Record<"mic" | "readAloud", number>;
    key: Partial<Record<keyof Picks, number>>;
  }>({ count: 0, row: { mic: 0, readAloud: 0 }, key: {} });
  // When the self record changes (this save landing, or a change from
  // another device), the keys it changed leave pending, so it shows here.
  const [seen, setSeen] = useState(saved);
  const changedKeys = (Object.keys(saved) as (keyof Picks)[]).filter(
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
  // A route that gave no answer: the card has nothing to show or to set.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let live = true;
    if (path) {
      apiFetch<MemberVoiceRes | OfficeVoiceRes>("GET", path)
        .then((res) => {
          if (!live) return;
          // An older server has no `picked`.
          const picked = "picked" in res ? res.picked : undefined;
          setTheirs({
            picks: picked ?? {
              voiceInput: res.voiceInput,
              voiceOutput: res.voiceOutput,
              voiceName: res.voiceName,
            },
            office: "office" in res ? res.office : undefined,
          });
          setStatus(res.keys ? { keys: res.keys } : "unknown");
        })
        .catch((caught) => {
          if (!live) return;
          if (member && isGone(caught, member)) onGone?.();
          else setLoadFailed(true);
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
    // The route is the whole input; onGone and member follow it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  function save(change: Partial<Picks>) {
    const row = "voiceInput" in change ? "mic" : "readAloud";
    const mark = row === "mic" ? micMark : readAloudMark;
    const keys = Object.keys(change) as (keyof Picks)[];
    const id = ++writes.current.count;
    writes.current.row[row] = id;
    for (const key of keys) writes.current.key[key] = id;
    setPending((prev) => ({ ...prev, ...change }));
    mark.clear();
    const write = path
      ? apiFetch("PATCH", path, change satisfies MemberVoiceReq).then(() => {
          // No socket event carries another member's record, or the office's
          // default itself, to this card: the saved choice is what this card
          // just sent.
          setTheirs(
            (prev) => prev && { ...prev, picks: { ...prev.picks, ...change } },
          );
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

  const readOnly = forOffice && self?.role !== "owner";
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
    if (forOffice)
      return rich(
        readOnly
          ? "voice.keyMissing.askOwner"
          : "integrations.voice.key.noneOffice",
        { name, engine },
      );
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
  const keyRow = (provider: VoiceProvider, marginTop: number) => {
    if (status === "unknown" && !variablesShown) return null;
    const line = (
      <p
        key={provider}
        data-key-engine={provider}
        data-key-source={
          typeof status === "string"
            ? undefined
            : (status.keys[provider]?.source ?? "none")
        }
        style={{
          ...hintText,
          ...(forOffice
            ? {
                margin: 0,
                gridArea: "1 / 1",
                display: "flex",
                flexDirection: "column",
              }
            : {
                margin: `${marginTop}px 0 0`,
                // At phone width the line takes two rows once the status is
                // there: their height is kept from the start, with the link
                // on the second one, so nothing moves.
                minHeight: isMobile ? "2.9em" : undefined,
              }),
        }}
      >
        {forOffice ? (
          <span style={{ flex: 1 }}>{keyLine(provider)}</span>
        ) : (
          keyLine(provider)
        )}
        {variablesShown && (
          <>
            {!forOffice && (isMobile && status === "loading" ? <br /> : " ")}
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
                alignSelf: "flex-start",
              }}
            >
              {t("voice.openVariables")}
            </a>
          </>
        )}
      </p>
    );
    if (!forOffice) return line;
    // The office's longest sentence lies unseen in the line's cell, with the
    // link under it, so the answer moves nothing at any width.
    return (
      <div
        key={provider}
        style={{ display: "grid", margin: `${marginTop}px 0 0` }}
      >
        {line}
        <p
          aria-hidden
          style={{
            ...hintText,
            margin: 0,
            gridArea: "1 / 1",
            visibility: "hidden",
          }}
        >
          {rich("integrations.voice.key.noneOffice", {
            name: <Data>{VOICE_KEY_NAMES[provider][0]}</Data>,
            engine: t(VOICE_ENGINE_LABEL[provider]),
          })}
          {variablesShown && (
            <>
              <br />
              {t("voice.openVariables")}
            </>
          )}
        </p>
      </div>
    );
  };
  // The call route refuses a pack that gives voice below write.
  const callsShown = path !== null || canUse(self, "voice", "write");
  // A call needs a usable key, whatever the other rows use.
  const calls =
    typeof status === "string"
      ? status
      : voiceKeySourceUsable(status.keys[CALL_PROVIDER]?.source ?? null)
        ? "ready"
        : "key";
  // What a route holds shows once read, so nothing is set on a guess.
  const loading = path !== null && !theirs;
  const disabled = loading || readOnly;
  // Each card's radios are a group of their own.
  const nameOf = (key: keyof Picks) =>
    forOffice ? `officeV${key.slice(1)}` : key;
  // The engine whose voices the select lists.
  const speaker = prefs.voiceOutput === "browser" ? null : prefs.voiceOutput;
  // A member who follows the office gets its voice too: they pick an engine
  // before a voice.
  const followsVoice = !picks.voiceOutput && !!office?.voiceOutput;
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
        name={speaker ? nameOf("voiceName") : undefined}
        aria-label={t("integrations.voice.voiceName")}
        disabled={!speaker || followsVoice || disabled}
        value={
          speaker
            ? voiceNameFor(
                speaker,
                picks.voiceName ?? undefined,
                office?.voiceName,
              )
            : ""
        }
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
  // Before the paint, so the notes under the card come with it.
  const { voiceInput, voiceOutput } = prefs;
  useLayoutEffect(() => {
    if (!onUse || loadFailed) return;
    onUse({ voiceInput, voiceOutput });
    return () => onUse(null);
  }, [onUse, loadFailed, voiceInput, voiceOutput]);
  // The door from a chat: the row can be off the screen. Centered, it stays in
  // view when a line above it wraps on load. The mark itself is
  // [data-voice-marked] in ui/styles.ts.
  const markedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (voiceRow) markedRef.current?.scrollIntoView({ block: "center" });
  }, [voiceRow]);

  const cardId = forOffice ? "office-voice" : "voice";
  if (loadFailed)
    return (
      <section data-integrations-card={cardId}>
        <p role="alert" style={errorText}>
          {t("integrations.voice.loadFailed")}
        </p>
      </section>
    );
  return (
    <section
      data-integrations-card={cardId}
      inert={loading}
      aria-busy={loading}
    >
      <div
        ref={voiceRow === "mic" ? markedRef : undefined}
        data-voice-mic=""
        data-voice-marked={voiceRow === "mic" ? "" : undefined}
      >
        <Row label={t("integrations.voice.mic")} mark={micMark.state}>
          <Radios
            name={nameOf("voiceInput")}
            options={VOICE_INPUTS}
            cents={VOICE_CENTS_PER_MINUTE.mic}
            disabled={readOnly}
            loading={loading}
            office={office?.voiceInput}
            value={picks.voiceInput}
            onChange={(voiceInput) => save({ voiceInput })}
          />
        </Row>
        {!forOffice && (
          <MicNote
            recorded={prefs.voiceInput !== "browser"}
            // Of another member's devices, this one says nothing.
            missing={path === null && !recognizer}
          />
        )}
      </div>
      <Row
        label={t("integrations.voice.readAloud")}
        mark={readAloudMark.state}
        aside={voiceList}
      >
        <Radios
          name={nameOf("voiceOutput")}
          options={VOICE_OUTPUTS}
          cents={VOICE_CENTS_PER_MINUTE.readAloud}
          disabled={readOnly}
          loading={loading}
          office={office?.voiceOutput}
          value={picks.voiceOutput}
          onChange={(voiceOutput) =>
            // Back to the office default: its voice comes with its engine.
            save(
              voiceOutput ? { voiceOutput } : { voiceOutput, voiceName: null },
            )
          }
        />
      </Row>
      {callsShown && (
        <div
          ref={voiceRow === "calls" ? markedRef : undefined}
          data-voice-calls={calls}
          data-voice-marked={voiceRow === "calls" ? "" : undefined}
          style={{
            margin: "8px -10px 0",
            padding: "4px 10px 8px",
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
        </div>
      )}
      {engines
        .filter((provider) => !(callsShown && provider === CALL_PROVIDER))
        .map((provider) => keyRow(provider, 14))}
    </section>
  );
}

// What the member's mic does, for the picked choice only. Both texts take the
// same place, so a pick moves nothing under it. `missing`: the browser has no
// recognizer on this device.
function MicNote({
  recorded,
  missing,
}: {
  recorded: boolean;
  missing: boolean;
}) {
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
      {missing
        ? note(
            "mic-browser-missing",
            !recorded,
            t("integrations.voice.micBrowserMissing"),
          )
        : note("mic-browser", !recorded, t("integrations.voice.micBrowser"))}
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
        // The label is on the first line of the choices.
        alignItems: "baseline",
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
  disabled,
  loading,
  office,
  value,
  onChange,
}: {
  name: string;
  options: readonly T[];
  // What a minute costs; an engine not named here is free.
  cents: Partial<Record<VoiceOutput, number>>;
  disabled: boolean;
  loading: boolean;
  // The office default that applies here: one more choice, for no pick.
  office?: T;
  // The pick; null follows the office default, or is the browser.
  value: T | null;
  onChange: (value: T | null) => void;
}) {
  const { t } = useI18n();
  const checked = value ?? (office ? FOLLOW : "browser");
  const off = disabled || loading;
  const radio = (choice: T | typeof FOLLOW, engine: VoiceOutput) => (
    <label
      key={choice}
      style={{
        display: "inline-flex",
        // The row's label lines up with the text, not with the circle.
        alignItems: "baseline",
        gap: 5,
        fontSize: 12.5,
        cursor: off ? "default" : "pointer",
        // A member can still read which choice the office made.
        opacity: loading || (disabled && checked !== choice) ? 0.6 : undefined,
      }}
    >
      <input
        type="radio"
        name={name}
        value={choice}
        checked={checked === choice}
        disabled={off}
        style={{ alignSelf: "center" }}
        onChange={() => onChange(choice === FOLLOW ? null : choice)}
      />
      {choice === FOLLOW
        ? t("integrations.voice.officeDefault", {
            engine: t(VOICE_ENGINE_LABEL[engine]),
          })
        : t(VOICE_ENGINE_LABEL[engine])}
      <Price engine={engine} cents={cents[engine]} />
    </label>
  );
  // The office default has its own line, so the engines are in the same place
  // on every card.
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 6 }}>
      {office && radio(FOLLOW, office)}
      <span
        style={{ display: "inline-flex", flexWrap: "wrap", gap: "4px 14px" }}
      >
        {options.map((option) => radio(option, option))}
      </span>
    </span>
  );
}
