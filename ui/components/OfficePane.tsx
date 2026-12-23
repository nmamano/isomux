import { useState, useEffect, useId, useLayoutEffect, useRef } from "react";
import { useAppState } from "../store.tsx";
import { apiFetch, ApiError } from "../api.ts";
import { useMemoryEditor } from "../hooks/useMemoryEditor.ts";
import type {
  InstructionsReq,
  InstructionsRes,
  OfficeSettingsReq,
  OfficeSettingsRes,
} from "../../shared/contract-shapes.ts";
import { dialogInput } from "./dialog-styles.ts";
import { ExpandableTextarea } from "./ExpandableTextarea.tsx";
import { OfficeSettingSwitch } from "./OfficeSettingSwitch.tsx";
import { ProcessIsolationSwitch } from "./ProcessIsolationSwitch.tsx";
import { useI18n } from "../i18n.tsx";
import { caretToEnd } from "../textarea-caret.ts";
import { useUnsavedChangesPrompt } from "./UnsavedChangesPrompt.tsx";
import {
  SettingsSaveFooter,
  type SettingsItemView,
} from "./SettingsItemPage.tsx";
import {
  OFFICE_FIELD_PART,
  dirtyParts,
  officeParts,
  type OfficeField,
  type OfficePart,
} from "../settings-parts.ts";

type ValidationStatus = { kind: "idle" } | { kind: "error"; message: string };

// The office's own settings, as parts of one form (ui/settings-parts.ts): the
// name, the instructions and memory, and the switches for its agents. Moving
// between the parts keeps the form mounted, and the one Save writes every
// part. Settings draws the parts as rows of the Office group.
export function OfficePane({
  part,
  onPart,
  closeRef,
  children,
}: {
  part: OfficePart;
  onPart: (part: OfficePart) => void;
  closeRef?: React.MutableRefObject<((after?: () => void) => void) | null>;
  children: (view: SettingsItemView<OfficePart>) => React.ReactNode;
}) {
  const { office, sessionContext } = useAppState();
  const { t } = useI18n();
  // Members can open these parts but can't edit them. Read-only state grays
  // inputs and hides the Save button; the server also rejects the save from
  // non-owner sessions (office.setSettings is gated by the officeOwner guard).
  const isOwner = sessionContext?.role === "owner";
  const readOnly = !isOwner;
  const [text, setText] = useState(office.prompt ?? "");
  const [name, setName] = useState(office.name ?? "");
  // Office memory is edited via the unified /api/memory verbs (load + version-
  // guarded save). Disabled until the load resolves; saved separately from the
  // office settings PUT.
  const mem = useMemoryEditor("office", null, !readOnly);
  // The name and the instructions are two version-guarded routes (optimistic
  // concurrency, mirroring the memory editor): GET each on open (owner-only
  // GETs, so skip for read-only members - they never save), send each version
  // back on save; a 409 means another writer saved since. Each token stays
  // coupled to the BYTES read with it: the name hydrates from the settings GET,
  // the text from the instructions GET; never pair store-snapshot fields with
  // a GET's version, or a fresher server value gets silently blessed over.
  // Until both loads resolve the fields are read-only and Save stays
  // disabled; the store values paint first purely as placeholders.
  const [settingsVersion, setSettingsVersion] = useState<string | null>(null);
  const [instructionsVersion, setInstructionsVersion] = useState<string | null>(
    null,
  );
  const [status, setStatus] = useState<ValidationStatus>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  // What the fields held when they last agreed with the server. Dirtiness is
  // measured against THIS, not the store snapshot: the prompt and name hydrate
  // from the version-guarded GET and can legitimately differ from the store's
  // copy, so comparing against the store makes an untouched pane look dirty.
  // A read-only member never loads, so settingsLoaded gates the whole thing
  // and their pane can never be dirty.
  const [baselineName, setBaselineName] = useState("");
  // The switches that save at once (OfficeSettingSwitch), from the same
  // settings reads as the version.
  const [switches, setSwitches] = useState<Pick<
    OfficeSettingsRes,
    | "processIsolation"
    | "processIsolationStatus"
    | "claudeIsomuxLabel"
    | "limitResume"
  > | null>(null);
  const [baselinePrompt, setBaselinePrompt] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const nameId = useId();
  const settingsLoaded = settingsVersion != null && instructionsVersion != null;

  useEffect(() => {
    if (readOnly) return;
    let cancelled = false;
    Promise.all([
      apiFetch<OfficeSettingsRes>("GET", "/api/office/settings"),
      apiFetch<InstructionsRes>("GET", "/api/office/instructions"),
    ])
      .then(([settings, instructions]) => {
        if (cancelled) return;
        setText(instructions.instructions ?? "");
        setName(settings.name ?? "");
        setBaselinePrompt(instructions.instructions ?? "");
        setBaselineName(settings.name ?? "");
        setSettingsVersion(settings.version);
        setSwitches(settings);
        setInstructionsVersion(instructions.version);
      })
      .catch(() => {
        // Leave the versions null -> fields stay read-only, Save stays
        // disabled (no way to write safely).
      });
    return () => {
      cancelled = true;
    };
  }, [readOnly]);

  // A switch's own write moves the settings version: take the new one, so
  // the next Save is not refused for it. A name that changed since the
  // pane's read is another writer's: keep the old version, so Save still
  // meets that conflict.
  const onSwitchSaved = (next: OfficeSettingsRes) => {
    setSwitches(next);
    if ((next.name ?? "") === baselineName) setSettingsVersion(next.version);
  };
  const onSwitchConflict = () =>
    setStatus({ kind: "error", message: t("settings.office.conflict") });

  const refuse = (message: string, field: OfficeField | null) => {
    setStatus({ kind: "error", message });
    if (field !== null) onPart(OFFICE_FIELD_PART[field]);
  };

  async function handleSave() {
    // The name (settings PUT), the instructions (instructions PUT) and the
    // memory REPLACE are separate calls, each sent only when its field
    // changed. A failure surfaces server.message in the shared status slot and
    // keeps the reader on the pane; what saved before it stays saved, and the
    // rest stays dirty.
    if (settingsVersion == null || instructionsVersion == null) return;
    setSaving(true);
    setStatus({ kind: "idle" });
    // The name write moves the settings version and answers no body, so the
    // version is re-read after it lands - also when a later step fails, or the
    // next Save would blame a phantom concurrent writer. Its own try/catch,
    // because a failed re-read is not a failed save.
    let wroteName = false;
    // The field the write in flight carries: a refusal opens its part.
    let writing: OfficeField | null = null;
    const refreshSettingsVersion = async () => {
      try {
        const next = await apiFetch<OfficeSettingsRes>(
          "GET",
          "/api/office/settings",
        );
        setName(next.name ?? "");
        setBaselineName(next.name ?? "");
        setSettingsVersion(next.version);
        setSwitches(next);
      } catch {
        // No safe token to write with: null disables Save rather than leaving
        // it unsafe, matching the failed-hydration path above. The save that
        // already landed still counts.
        setSettingsVersion(null);
        setStatus({
          kind: "error",
          message: t("settings.office.reloadFailed"),
        });
      }
    };
    try {
      if (name !== baselineName) {
        writing = "name";
        const body: OfficeSettingsReq = {
          name: name.trim() || null,
          version: settingsVersion,
        };
        await apiFetch<void>("PUT", "/api/office/settings", body);
        wroteName = true;
        setBaselineName(name);
      }
      if (text !== baselinePrompt) {
        writing = "prompt";
        const body: InstructionsReq = {
          instructions: text.trim() ? text : null,
          version: instructionsVersion,
        };
        // The answer is the stored text and its version, so a value the
        // server normalized (an all-whitespace text stored as null) cannot
        // leave the field and the baseline disagreeing.
        const saved = await apiFetch<InstructionsRes>(
          "PUT",
          "/api/office/instructions",
          body,
        );
        setText(saved.instructions ?? "");
        setBaselinePrompt(saved.instructions ?? "");
        setInstructionsVersion(saved.version);
      }
      // Before anything that can fail and return: a memory conflict must not
      // leave the settings token spent.
      if (wroteName) await refreshSettingsVersion();
      setSavedAt(Date.now());
      const m = await mem.save();
      if (!m.ok) {
        refuse(m.message, "memory");
        return;
      }
    } catch (e) {
      if (wroteName) await refreshSettingsVersion();
      refuse(
        e instanceof ApiError && e.code === "version_conflict"
          ? t("settings.office.conflict")
          : e instanceof ApiError
            ? e.message
            : t("common.saveFailed"),
        writing,
      );
    } finally {
      setSaving(false);
    }
  }

  // The instructions take the focus when their part opens, with the cursor at
  // the end. Not in read-only mode: a member can't edit them.
  const instructionsOpen = part === "instructions";
  useEffect(() => {
    if (readOnly || !instructionsOpen) return;
    const ta = textareaRef.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  }, [readOnly, instructionsOpen]);

  // The field takes the focus before its text loads. When the text arrives,
  // put the caret at its end and show it, once, and only if the member did
  // not move to another field. The dependency is the loaded flag, not the
  // versions: a save moves the versions, and must not move the caret.
  const caretPlaced = useRef(false);
  useLayoutEffect(() => {
    if (readOnly || !settingsLoaded || caretPlaced.current) return;
    caretPlaced.current = true;
    const ta = textareaRef.current;
    if (ta && document.activeElement === ta) caretToEnd(ta);
  }, [readOnly, settingsLoaded]);

  // Mirror the unsaved-changes guard into the page's ref every render, so the
  // captured closure sees fresh field state - the no-deps pattern
  // UserEditPanel, DevicePane and RoomPane use. Name, prompt and memory are
  // all dirty-capable. A read-only member never loads, so dirty is false for
  // them and they are never asked about discarding anything.
  const dirtyFields: OfficeField[] = [];
  if (settingsLoaded && name !== baselineName) dirtyFields.push("name");
  if (settingsLoaded && text !== baselinePrompt) dirtyFields.push("prompt");
  if (mem.dirty) dirtyFields.push("memory");
  const dirty = dirtyFields.length > 0;
  const revert = () => {
    setName(baselineName);
    setText(baselinePrompt);
    mem.reset();
    setStatus({ kind: "idle" });
  };
  const discardPrompt = useUnsavedChangesPrompt(dirty, {
    closeRef,
    onDiscard: revert,
  });

  const ids = officeParts({ viewerIsOwner: isOwner });
  const open = ids.includes(part) ? part : "general";
  const labels: Record<OfficePart, string> = {
    general: t("settings.part.general"),
    instructions: t("common.instructionsAndMemory"),
    agents: t("settings.part.agents"),
  };
  const dirtySet = dirtyParts(OFFICE_FIELD_PART, dirtyFields);
  const heading = (
    <>
      <h4 className="agent-settings-group-title">{labels[open]}</h4>
      {readOnly && <p style={viewOnlyStyle}>{t("settings.office.viewOnly")}</p>}
    </>
  );

  const bodies: Record<OfficePart, React.ReactNode> = {
    general: (
      <>
        {heading}
        <label htmlFor={nameId} style={fieldLabel}>
          {t("common.name")}{" "}
          <span style={fieldHint}>{t("settings.office.nameHint")}</span>
        </label>
        <input
          id={nameId}
          data-office-name=""
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("settings.office.namePlaceholder")}
          maxLength={60}
          readOnly={readOnly || !settingsLoaded}
          style={readOnly || !settingsLoaded ? readOnlyInputStyle : inputStyle}
        />
      </>
    ),
    instructions: (
      <>
        {heading}
        <label style={fieldLabel}>
          {t("common.instructions")}{" "}
          <span style={fieldHint}>{t("settings.office.rulesHint")}</span>
        </label>
        <ExpandableTextarea
          textareaRef={textareaRef}
          title={t("settings.office.rulesTitle")}
          hint={t("settings.office.rulesExpandedHint")}
          value={text}
          onChange={setText}
          placeholder={t("settings.office.rulesPlaceholder")}
          rows={8}
          readOnly={readOnly || !settingsLoaded}
          style={{
            ...(readOnly || !settingsLoaded ? readOnlyInputStyle : inputStyle),
            resize: "vertical",
          }}
          recordingPrivate="office:instructions"
        />
        <p style={noteStyle}>{t("common.restartOrNewConversation")}</p>

        {!readOnly && (
          <>
            <label style={{ ...fieldLabel, marginTop: 14 }}>
              {t("common.memory")}{" "}
              <span style={fieldHint}>
                {t("settings.office.memoryHint", {
                  size: mem.loaded ? mem.size : "…",
                  cap: mem.cap ?? "…",
                })}
              </span>
            </label>
            <ExpandableTextarea
              title={t("settings.office.memoryTitle")}
              hint={t("common.memoryEditorHint")}
              status={t("common.memorySize", {
                size: mem.loaded ? mem.size : "…",
                cap: mem.cap ?? "…",
              })}
              value={mem.memory}
              onChange={mem.setMemory}
              placeholder={
                mem.loaded
                  ? t("settings.office.memoryPlaceholder")
                  : t("common.loadingMemory")
              }
              recordingPrivate="office:memory"
              rows={6}
              readOnly={!mem.loaded}
              style={{
                ...(mem.loaded ? inputStyle : readOnlyInputStyle),
                resize: "vertical",
              }}
            />
            <p style={noteStyle}>{t("common.memoryEditorHint")}</p>
          </>
        )}
      </>
    ),
    // Each switch saves at once.
    agents: (
      <>
        {heading}
        <ProcessIsolationSwitch
          settings={switches}
          version={settingsVersion}
          onSaved={onSwitchSaved}
          onConflict={onSwitchConflict}
        />
        <OfficeSettingSwitch
          field="claudeIsomuxLabel"
          checked={switches ? switches.claudeIsomuxLabel : null}
          version={settingsVersion}
          label={t("settings.office.claudeIsomuxLabel")}
          hint={t("settings.office.claudeIsomuxLabelHint")}
          onSaved={onSwitchSaved}
          onConflict={onSwitchConflict}
        />
        <OfficeSettingSwitch
          field="limitResume"
          checked={switches ? switches.limitResume : null}
          version={settingsVersion}
          label={t("settings.office.limitResume")}
          hint={t("settings.office.limitResumeHint")}
          onSaved={onSwitchSaved}
          onConflict={onSwitchConflict}
        />
      </>
    ),
  };

  return children({
    parts: ids.map((id) => ({
      id,
      label: labels[id],
      dirty: dirtySet.has(id),
    })),
    part: open,
    subtitle: null,
    body: bodies[open],
    // A member reads the office settings and saves nothing.
    footer: !readOnly && (
      <SettingsSaveFooter
        error={status.kind === "error" ? status.message : null}
        prompt={discardPrompt}
        dirty={dirty}
        saving={saving}
        saved={savedAt !== null}
        canSave={settingsLoaded}
        onCancel={revert}
        onSave={() => void handleSave()}
      />
    ),
    prompt: discardPrompt,
    busy: saving,
  });
}

const fieldLabel: React.CSSProperties = {
  display: "block",
  fontSize: 11,
  fontWeight: 600,
  color: "var(--text-muted)",
  marginBottom: 5,
};
const fieldHint: React.CSSProperties = {
  fontWeight: 400,
  color: "var(--text-ghost)",
};
const noteStyle: React.CSSProperties = {
  fontSize: 10,
  color: "var(--text-ghost)",
  margin: "3px 0 0",
};
const viewOnlyStyle: React.CSSProperties = {
  fontSize: 11,
  color: "var(--text-ghost)",
  margin: "0 0 14px",
  padding: "8px 10px",
  background: "var(--bg-input)",
  border: "1px solid var(--border-subtle)",
  borderRadius: 6,
  lineHeight: 1.4,
};
const inputStyle: React.CSSProperties = dialogInput;
// Visually-distinct read-only variant: the floor text colour matches the
// "view only" framing for member sessions opening the office settings.
const readOnlyInputStyle: React.CSSProperties = {
  ...dialogInput,
  color: "var(--text-hint)",
  background: "var(--bg-input)",
  cursor: "default",
};
