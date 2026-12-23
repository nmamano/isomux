import { RECEPTIONIST_PROFILE_KEY } from "../../shared/receptionist-profile.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  AUTO_HANDOFF_DEFAULT_TOKENS,
  AUTO_HANDOFF_TOKENS_MAX,
  AUTO_HANDOFF_TOKENS_MIN,
} from "../../shared/auto-handoff.ts";
import type {
  AgentBackendType,
  AgentInfo,
  AgentOutfit,
  BackendModelWire,
  CodexSandboxMode,
  EffortLevel,
  KilledAgentSummary,
} from "../../shared/types.ts";
import {
  MODEL_FAMILIES,
  DEFAULT_EFFORT,
  familyPickerLabel,
  CODEX_MODELS,
  claudeFamilySupportsMaxEffort,
  claudeFamilySupportsAutoPermission,
  claudePermissionModeFor,
  familyDisplayLabel,
  NEW_AGENT_PERMISSION_MODE,
  CODEX_DEFAULT_SANDBOX,
  selectSupportedEffort,
} from "../../shared/types.ts";
import {
  roomSlotCount,
  isBackSeat,
  hasBackRoom,
  BACK_ROOM_SEATS,
} from "../../shared/desks.ts";
import { randomOutfit } from "../../shared/outfit-options.ts";
import { OutfitPicker } from "./OutfitPicker.tsx";
import { DialogSelect, FilterChevron } from "./ChevronSelect.tsx";
import { Character } from "../office/Character.tsx";
import { apiFetch, ApiError } from "../api.ts";
import { useMemoryEditor } from "../hooks/useMemoryEditor.ts";
import {
  ExpandableTextarea,
  isExpandedEditorOpen,
} from "./ExpandableTextarea.tsx";
import { useI18n } from "../i18n.tsx";
import { effortLabel } from "../effort-label.ts";
import type {
  MoveAgentReq,
  SpawnReq,
  EditAgentReq,
  SetAgentAccessReq,
  SetManagerReq,
  ReviveReq,
} from "../../shared/contract-shapes.ts";
import { useAppState } from "../store.tsx";
import { getUsername } from "../device-settings.ts";
import {
  dialogCancelBtn,
  dialogChip,
  dialogHint,
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  secondaryBorder,
  secondaryFill,
} from "./dialog-styles.ts";
import { SystemPromptButton } from "./SystemPromptButton.tsx";
import { useUnsavedChangesPrompt } from "./UnsavedChangesPrompt.tsx";
import {
  SettingsSaveFooter,
  type SettingsItemView,
} from "./SettingsItemPage.tsx";
import {
  AGENT_FIELD_PART,
  dirtyParts,
  resolvePart,
  type AgentField,
} from "../settings-parts.ts";
import { AccessSlider, CodexBelowStandardNote } from "./AccessSlider.tsx";
import {
  agentAccessOf,
  belowStandard,
  stopHasFolder,
  CODEX_BELOW_STANDARD_MODELS,
  codexBelowStandardModel,
  engineRunsAccessOnSomeModel,
  FOLDER_NOT_ALLOWED,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import { shortenCwd } from "../cwd-display.ts";
import { noTranslate } from "../no-translate.ts";
import { groupKilledAgentsByRoom } from "../agent-groups.ts";
import {
  AGENT_TEMPLATES,
  blankRestoreValues,
  templateFormValues,
  templateEngineValues,
  type AgentTemplate,
} from "../agent-templates.ts";
import { ENGINE_ACCENT, ENGINE_OPTIONS } from "../engine-options.ts";
import { EngineTiles } from "./EngineTiles.tsx";
import {
  templateAvatarStyle,
  templateCardDescriptionStyle,
  templateCardStyle,
  templateCardTextStyle,
  templateCardTitleStyle,
  templatePopoverStyle,
  templateSheetBackdropStyle,
  templateSheetStyle,
} from "./agent-template-styles.ts";
import {
  defaultBackendModel,
  fetchBackendModels,
  openCodeModelSelectionReady,
  partitionBackendModelsForPicker,
  modelListErrorMessage,
  modelSelectCursor,
  effortPickerOptions,
} from "../backend-model-selection.ts";
import { isFullUserView } from "../user-merge.ts";
import type { UserRecord } from "../../shared/types.ts";
import { PHONE_TOP } from "../safe-area.ts";
import { Data } from "./Data.tsx";

// Cap the recent-cwd suggestion chips so the row stays scannable even when the
// server is tracking its full history of working directories.
const MAX_CWD_SUGGESTIONS = 10;

function codexNewEngineDefaults(): {
  permissionMode: AgentInfo["permissionMode"];
  codexSandbox: CodexSandboxMode;
} {
  return {
    permissionMode: NEW_AGENT_PERMISSION_MODE.codex,
    codexSandbox: "danger-full-access",
  };
}

function agentEngineSwitchChanges(
  targetEngine: AgentBackendType,
  modelFamily: string,
  effort: EffortLevel,
  permissionMode: AgentInfo["permissionMode"],
  codexSandbox: CodexSandboxMode,
): EditAgentReq {
  return {
    agentType: targetEngine,
    modelFamily,
    effort,
    permissionMode,
    ...(targetEngine === "codex" ? { codexSandbox } : {}),
  };
}

const NO_LIMITED_FAMILIES: readonly string[] = [];

// The mode the dialog shows: the one the agent runs with, so a stored Auto on
// a limited family shows as Ask.
export function initialPermissionModeFor(
  agent: AgentInfo | undefined,
  engine: AgentBackendType,
  limited: readonly string[] = [],
): AgentInfo["permissionMode"] {
  if (engine === "codex") {
    return agent?.permissionMode ?? codexNewEngineDefaults().permissionMode;
  }
  if (engine === "opencode")
    return agent?.permissionMode ?? NEW_AGENT_PERMISSION_MODE.opencode;
  return claudePermissionModeFor(
    agent?.modelFamily ?? MODEL_FAMILIES[0].family,
    agent?.permissionMode ?? NEW_AGENT_PERMISSION_MODE.claude,
    limited,
  );
}

// Measured against the mode the dialog opened with, so an unrelated save
// never rewrites a stored mode the dialog showed differently.
function permissionModeChangeForEdit(
  shown: AgentInfo["permissionMode"],
  current: AgentInfo["permissionMode"],
): Pick<EditAgentReq, "permissionMode"> {
  return shown === current ? {} : { permissionMode: current };
}

export function templateValuesAfterEngineSwitch(
  template: AgentTemplate,
  targetEngine: AgentBackendType,
  backendModels: BackendModelWire[] | null,
  modelsFailed: boolean,
  limited: readonly string[] = [],
): Pick<
  ReturnType<typeof templateEngineValues>,
  "modelFamily" | "effort" | "permissionMode"
> {
  const targetDefaults =
    targetEngine === "codex"
      ? {
          modelFamily: CODEX_MODELS[0].value,
          effort: DEFAULT_EFFORT,
          permissionMode: codexNewEngineDefaults().permissionMode,
        }
      : targetEngine === "opencode"
        ? {
            modelFamily: "",
            effort: DEFAULT_EFFORT,
            permissionMode: NEW_AGENT_PERMISSION_MODE.opencode,
          }
        : {
            modelFamily: MODEL_FAMILIES[0].family,
            effort: DEFAULT_EFFORT,
            permissionMode: NEW_AGENT_PERMISSION_MODE.claude,
          };
  return templateEngineValues(
    template,
    targetEngine,
    targetDefaults,
    backendModels,
    modelsFailed,
    limited,
  );
}

// Every value the dialog's form holds, flattened for the unsaved-changes check
// `outfit` is pre-serialized because the form replaces the
// whole object on each swatch click, so identity says nothing.
export interface AgentFormSnapshot {
  name: string;
  cwd: string;
  outfit: string;
  customInstructions: string;
  targetEngine: AgentBackendType;
  modelFamily: string;
  effort: EffortLevel;
  permissionMode: AgentInfo["permissionMode"];
  codexSandbox: CodexSandboxMode;
  privileged: boolean;
  // The access slider stop.
  access?: string;
  // The chosen manager's user id ("" for none). Only an owner in edit mode
  // can change it.
  manager?: string;
  autoHandoff: boolean;
  // The threshold field as typed, in thousands of tokens.
  autoHandoffTokens: string;
}

// Does the form hold edits that closing would throw away? Agent memory is
// tracked separately by useMemoryEditor, so it comes in as its own flag.
// The free-text fields are trim-compared for the same reason handleSave trims
// before diffing: trailing whitespace the user can't see isn't a change worth
// a confirmation prompt. Exported for tests.
export function agentFormDirty(
  current: AgentFormSnapshot,
  baseline: AgentFormSnapshot,
  memoryDirty: boolean,
): boolean {
  return agentDirtyFields(current, baseline, memoryDirty).length > 0;
}

// The fields whose edits closing would throw away, by the rules of
// agentFormDirty: the parts' unsaved-edits dots read them through
// AGENT_FIELD_PART (ui/settings-parts.ts).
export function agentDirtyFields(
  current: AgentFormSnapshot,
  baseline: AgentFormSnapshot,
  memoryDirty: boolean,
): AgentField[] {
  const fields: AgentField[] = [];
  if (memoryDirty) fields.push("memory");
  const trimmed = ["name", "cwd", "customInstructions"] as const;
  for (const k of trimmed) {
    if (current[k].trim() !== baseline[k].trim()) fields.push(k);
  }
  const exact = [
    "outfit",
    "targetEngine",
    "modelFamily",
    "effort",
    "permissionMode",
    "codexSandbox",
    "privileged",
    "access",
    "manager",
    "autoHandoff",
  ] as const;
  for (const k of exact) {
    if (current[k] !== baseline[k]) fields.push(k);
  }
  // The threshold field shows only while the switch is on.
  if (
    current.autoHandoff &&
    current.autoHandoffTokens !== baseline.autoHandoffTokens
  )
    fields.push("autoHandoffTokens");
  return fields;
}

// The threshold field in thousands of tokens, as tokens: null unless it is a
// whole number of tokens in the sanity range. Parsed from the digits, so
// "123.456" is exactly 123_456.
function parseAutoHandoffThousands(text: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const tokens = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return tokens >= AUTO_HANDOFF_TOKENS_MIN && tokens <= AUTO_HANDOFF_TOKENS_MAX
    ? tokens
    : null;
}

// The sections of the Agent settings page (task 59538509), in sidebar order:
// the shared parts in the shared order (ui/settings-parts.ts), then the
// agent's own part.
export const AGENT_SETTINGS_SECTIONS = [
  "general",
  "instructions",
  "looks",
  "access",
  "engine",
] as const;
export type AgentSettingsSection = (typeof AGENT_SETTINGS_SECTIONS)[number];

type EditAgentDialogProps = {
  onClose: () => void;
} & (
  | {
      agent: AgentInfo;
      // The open section under Settings (task 1f79f2e3). Absent: Model and
      // behavior on a desktop, the section list on a phone; null: the list.
      part: AgentSettingsSection | null | undefined;
      onPart: (part: AgentSettingsSection | null) => void;
      // Settings routes every way out of the agent through this form's
      // discard prompt.
      closeRef: MutableRefObject<((after?: () => void) => void) | null>;
      // Leaves Settings (Move to Room does, as the page did before).
      onClosePage: () => void;
      // Settings draws the item page around the form's parts.
      children: (view: SettingsItemView<AgentSettingsSection>) => ReactNode;
      deskIndex?: undefined;
      roomId?: undefined;
      defaultCwd?: undefined;
      spawnAgentType?: undefined;
    }
  | {
      agent?: undefined;
      part?: undefined;
      onPart?: undefined;
      closeRef?: undefined;
      onClosePage?: undefined;
      children?: undefined;
      // A front desk, or null for a back room seat (the back screen's
      // "+ New agent").
      deskIndex: number | null;
      roomId: string;
      defaultCwd: string;
      spawnAgentType: AgentBackendType;
    }
);

// The Agent settings page's state that outlives the form: the open section,
// a revert, which mounts the form again from the saved agent, and whether a
// save succeeded since the page opened (a revert keeps it).
type PageState = {
  section: AgentSettingsSection | null;
  onSection: (section: AgentSettingsSection | null) => void;
  onRevert: () => void;
  saved: boolean;
  onSaved: () => void;
};

// The section a page opens on when Settings names none (Nil, 2026-11-16).
const DEFAULT_AGENT_SECTION: AgentSettingsSection = "engine";

// An agent's settings open as a full page; a new agent's form is a dialog
// (task 59538509).
export function EditAgentDialog(props: EditAgentDialogProps) {
  if (props.agent === undefined) return <AgentForm {...props} />;
  return <AgentSettingsEditor {...props} agent={props.agent} />;
}

function AgentSettingsEditor(
  props: EditAgentDialogProps & { agent: AgentInfo },
) {
  const { isMobile } = useAppState();
  // A phone opens on the section list unless the door named a section.
  const section = resolvePart(
    props.part,
    AGENT_SETTINGS_SECTIONS,
    isMobile,
    DEFAULT_AGENT_SECTION,
  );
  const [formKey, setFormKey] = useState(0);
  const [saved, setSaved] = useState(false);
  return (
    <AgentForm
      key={formKey}
      {...props}
      page={{
        section,
        onSection: props.onPart,
        onRevert: () => setFormKey((key) => key + 1),
        saved,
        onSaved: () => setSaved(true),
      }}
    />
  );
}

function AgentForm(props: EditAgentDialogProps & { page?: PageState }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { onClose, page } = props;
  const isSpawn = !props.agent;
  const spawnProps = props.agent === undefined ? props : null;
  const agent = props.agent;
  const agentType: AgentBackendType =
    agent?.agentType ?? props.spawnAgentType ?? "claude";
  // Edit-mode engine switch. The model/effort/approval menus below follow the
  // SELECTED engine (targetEngine), not the agent's current one, so switching
  // re-populates them with the new engine's valid options instead of leaving
  // stale ones. Spawn never changes it (the select is edit-only), so
  // targetEngine === agentType there and behavior is unchanged.
  const [targetEngine, setTargetEngine] = useState<AgentBackendType>(agentType);
  const isCodex = targetEngine === "codex";
  const isOpenCode = targetEngine === "opencode";
  const usesBackendModels = isCodex || isOpenCode;

  const {
    recentCwds: allRecentCwds,
    isMobile,
    agents,
    rooms,
    sessionContext,
    unavailableEngines,
    users,
  } = useAppState();
  // The name a spawn gets when the member leaves it empty.
  const defaultSpawnName =
    spawnProps === null
      ? undefined
      : spawnProps.deskIndex === null
        ? `Agent ${agents.filter((a) => a.roomId === spawnProps.roomId).length + 1}`
        : `Agent ${spawnProps.deskIndex + 1}`;
  // The office host cannot run this engine: no model discovery, and a new
  // agent or an engine switch cannot pick it.
  const engineUnavailable = unavailableEngines[targetEngine] !== undefined;
  const engineLabelId = useId();
  const engineChoiceBlocked =
    engineUnavailable && (isSpawn || targetEngine !== agentType);
  // Privilege toggle visibility mirrors the (i-b) server gate (agents.setPrivileged):
  // an office owner may toggle any agent; otherwise only the agent's MANAGER (its
  // spawning user) may. At spawn the current user IS the manager. Hiding it for
  // everyone else avoids surfacing a control that would 403 on save.
  const canTogglePrivilege =
    isSpawn ||
    sessionContext?.role === "owner" ||
    (sessionContext?.userId != null && agent?.userId === sessionContext.userId);
  // Every engine reports the measure; an agent whose engine stays put follows
  // its own capability flag.
  const showAutoHandoff =
    isSpawn ||
    targetEngine !== agentType ||
    agent?.capabilities.autoHandoff === true;
  const roomCount = rooms.length;
  // Room of the agent being edited, resolved by stable id. The index is used
  // only for ordinal fallbacks; name is "" when the room isn't visible.
  const agentRoomIndex = agent
    ? rooms.findIndex((r) => r.id === agent.roomId)
    : -1;
  const agentRoomName = agentRoomIndex >= 0 ? rooms[agentRoomIndex].name : "";
  const [name, setName] = useState(agent?.name ?? "");
  // A member with a permission pack sets no folder: their agents work in
  // their room's folder (task 329974fe). A room with no folder is the home
  // folder, where no agent may work at Folder or Web.
  const viewerRecord = useSelfUser();
  const setsNoFolder = viewerRecord?.role === "member" && !!viewerRecord.pack;
  const spawnRoomFolder = isSpawn
    ? (rooms.find((r) => r.id === props.roomId)?.cwd ?? null)
    : null;
  const spawnRoomHasNoFolder =
    isSpawn && setsNoFolder && (!spawnRoomFolder || spawnRoomFolder === "~");
  const [cwd, setCwd] = useState(
    agent?.cwd ??
      (setsNoFolder ? (spawnRoomFolder ?? "~") : undefined) ??
      props.defaultCwd ??
      "~",
  );
  const [outfit, setOutfit] = useState<AgentOutfit>(
    agent ? { ...agent.outfit } : randomOutfit,
  );
  const [customInstructions, setCustomInstructions] = useState(
    agent?.customInstructions ?? "",
  );
  const [selectedTemplateKey, setSelectedTemplateKey] = useState<string | null>(
    null,
  );
  // Synchronous guard for the async Codex model-list response. Once the user
  // chooses a template, that choice owns model and effort until Blank is
  // selected; a late machine default must not overwrite it.
  const templateAppliedRef = useRef(false);
  // The template list opens from one row at the top of the spawn form, so the
  // Name field stays in view (task 4098131b).
  const [templateListOpen, setTemplateListOpen] = useState(false);
  const templatePickerRef = useRef<HTMLDivElement>(null);
  const templateTriggerRef = useRef<HTMLButtonElement>(null);
  // Agent memory (edit mode only) - edited via the unified /api/memory verbs
  // (load + version-guarded save), saved separately from the agent PATCH.
  const mem = useMemoryEditor("agent", agent?.id ?? null, !!agent?.id);
  const defaultModel = isCodex
    ? CODEX_MODELS[0].value
    : isOpenCode
      ? ""
      : MODEL_FAMILIES[0].family;
  const [modelFamily, setModelFamily] = useState<string>(
    agent?.modelFamily ?? defaultModel,
  );
  const [effort, setEffort] = useState<EffortLevel>(
    agent?.effort ?? DEFAULT_EFFORT,
  );
  const [codexSandbox, setCodexSandbox] = useState<CodexSandboxMode>(
    agent
      ? (agent.codexSandbox ?? CODEX_DEFAULT_SANDBOX)
      : codexNewEngineDefaults().codexSandbox,
  );
  // Claude families without effort and Auto (Bedrock or Vertex) in the env
  // the agent runs with: the member's own at spawn (session_context), the
  // agent manager's at edit (the agent record). The server re-sends both when
  // office or personal variables are saved.
  const limited =
    (agent
      ? agent.limitedClaudeFamilies
      : sessionContext?.limitedClaudeFamilies) ?? NO_LIMITED_FAMILIES;
  // The models Claude families run in that same env, for the picker labels.
  const claudeModels = agent
    ? agent.claudeFamilyModels
    : sessionContext?.claudeFamilyModels;
  const initialPermissionMode = initialPermissionModeFor(
    agent,
    targetEngine,
    limited,
  );
  const [permissionMode, setPermissionMode] = useState<
    AgentInfo["permissionMode"]
  >(initialPermissionMode);
  // The access slider stop. Set through the user-gated PUT
  // /api/agents/:id/access (never the edit PATCH), so an agent can't raise
  // itself. A spawn below Standard sends it in the POST; Privileged at spawn
  // is create, then PUT /access.
  // The agent ceiling of the manager's permission pack (the spawner's for a
  // spawn): the slider stops there. A spawn starts at it, or at Privileged
  // without a pack: agents never spawn privileged agents, so this is the
  // human default.
  const managerId = agent ? agent.userId : (sessionContext?.userId ?? null);
  const manager = [...users.values()].find(
    (u) => u.id === managerId && isFullUserView(u),
  ) as UserRecord | undefined;
  const ceiling =
    manager?.role === "member" ? manager.pack?.agentCeiling : undefined;
  // An agent whose manager has a pack, in a room with no folder, cannot
  // move to Folder or Web.
  const editRoomFolder = agent
    ? (rooms.find((r) => r.id === agent.roomId)?.cwd ?? null)
    : null;
  const roomHasNoFolder =
    spawnRoomHasNoFolder ||
    (!isSpawn &&
      manager?.role === "member" &&
      !!manager.pack &&
      (!editRoomFolder || editRoomFolder === "~"));
  const spawnStop: AgentAccess = ceiling ?? "privileged";
  const savedAccess: AgentAccess = agent
    ? agentAccessOf(agent)
    : spawnRoomHasNoFolder && stopHasFolder(spawnStop)
      ? "office"
      : spawnStop;
  const [access, setAccess] = useState<AgentAccess>(savedAccess);
  const privileged = access === "privileged";
  // The stop alone: it sets the agent's token limits.
  const accessChanged = access !== savedAccess;
  // Manager transfer (PUT /api/agents/:id/manager): an office owner only, in
  // edit mode, mirroring the server gate. "" is an agent with no manager.
  const canChangeManager = !isSpawn && sessionContext?.role === "owner";
  const [managerUserId, setManagerUserId] = useState(agent?.userId ?? "");
  const managerChanged =
    canChangeManager &&
    managerUserId !== "" &&
    managerUserId !== (agent!.userId ?? "");
  const managerChoices = [...users.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  // A member without a grant for the agent's room: the agent loses its room
  // reach and the member does not see it. A hint, never a block (Nil,
  // 2026-09-15). An owner reaches every room.
  const chosenManager = managerChoices.find((u) => u.id === managerUserId);
  const managerLacksRoom =
    managerChanged &&
    chosenManager?.role === "member" &&
    chosenManager.allowedRooms !== undefined &&
    !chosenManager.allowedRooms.includes(agent!.roomId);
  const [autoHandoff, setAutoHandoff] = useState(agent?.autoHandoff ?? true);
  const [autoHandoffTokens, setAutoHandoffTokens] = useState(() =>
    String((agent?.autoHandoffTokens ?? AUTO_HANDOFF_DEFAULT_TOKENS) / 1000),
  );
  const [autoHandoffTokensError, setAutoHandoffTokensError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reviving, setReviving] = useState<string | null>(null);
  const [reviveError, setReviveError] = useState<string | null>(null);
  // A failed save shows its message once, in the footer next to Save, where
  // the member clicked (task 6f802809: under the field it was scrolled out of
  // view, so Save seemed to do nothing). The field the failure is about, if
  // any, is marked and scrolled into view; focus stays on Save.
  const [saveError, setSaveError] = useState<{
    message: string;
    field: "name" | "cwd" | null;
  } | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const cwdInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field =
      saveError?.field === "name"
        ? nameInputRef.current
        : saveError?.field === "cwd"
          ? cwdInputRef.current
          : null;
    field?.scrollIntoView({ block: "nearest" });
  }, [saveError]);
  // The stored working directory failed validation at open (not a save
  // failure): shown under the field.
  const [cwdError, setCwdError] = useState<string | null>(null);
  const cwdMarked = !!cwdError || saveError?.field === "cwd";
  // An edit of the working directory answers both.
  function clearCwdErrors() {
    if (cwdError) setCwdError(null);
    if (saveError?.field === "cwd") setSaveError(null);
  }
  const [showRecentCwds, setShowRecentCwds] = useState(false);
  // Suggestion chips: allRecentCwds is server-maintained newest-first (capped at
  // 20). Drop the current cwd, then show only the most recent few so the chip
  // row stays a glanceable shortcut instead of a wall of paths.
  const recentCwds = allRecentCwds
    .filter((c) => c !== cwd)
    .slice(0, MAX_CWD_SUGGESTIONS);

  // Fetched model list. null = not yet attempted; [] with error set = fetch
  // failed (UI falls back to the hardcoded CODEX_MODELS list). For Codex we
  // hit the server's backends.listModels endpoint which spins up a
  // throwaway codex client and calls model/list against the same env that
  // a real spawn would see. Claude path doesn't need this - the family
  // list is static, identical across auth tiers, and rendered from the
  // shared MODEL_FAMILIES constant.
  const [backendModels, setBackendModels] = useState<BackendModelWire[] | null>(
    null,
  );
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsStarting, setModelsStarting] = useState(false);
  const [modelsError, setModelsError] = useState<{
    message: string;
    authError: boolean;
  } | null>(null);
  // The proven models below Standard that this login lists; null while the
  // list is not read or empty (the picker then shows CODEX_MODELS), which
  // blocks nothing.
  const codexListed =
    isCodex && backendModels?.length && !modelsError
      ? CODEX_BELOW_STANDARD_MODELS.filter((id) =>
          backendModels.some((m) => m.id === id),
        )
      : null;
  const codexModelNames = (codexListed ?? CODEX_BELOW_STANDARD_MODELS).map(
    (id) =>
      backendModels?.find((m) => m.id === id)?.label ?? familyDisplayLabel(id),
  );
  // The server refuses a new engine or model that the login or the stop
  // cannot run (codexListRefusal). An agent that keeps its model stays
  // editable.
  const codexChoiceBlocked =
    codexListed !== null &&
    belowStandard(access) &&
    !codexListed.includes(modelFamily) &&
    (isSpawn ||
      targetEngine !== agentType ||
      modelFamily !== agent!.modelFamily);
  const templateModelsPending =
    usesBackendModels && backendModels === null && modelsError === null;
  const pendingTemplateRef = useRef<AgentTemplate | null>(null);
  const openCodeModelReady =
    !isOpenCode ||
    openCodeModelSelectionReady(modelFamily, modelsLoading, backendModels);
  const openCodeCatalogRejectsSelection =
    isOpenCode &&
    !!modelFamily &&
    !modelsLoading &&
    modelsError === null &&
    backendModels !== null &&
    !openCodeModelReady;
  const effortOptions = effortPickerOptions(
    targetEngine,
    modelFamily,
    backendModels,
    limited,
  );

  // What "unsaved" is measured against. Seeded from the same
  // values the form state above is seeded from, so on open the dialog is clean
  // in both spawn and edit mode. The two effects that re-seed the form
  // PROGRAMMATICALLY - the Codex model-list default pick, and the engine-switch
  // re-seed - re-stamp the affected entries: those aren't the user's edits, and
  // counting them as unsaved changes would put a discard prompt in front of
  // someone who has typed nothing.
  const formSnapshot: AgentFormSnapshot = {
    name,
    cwd,
    outfit: JSON.stringify(outfit),
    customInstructions,
    targetEngine,
    modelFamily,
    effort,
    permissionMode,
    codexSandbox,
    privileged,
    access,
    manager: managerUserId,
    autoHandoff,
    autoHandoffTokens,
  };
  // Copied, not aliased: the effects below re-stamp individual baseline entries
  // in place, and sharing the object with this render's snapshot would make
  // those writes invisible to the very comparison they exist for.
  const baselineRef = useRef<AgentFormSnapshot | null>(null);
  if (baselineRef.current === null) baselineRef.current = { ...formSnapshot };
  // The limited families can change while the dialog is open. An untouched
  // mode follows the new shown mode; a picked Auto the family lost becomes Ask.
  const limitedRef = useRef(limited);
  const limitedKey = limited.join(",");
  useEffect(() => {
    const before = limitedRef.current;
    limitedRef.current = limited;
    if (before.join(",") === limitedKey || targetEngine !== "claude") return;
    const shownBefore = initialPermissionModeFor(agent, targetEngine, before);
    const follow = (mode: AgentInfo["permissionMode"]) =>
      claudePermissionModeFor(
        modelFamily,
        mode === shownBefore ? initialPermissionMode : mode,
        limited,
      );
    setPermissionMode(follow);
    if (baselineRef.current)
      baselineRef.current.permissionMode = follow(
        baselineRef.current.permissionMode,
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limitedKey]);
  // The blank text/outfit values are mount-time values. Model, effort, and
  // permission are deliberately excluded because Codex refines those defaults
  // asynchronously and records the valid result in baselineRef.
  const initialBlankRef = useRef<{
    name: string;
    customInstructions: string;
    outfit: AgentOutfit;
  } | null>(null);
  if (initialBlankRef.current === null) {
    initialBlankRef.current = {
      name,
      customInstructions,
      outfit: { ...outfit },
    };
  }

  function applyTemplate(template: AgentTemplate) {
    templateAppliedRef.current = true;
    setSelectedTemplateKey(template.key);
    const deferModel = templateModelsPending;
    const values = templateFormValues(
      i18n,
      template,
      targetEngine,
      { modelFamily, effort, permissionMode },
      backendModels,
      modelsError !== null,
      limited,
    );
    if (template.key === RECEPTIONIST_PROFILE_KEY) {
      setCwd("~");
      setPermissionMode("bypassPermissions");
    }
    setName(values.name);
    setCustomInstructions(values.customInstructions);
    setOutfit(values.outfit);
    pendingTemplateRef.current = deferModel ? template : null;
    if (!deferModel) {
      setModelFamily(values.modelFamily);
      setEffort(values.effort);
      setPermissionMode(
        template.key === RECEPTIONIST_PROFILE_KEY
          ? "bypassPermissions"
          : values.permissionMode,
      );
    }
  }

  function applyBlankTemplate() {
    pendingTemplateRef.current = null;
    templateAppliedRef.current = false;
    setSelectedTemplateKey(null);
    // baselineRef follows Codex's machine-selected live default. Restoring its
    // values keeps Blank both valid and clean after model/list resolves.
    const values = blankRestoreValues(
      initialBlankRef.current!,
      baselineRef.current!,
    );
    setName(values.name);
    setCustomInstructions(values.customInstructions);
    setOutfit(values.outfit);
    setModelFamily(values.modelFamily);
    setEffort(values.effort);
    setPermissionMode(values.permissionMode);
  }

  function closeTemplateList() {
    setTemplateListOpen(false);
    templateTriggerRef.current?.focus();
  }

  // A pick fills the form and closes the list.
  function pickTemplate(template: AgentTemplate | null) {
    if (template) applyTemplate(template);
    else applyBlankTemplate();
    closeTemplateList();
  }

  // A click outside the row and its list closes the list. A click, not a
  // press: the backdrop's press must still see the list open and keep the
  // dialog.
  useEffect(() => {
    if (!templateListOpen) return;
    function onClick(e: MouseEvent) {
      if (templatePickerRef.current?.contains(e.target as Node)) return;
      setTemplateListOpen(false);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [templateListOpen]);

  function cancelPendingTemplateModelResolution() {
    pendingTemplateRef.current = null;
  }

  function isDirty(): boolean {
    return agentFormDirty(formSnapshot, baselineRef.current!, mem.dirty);
  }
  // The seeding effects re-stamp the baseline and set state with it, so this
  // render-time read sees each change.
  // eslint-disable-next-line react-hooks/refs
  const dirty = isDirty();

  // The page's discard prompt (the Settings panes' one). Every exit that goes
  // through closes the page; a stashed action (Move to Room, a sidebar row)
  // runs after it, also when a save makes the form clean first.
  const leavePrompt = useUnsavedChangesPrompt(!isSpawn && dirty, {
    onLeave: onClose,
    ...(props.closeRef ? { closeRef: props.closeRef } : {}),
  });
  // "Discard unsaved changes?" confirmation, same inline-strip convention as
  // the user settings page. `after` runs once the close is committed, so a
  // dismissal that also does something (Move to Room) can chain onto it.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const pendingDiscardActionRef = useRef<(() => void) | null>(null);
  const pendingReviveRef = useRef<KilledAgentSummary | null>(null);

  // Every dismissal path routes through here: backdrop, Cancel, Escape,
  // Move to Room. Clean form closes immediately; dirty one asks first.
  function requestClose(after?: () => void) {
    if (!isSpawn) {
      leavePrompt.request(after);
      return;
    }
    if (dirty) {
      pendingDiscardActionRef.current = after ?? null;
      setConfirmDiscard(true);
    } else {
      onClose();
      after?.();
    }
  }

  function commitDiscard() {
    setSaveError(null);
    const revive = pendingReviveRef.current;
    pendingReviveRef.current = null;
    if (revive) {
      pendingDiscardActionRef.current = null;
      setConfirmDiscard(false);
      performRevive(revive);
      return;
    }
    const next = pendingDiscardActionRef.current;
    pendingDiscardActionRef.current = null;
    setConfirmDiscard(false);
    onClose();
    next?.();
  }

  function cancelDiscard() {
    pendingReviveRef.current = null;
    pendingDiscardActionRef.current = null;
    setConfirmDiscard(false);
  }

  function handleRevive(agentToRevive: KilledAgentSummary) {
    if (!isSpawn || reviving) return;
    if (isDirty()) {
      pendingReviveRef.current = agentToRevive;
      pendingDiscardActionRef.current = null;
      setConfirmDiscard(true);
      return;
    }
    performRevive(agentToRevive);
  }

  function performRevive(agentToRevive: KilledAgentSummary) {
    if (!spawnProps) return;
    setReviveError(null);
    setReviving(agentToRevive.id);
    apiFetch("POST", `/api/agents/${agentToRevive.id}/revive`, {
      desk: spawnProps.deskIndex,
      roomId: spawnProps.roomId,
    } satisfies ReviveReq)
      .then(() => onClose())
      .catch((e) => {
        setReviveError(
          e instanceof ApiError
            ? e.message || t("dialogs.agent.reviveFailed")
            : t("dialogs.agent.reviveFailed"),
        );
      })
      .finally(() => setReviving(null));
  }

  // Escape. App's own handler clears editAgent/spawnReady on Escape and knows
  // nothing about unsaved edits (it doesn't even skip inputs, so Escape while
  // typing in the memory box would drop it), so we claim the key in the CAPTURE
  // phase and stop it there. No deps - re-registers every render so the closure
  // sees fresh form state.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // An expanded textarea overlay collapses on Escape instead of closing
      // this dialog; our capture listener runs first, so stand down for it.
      if (isExpandedEditorOpen()) return;
      // Under Settings, Escape is the page's (UserSettingsView).
      if (page) return;
      e.stopPropagation();
      if (templateListOpen) {
        closeTemplateList();
        return;
      }
      if (saving) return;
      if (confirmDiscard) cancelDiscard();
      else requestClose();
    }
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  });

  // Tab close / reload is the one dismissal the app can't intercept - the
  // browser's own prompt is the only guard available there.
  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (!isDirty()) return;
      e.preventDefault();
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  });

  // Validate the existing cwd when the edit dialog opens, so the user sees
  // immediately if the stored directory is gone. Depend only on agent.id.
  useEffect(() => {
    if (isSpawn || !agent) return;
    const initialCwd = agent.cwd;
    let cancelled = false;
    apiFetch<{ ok: boolean; error?: string }>("POST", "/api/validate/cwd", {
      cwd: initialCwd,
    })
      .then((r) => {
        if (cancelled) return;
        if (!r.ok) setCwdError(r.error || t("dialogs.agent.invalidDirectory"));
      })
      .catch(() => {
        // Transport error: leave the field unflagged, matching the old
        // no-reply behavior (a dropped cwd_validation never set an error).
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSpawn, agent?.id]);

  // Fetch the auth-appropriate model list for dynamic-model backends. Fires once when
  // the dialog opens (spawn or edit). Re-fetches if `agentType` flips to
  // codex - though in practice the agentType picker is locked at spawn.
  // POST backends.listModels: a DOMAIN failure (auth/transport in the executor's
  // model probe) comes back as a 200 carrying { models: [], authError, error },
  // NOT a thrown ApiError - so read r.error in .then(); only a real HTTP/network
  // failure reaches .catch().
  useEffect(() => {
    if (!usesBackendModels) return;
    let cancelled = false;
    // Seed loading flags synchronously so the dropdown shows the spinner.
    // An engine the host cannot run shows its reason instead of a model list.
    /* eslint-disable react-hooks/set-state-in-effect */
    setModelsLoading(!engineUnavailable);
    setModelsStarting(false);
    setModelsError(
      engineUnavailable ? { message: "", authError: false } : null,
    );
    setBackendModels(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    if (engineUnavailable) return;
    fetchBackendModels(
      `/api/backends/${encodeURIComponent(targetEngine)}/models`,
      { cwd },
      { onStarting: () => !cancelled && setModelsStarting(true) },
    )
      .then((r) => {
        if (cancelled) return;
        setModelsLoading(false);
        if (r.error) {
          setModelsError({ message: r.error, authError: !!r.authError });
          return;
        }
        setBackendModels(r.models);
        const selectedTemplate = pendingTemplateRef.current;
        if (selectedTemplate) {
          const values = templateValuesAfterEngineSwitch(
            selectedTemplate,
            targetEngine,
            r.models,
            false,
            limited,
          );
          setModelFamily(values.modelFamily);
          setEffort(values.effort);
          setPermissionMode(values.permissionMode);
          pendingTemplateRef.current = null;
          baselineRef.current!.modelFamily = values.modelFamily;
          baselineRef.current!.effort = values.effort;
          baselineRef.current!.permissionMode = values.permissionMode;
          return;
        }
        // Pick the spawn default. Codex: the model Codex reports as default
        // for this auth tier, then CODEX_MODELS[0], then the first listed
        // model. We choose from the visible (non-hidden)
        // models so the value always matches a rendered <option>. The model
        // select is disabled during loading, so the user can't have made a
        // choice we'd be overriding.
        if (
          (isSpawn || targetEngine !== agentType) &&
          !templateAppliedRef.current
        ) {
          // Below Standard a new Codex agent lands on the first proven model
          // of this login. With none it takes the login's default, and the
          // dialog says what works.
          const proven =
            isCodex && belowStandard(access)
              ? codexBelowStandardModel(r.models)
              : undefined;
          const def =
            r.models.find((m) => m.id === proven) ??
            defaultBackendModel(r.models, isCodex);
          if (def) {
            setModelFamily(def.id);
            // A machine-chosen default, not an edit - move the unsaved-changes
            // baseline with it (see baselineRef).
            baselineRef.current!.modelFamily = def.id;
            // Keep Isomux's DEFAULT_EFFORT when the model lists it, else the
            // effort the server would give a new agent on this model.
            const defEffort = selectSupportedEffort(
              null,
              def.supportedEfforts,
              def.defaultEffort,
            );
            if (defEffort !== undefined && defEffort !== DEFAULT_EFFORT) {
              setEffort(defEffort);
              baselineRef.current!.effort = defEffort;
            }
          }
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setModelsLoading(false);
        setModelsError({
          message:
            e instanceof ApiError ? e.message : t("common.model.loadFailed"),
          authError: false,
        });
      });
    return () => {
      cancelled = true;
    };
    // Intentionally not depending on cwd: re-fetching on every keystroke
    // would spawn a codex subprocess per character. The cwd inherited by
    // model/list rarely affects the result anyway (auth is global).
    // Re-fetches when the dialog's selected engine flips to a dynamic backend.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usesBackendModels, targetEngine]);

  // When the engine is switched in the dialog, re-seed model/effort/approval/
  // sandbox so the menus carry valid options for the newly selected engine (no
  // stale cross-engine values). Switching back to the agent's current engine
  // restores its real settings. Skips the initial mount. For codex the model/
  // effort here are provisional - the model/list effect above refines them once
  // the auth-appropriate list loads.
  const didInitEngine = useRef(false);
  useEffect(() => {
    if (!didInitEngine.current) {
      didInitEngine.current = true;
      return;
    }
    // Synchronous re-seed in response to the engine flip - same intentional
    // pattern (and rule suppression) as the model/list effect above.
    let seed: {
      modelFamily: string;
      effort: EffortLevel;
      permissionMode: AgentInfo["permissionMode"];
      codexSandbox?: CodexSandboxMode;
    };
    if (targetEngine === agentType) {
      seed = {
        modelFamily:
          agent?.modelFamily ??
          (agentType === "codex"
            ? CODEX_MODELS[0].value
            : agentType === "opencode"
              ? ""
              : MODEL_FAMILIES[0].family),
        effort: agent?.effort ?? DEFAULT_EFFORT,
        permissionMode: initialPermissionMode,
        codexSandbox: agent?.codexSandbox ?? CODEX_DEFAULT_SANDBOX,
      };
    } else if (targetEngine === "codex") {
      const codexDefault = codexNewEngineDefaults();
      seed = {
        // Below Standard only a proven model runs the stop.
        modelFamily: belowStandard(access)
          ? CODEX_BELOW_STANDARD_MODELS[0]
          : CODEX_MODELS[0].value,
        effort: DEFAULT_EFFORT,
        ...codexDefault,
      };
    } else if (targetEngine === "opencode") {
      seed = {
        modelFamily: "",
        effort: DEFAULT_EFFORT,
        permissionMode: initialPermissionModeFor(undefined, "opencode"),
      };
    } else {
      const claudeDefault = MODEL_FAMILIES[0].family;
      seed = {
        modelFamily: claudeDefault,
        effort: DEFAULT_EFFORT,
        permissionMode: NEW_AGENT_PERMISSION_MODE.claude,
      };
    }
    const selectedTemplate = AGENT_TEMPLATES.find(
      (template) => template.key === selectedTemplateKey,
    );
    if (selectedTemplate && usesBackendModels) {
      pendingTemplateRef.current = selectedTemplate;
    } else if (selectedTemplate && targetEngine === "claude") {
      const values = templateValuesAfterEngineSwitch(
        selectedTemplate,
        targetEngine,
        null,
        false,
        limited,
      );
      seed.modelFamily = values.modelFamily;
      seed.effort = values.effort;
      seed.permissionMode = values.permissionMode;
    }
    /* eslint-disable react-hooks/set-state-in-effect */
    setModelFamily(seed.modelFamily);
    setEffort(seed.effort);
    setPermissionMode(seed.permissionMode);
    if (seed.codexSandbox !== undefined) setCodexSandbox(seed.codexSandbox);
    /* eslint-enable react-hooks/set-state-in-effect */
    // These follow the engine the user picked rather than being edits of their
    // own, so they move the baseline; `targetEngine` itself stays measured
    // against the original, which is what keeps an engine switch "unsaved".
    baselineRef.current!.modelFamily = seed.modelFamily;
    baselineRef.current!.effort = seed.effort;
    baselineRef.current!.permissionMode = seed.permissionMode;
    if (seed.codexSandbox !== undefined)
      baselineRef.current!.codexSandbox = seed.codexSandbox;
    if (isSpawn) baselineRef.current!.targetEngine = targetEngine;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetEngine]);

  // A spawn that went through closes the dialog. A prompt still open (the
  // member asked to leave while the save ran, or pressed Save on the prompt)
  // has nothing left to discard, so its stashed action runs now, in the order
  // commitDiscard uses. A stashed revive is dropped: the member saved this
  // form instead. The page stays open after a save (leavePrompt).
  function closeAfterSave() {
    pendingReviveRef.current = null;
    const next = pendingDiscardActionRef.current;
    pendingDiscardActionRef.current = null;
    onClose();
    next?.();
  }

  function handleSave() {
    if (!openCodeModelReady) {
      setSaveError({
        message: t("common.model.selectConnected"),
        field: null,
      });
      return;
    }
    // The threshold counts only while it shows; an invalid one blocks Save.
    const handoffTokens =
      showAutoHandoff && autoHandoff
        ? parseAutoHandoffThousands(autoHandoffTokens)
        : undefined;
    if (handoffTokens === null) {
      setAutoHandoffTokensError(true);
      return;
    }
    // The REST ApiError.code names the field a failure is about: name_taken
    // the Name input, a folder refusal the working directory when the member
    // may change it.
    const showError = (e: unknown) => {
      // ApiError carries the server message; anything else (network failure, demo
      // shim throw, apiFetch guard) falls back to a generic message so the dialog
      // never clears `saving` without surfacing the failure.
      const msg =
        e instanceof ApiError && e.code === "version_conflict"
          ? t("dialogs.agent.staleInstructions")
          : e instanceof ApiError
            ? e.message || t("common.saveFailed")
            : t("common.saveFailed");
      const code = e instanceof ApiError ? e.code : null;
      const field =
        code === "name_taken"
          ? "name"
          : !setsNoFolder &&
              (code === "invalid_cwd" || code === FOLDER_NOT_ALLOWED)
            ? "cwd"
            : null;
      setSaveError({ message: msg, field });
      // On the page the field may be in another section: open it.
      if (page && field !== null) page.onSection(AGENT_FIELD_PART[field]);
    };

    if (isSpawn) {
      setCwdError(null);
      setSaveError(null);
      setSaving(true);
      // username is server-derived (attributionFor) - not sent. The created
      // agent rides the agent_added broadcast. We read the { agent } body only
      // to get its id for the privileged two-step (privilege is its own
      // user-gated route, never a spawn field - so no agent can self-confer).
      apiFetch<{ agent: AgentInfo }>("POST", "/api/agents", {
        name: name || defaultSpawnName!,
        ...(setsNoFolder ? {} : { cwd }),
        roomId: props.roomId,
        desk: props.deskIndex,
        permissionMode,
        outfit,
        profileKey: selectedTemplateKey ?? undefined,
        instructions: customInstructions.trim() || undefined,
        modelFamily,
        effort,
        agentType: targetEngine,
        ...(isCodex ? { codexSandbox } : {}),
        // Below Standard in the spawn itself, so a refusal leaves no agent.
        ...(belowStandard(access) ? { access } : {}),
      } satisfies SpawnReq)
        .then(async (res) => {
          // Spawn does not take the switch: set what is off the default with
          // an edit. The switch is on by default.
          const spawnEdits: EditAgentReq = {
            ...(!autoHandoff ? { autoHandoff: false } : {}),
            ...(handoffTokens !== undefined &&
            handoffTokens !== AUTO_HANDOFF_DEFAULT_TOKENS
              ? { autoHandoffTokens: handoffTokens }
              : {}),
          };
          if (Object.keys(spawnEdits).length > 0)
            await apiFetch("PATCH", `/api/agents/${res.agent.id}`, spawnEdits);
          if (privileged)
            await apiFetch("PUT", `/api/agents/${res.agent.id}/access`, {
              access: "privileged",
            } satisfies SetAgentAccessReq);
        })
        .then(() => closeAfterSave())
        .catch(showError)
        .finally(() => setSaving(false));
    } else {
      const engineChanged = targetEngine !== agentType;
      const changes: EditAgentReq = {};
      if (name.trim() && name.trim() !== agent!.name)
        changes.name = name.trim();
      if (cwd.trim() && cwd.trim() !== agent!.cwd) changes.cwd = cwd.trim();
      if (JSON.stringify(outfit) !== JSON.stringify(agent!.outfit))
        changes.outfit = outfit;
      const trimmedInstructions = customInstructions.trim();
      if (trimmedInstructions !== (agent!.customInstructions ?? "")) {
        changes.instructions = trimmedInstructions;
        // Blob-bearing writes are version-guarded: echo the token from the
        // agent object (kept current by agent_updated) so a concurrent edit
        // surfaces as a 409 instead of a silent clobber.
        changes.instructionsVersion = agent!.customInstructionsVersion;
      }
      if (engineChanged) {
        // The menus now show the new engine's options, so send the chosen
        // values along with the switch; the server validates each against the
        // target engine.
        Object.assign(
          changes,
          agentEngineSwitchChanges(
            targetEngine,
            modelFamily,
            effort,
            permissionMode,
            codexSandbox,
          ),
        );
      } else {
        if (modelFamily !== agent!.modelFamily)
          changes.modelFamily = modelFamily;
        if (effort !== agent!.effort) changes.effort = effort;
        // Measured against what the stored mode shows as on the SELECTED
        // family: a stored Auto shown as Ask on a limited family must be sent
        // when the member keeps Ask and moves to a family with Auto.
        Object.assign(
          changes,
          permissionModeChangeForEdit(
            initialPermissionModeFor(
              { ...agent!, modelFamily },
              targetEngine,
              limited,
            ),
            permissionMode,
          ),
        );
        if (
          isCodex &&
          codexSandbox !== (agent!.codexSandbox ?? CODEX_DEFAULT_SANDBOX)
        )
          changes.codexSandbox = codexSandbox;
      }
      if (autoHandoff !== (agent!.autoHandoff ?? true))
        changes.autoHandoff = autoHandoff;
      if (
        handoffTokens !== undefined &&
        handoffTokens !==
          (agent!.autoHandoffTokens ?? AUTO_HANDOFF_DEFAULT_TOKENS)
      )
        changes.autoHandoffTokens = handoffTokens;
      const hasChanges = !!(
        changes.name ||
        changes.cwd ||
        changes.outfit ||
        changes.instructions !== undefined ||
        changes.modelFamily ||
        changes.effort ||
        changes.permissionMode ||
        changes.codexSandbox ||
        changes.agentType ||
        changes.autoHandoff !== undefined ||
        changes.autoHandoffTokens !== undefined
      );
      // Access is its OWN user-gated route (PUT /access), never part of the
      // PATCH - it re-mints the token and restarts the session like a model
      // change.
      // Nothing to write: the page stays as it is.
      if (!hasChanges && !managerChanged && !accessChanged && !mem.dirty)
        return;
      // What the form held when Save was pressed: once every write went
      // through, the form is clean against it. An edit made while the save
      // runs stays unsaved.
      const savedSnapshot = { ...formSnapshot };
      setCwdError(null);
      setSaveError(null);
      // Thunks, run SEQUENTIALLY (not Promise.all): a cwd/engine PATCH and a
      // privilege PUT each trigger a server-side session-swap, and two
      // overlapping swaps on one agent would race replaceSession. Ordering them
      // keeps each swap clean (both re-read the freshly re-minted token).
      const ops: Array<() => Promise<unknown>> = [];
      const putAccess = () =>
        apiFetch("PUT", `/api/agents/${agent!.id}/access`, {
          access,
        } satisfies SetAgentAccessReq);
      // Up to Standard or above, the access goes first: a switch to an engine
      // that cannot run below Standard needs it. Below Standard it goes after
      // the PATCH, so the folder rules check the new folder.
      const accessFirst = accessChanged && !belowStandard(access);
      if (accessFirst) ops.push(putAccess);
      if (hasChanges)
        ops.push(() => apiFetch("PATCH", `/api/agents/${agent!.id}`, changes));
      if (accessChanged && !accessFirst) ops.push(putAccess);
      // A transfer comes last: after it, only an owner may change the access.
      if (managerChanged)
        ops.push(() =>
          apiFetch("PUT", `/api/agents/${agent!.id}/manager`, {
            userId: managerUserId,
          } satisfies SetManagerReq),
        );
      const runSeq = () =>
        ops.reduce<Promise<unknown>>((p, op) => p.then(op), Promise.resolve());
      // Every save awaits and shows its refusal: the page stays open, so a
      // write that fails must not pass for saved. The writes run in order
      // (above), then the memory's version-guarded REPLACE.
      setSaving(true);
      runSeq()
        .then(async () => {
          const m = await mem.save();
          if (!m.ok) {
            setSaveError({ message: m.message, field: null });
            return;
          }
          baselineRef.current = savedSnapshot;
          page?.onSaved();
        })
        .catch(showError)
        .finally(() => setSaving(false));
    }
  }

  const moveTo = (targetRoomId: string, desk?: number | null) =>
    requestClose(() => {
      apiFetch("POST", `/api/agents/${agent!.id}/move`, {
        targetRoomId,
        ...(desk !== undefined && { desk }),
      } satisfies MoveAgentReq).catch(() => {});
      props.onClosePage?.();
    });
  const memoryBlock = isSpawn ? (
    <div className="agent-memory-field">
      <label style={labelStyle}>{t("common.memory")}</label>
      <p style={dialogHint}>{t("dialogs.agent.memoryStartsEmpty")}</p>
    </div>
  ) : (
    <div className="agent-memory-field">
      <label style={labelStyle}>{t("common.memory")}</label>

      <ExpandableTextarea
        title={t("dialogs.agent.memoryTitle")}
        status={t("common.memorySize", {
          size: mem.size,
          cap: mem.cap ?? "…",
        })}
        value={mem.memory}
        onChange={mem.setMemory}
        placeholder={
          mem.loaded
            ? t("dialogs.agent.memoryPlaceholder")
            : t("common.loadingMemory")
        }
        rows={3}
        readOnly={!mem.loaded}
        style={{ ...inputStyle, resize: "vertical" }}
        recordingPrivate={`agent:${agent?.id ?? "new"}:memory`}
      />
      <p style={{ ...dialogHint, margin: "3px 0 10px" }}>
        {t("dialogs.agent.memoryHint", {
          size: mem.size,
          cap: mem.cap ?? "…",
        })}
      </p>
    </div>
  );

  // The form's sections, built once: the spawn dialog shows them all in one
  // column, the Agent settings page one at a time (task 59538509).
  const identitySection = (
    <section className="agent-settings-group agent-identity-section">
      <label style={labelStyle}>{t("common.name")}</label>
      <input
        {...noTranslate()}
        ref={nameInputRef}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          if (saveError?.field === "name") setSaveError(null);
        }}
        placeholder={defaultSpawnName}
        aria-invalid={saveError?.field === "name" || undefined}
        style={
          saveError?.field === "name"
            ? { ...inputStyle, borderColor: "#ff6b6b" }
            : inputStyle
        }
      />
    </section>
  );
  const engineSection = (
    <section className="agent-settings-group agent-engine-section">
      <h4 className="agent-settings-group-title">
        {t("dialogs.agent.group.engine")}
      </h4>
      {/* Editable in edit mode: switching starts a fresh conversation on the
      new engine. The current conversation stays in resume history, and the
      settings use the new engine's options. */}
      <div className="agent-engine-control">
        <label id={engineLabelId} style={labelStyle}>
          {t("common.field.engine")}
        </label>
        <EngineTiles
          labelId={engineLabelId}
          value={targetEngine}
          onChange={setTargetEngine}
          unavailable={(engine) => unavailableEngines[engine] !== undefined}
          isDisabled={(engine) =>
            (unavailableEngines[engine] !== undefined &&
              (isSpawn || engine !== agentType)) ||
            !engineRunsAccessOnSomeModel(engine, access)
          }
        />
        {!isSpawn && targetEngine !== agentType && (
          <p
            style={{
              ...dialogHint,
              margin: "6px 0 0",
              lineHeight: 1.4,
            }}
          >
            {t("dialogs.agent.engineSwitchHint", {
              engine:
                ENGINE_OPTIONS.find(
                  (option) => option.agentType === targetEngine,
                )?.label ?? targetEngine,
            })}
          </p>
        )}
      </div>
      <AgentModelSettings
        isSpawn={isSpawn}
        targetEngine={targetEngine}
        modelFamily={modelFamily}
        setModelFamily={setModelFamily}
        effort={effort}
        setEffort={setEffort}
        permissionMode={permissionMode}
        setPermissionMode={setPermissionMode}
        codexSandbox={codexSandbox}
        setCodexSandbox={setCodexSandbox}
        limited={limited}
        claudeModels={claudeModels}
        access={access}
        backendModels={backendModels}
        modelsLoading={modelsLoading}
        modelsStarting={modelsStarting}
        modelsError={modelsError}
        engineUnavailable={engineUnavailable}
        codexChoiceBlocked={codexChoiceBlocked}
        codexModelNames={codexModelNames}
        openCodeCatalogRejectsSelection={openCodeCatalogRejectsSelection}
        effortOptions={effortOptions}
        cancelPendingTemplateModelResolution={
          cancelPendingTemplateModelResolution
        }
      />
      {showAutoHandoff && (
        <div className="agent-auto-handoff-field">
          <label
            htmlFor="agent-auto-handoff"
            style={{ ...labelStyle, marginTop: 14 }}
          >
            {t("dialogs.agent.autoHandoff")}
          </label>
          <label
            className="agent-auto-handoff-control"
            htmlFor="agent-auto-handoff"
          >
            <input
              id="agent-auto-handoff"
              type="checkbox"
              checked={autoHandoff}
              onChange={(e) => setAutoHandoff(e.target.checked)}
              style={{ cursor: "pointer", margin: 0 }}
            />
            <span style={dialogHint}>{t("dialogs.agent.autoHandoffHint")}</span>
          </label>
          {autoHandoff && (
            <label
              className="agent-auto-handoff-tokens"
              htmlFor="agent-auto-handoff-tokens"
            >
              {i18n.rich("dialogs.agent.autoHandoffTokens", {
                input: (
                  <input
                    id="agent-auto-handoff-tokens"
                    type="text"
                    inputMode="decimal"
                    value={autoHandoffTokens}
                    onChange={(e) => {
                      setAutoHandoffTokens(e.target.value);
                      setAutoHandoffTokensError(false);
                    }}
                    aria-invalid={autoHandoffTokensError}
                    aria-describedby="agent-auto-handoff-tokens-hint"
                    style={{ ...inputStyle, width: 90 }}
                  />
                ),
              })}
            </label>
          )}
          {autoHandoff && autoHandoffTokensError && (
            <p
              style={{
                fontSize: 12,
                color: "var(--red-text)",
                margin: "4px 0 0",
              }}
            >
              {t("dialogs.agent.autoHandoffTokensError", {
                min: AUTO_HANDOFF_TOKENS_MIN / 1000,
                max: AUTO_HANDOFF_TOKENS_MAX / 1000,
              })}
            </p>
          )}
          {autoHandoff && (
            <p
              id="agent-auto-handoff-tokens-hint"
              style={{ ...dialogHint, margin: "4px 0 0" }}
            >
              {t("dialogs.agent.autoHandoffTokensHint")}
            </p>
          )}
        </div>
      )}
    </section>
  );
  const instructionsSection = (
    <section className="agent-settings-group agent-instructions-section">
      <h4 className="agent-settings-group-title">
        {t("common.instructionsAndMemory")}
      </h4>
      <div className="agent-settings-fields">
        <div>
          <label style={labelStyle}>
            {t("common.instructions")}{" "}
            <span style={{ fontWeight: 400, color: "var(--text-ghost)" }}>
              {t("dialogs.agent.optional")}
            </span>
          </label>
          <ExpandableTextarea
            title={t("common.instructions")}
            hint={t("dialogs.agent.customInstructionsHint")}
            value={customInstructions}
            onChange={setCustomInstructions}
            placeholder={t("dialogs.agent.customInstructionsPlaceholder")}
            rows={3}
            style={{ ...inputStyle, resize: "vertical" }}
            recordingPrivate={`agent:${agent?.id ?? "new"}:instructions`}
          />
          <p style={{ ...dialogHint, margin: "3px 0 10px" }}>
            {t("dialogs.agent.customInstructionsHint")}
            {!isSpawn && ` ${t("common.restartOrNewConversation")}`}
          </p>
        </div>
        {memoryBlock}
      </div>
      <SystemPromptButton
        preview={{
          ...(isSpawn ? {} : { agentId: agent!.id }),
          roomId: isSpawn ? props.roomId : agent!.roomId,
          name: name.trim() || (isSpawn ? defaultSpawnName! : agent!.name),
          agentType: targetEngine,
          instructions: customInstructions,
          privileged,
          access,
          ...(!isSpawn && mem.loaded ? { memory: mem.memory } : {}),
          permissionMode,
          ...(targetEngine === "codex" ? { codexSandbox } : {}),
        }}
      />
    </section>
  );
  // Where the agent works: its folder and its room. The page shows them in
  // General (room, then folder); the spawn dialog in Access and location.
  const directoryField = (
    <div className="agent-directory-field">
      {" "}
      <label style={labelStyle}>{t("common.field.workingDirectory")}</label>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          {...noTranslate()}
          ref={cwdInputRef}
          value={cwd}
          readOnly={setsNoFolder}
          onChange={(e) => {
            setCwd(e.target.value);
            clearCwdErrors();
          }}
          aria-invalid={cwdMarked || undefined}
          style={
            cwdMarked ? { ...inputStyle, borderColor: "#ff6b6b" } : inputStyle
          }
        />
        {recentCwds.length > 0 && !setsNoFolder && (
          <button
            type="button"
            aria-expanded={showRecentCwds}
            aria-controls="recent-cwd-suggestions"
            onClick={() => setShowRecentCwds((shown) => !shown)}
            style={{ ...dialogCancelBtn, padding: "7px 10px" }}
          >
            {t("dialogs.agent.recent")}
          </button>
        )}
      </div>
      {setsNoFolder && (
        <p style={{ ...dialogHint, margin: "4px 0 0" }}>
          {t("dialogs.agent.roomFolderOnly")}
        </p>
      )}
      {cwdError && (
        <p
          style={{
            fontSize: 12,
            color: "var(--red-text)",
            margin: "4px 0 0",
          }}
        >
          {cwdError}
        </p>
      )}
      {showRecentCwds && recentCwds.length > 0 && (
        <div
          id="recent-cwd-suggestions"
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 4,
            marginTop: 6,
          }}
        >
          {recentCwds.map((c) => (
            <button
              key={c}
              {...noTranslate()}
              onClick={() => {
                setCwd(c);
                setShowRecentCwds(false);
                clearCwdErrors();
              }}
              style={chipStyle}
            >
              {shortenCwd(c)}
            </button>
          ))}
        </div>
      )}
      {!setsNoFolder && (
        <p style={{ ...dialogHint, margin: "5px 0 0" }}>
          {t(
            belowStandard(access)
              ? "dialogs.agent.cwdHint"
              : "dialogs.agent.cwdHintWithShell",
          )}
        </p>
      )}
      {!isSpawn && (
        <p
          style={{
            ...dialogHint,
            color: "var(--text-ghost)",
            margin: "3px 0 0",
          }}
        >
          {t("common.nextConversation")}
        </p>
      )}
    </div>
  );
  const roomField = (
    <div className="agent-room-field">
      <label style={labelStyle}>{t("common.rooms")}</label>
      <p style={dialogHint}>
        {isSpawn
          ? rooms.find((room) => room.id === props.roomId)?.name
          : agentRoomName}
      </p>
      {!isSpawn && <MoveToRoom agent={agent!} moveTo={moveTo} />}
    </div>
  );
  // Who controls the agent and what it may do.
  const accessFields = (
    <>
      <div className="agent-manager-field">
        <label style={{ ...labelStyle, marginTop: 12 }}>
          {t("dialogs.agent.manager")}
        </label>
        {canChangeManager ? (
          <DialogSelect
            value={managerUserId}
            onChange={(e) => setManagerUserId(e.target.value)}
            style={{
              ...inputStyle,
              cursor: "pointer",
            }}
          >
            {/* No manager, or one who is no longer a member: shown
                  as chosen until the owner picks a member. */}
            {!managerChoices.some((u) => u.id === agent!.userId) && (
              <option value={agent!.userId ?? ""}>
                {agent!.manager ?? t("dialogs.agent.managerUnowned")}
              </option>
            )}
            {managerChoices.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </DialogSelect>
        ) : (
          <div
            title={isSpawn ? undefined : t("dialogs.agent.managerTitle")}
            style={{
              ...inputStyle,
              display: "flex",
              alignItems: "center",
              color: "var(--text-muted)",
              fontFamily: "var(--font-ui)",
              textTransform: "uppercase",
              letterSpacing: 0.5,
              fontWeight: 600,
              cursor: "not-allowed",
              background: "var(--bg-elevated)",
            }}
          >
            {isSpawn
              ? (getUsername() ?? t("dialogs.agent.managerNoUser"))
              : (agent!.manager ??
                agent!.userId ??
                t("dialogs.agent.managerUnowned"))}
          </div>
        )}
        <p
          style={{
            ...dialogHint,
            margin: "3px 0 0",
          }}
        >
          {t("dialogs.agent.managerHint")}
          {managerChanged && ` ${t("dialogs.agent.managerRestart")}`}
          {managerLacksRoom && (
            <>
              {" "}
              {i18n.rich("dialogs.agent.managerNoRoomAccess", {
                name: <Data>{chosenManager.name}</Data>,
              })}
            </>
          )}
        </p>
      </div>

      {/* The access slider: Chat, Office, Folder, Web, Standard,
      Privileged. Set through the dedicated user-gated route, so a
      change on a running agent re-mints its token and restarts its
      session, like a model change. Shown only to a user who may set
      it (owner, or the agent's manager - see canTogglePrivilege). */}
      {canTogglePrivilege && (
        <AccessSlider
          access={access}
          onAccess={setAccess}
          agentType={targetEngine}
          model={modelFamily}
          {...(isCodex &&
          !belowStandard(access) &&
          !CODEX_BELOW_STANDARD_MODELS.includes(modelFamily)
            ? { codexModels: codexModelNames }
            : {})}
          {...(ceiling ? { ceiling } : {})}
          {...(roomHasNoFolder ? { noFolder: true } : {})}
          note={
            !isSpawn && accessChanged
              ? t("dialogs.agent.privilegedRestart")
              : undefined
          }
        />
      )}
    </>
  );
  const accessSection = (
    <section className="agent-settings-group agent-access-section">
      <h4 className="agent-settings-group-title">
        {t("dialogs.agent.group.access")}
      </h4>
      <div className="agent-settings-fields">
        {directoryField}
        {roomField}
        {accessFields}
      </div>
    </section>
  );
  const looksSection = (
    <section className="agent-settings-group agent-appearance-section">
      <h4 className="agent-settings-group-title">{t("settings.part.looks")}</h4>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16,
          marginBottom: 10,
        }}
      >
        <div
          data-outfit-preview
          style={{
            width: 52,
            height: 70,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Character state="idle" outfit={outfit} />
        </div>
        <button
          onClick={() => setOutfit(randomOutfit())}
          style={randomBtnStyle}
        >
          {t("dialogs.agent.randomize")}
        </button>
      </div>

      <OutfitPicker outfit={outfit} onChange={setOutfit} />
    </section>
  );

  if (page) {
    // Where the agent sits, after its name in the page header.
    const place =
      agent!.roomId === "lobby"
        ? t("common.lobby")
        : `${roomCount > 1 && agentRoomName ? `${agentRoomName}, ` : ""}${
            isBackSeat(agent!.desk)
              ? t("dialogs.agent.backRoom")
              : t("dialogs.agent.desk", { desk: agent!.desk + 1 })
          }`;
    // The parts with an unsaved edit, from the same field table a refused
    // save opens its part by.
    const dirtySections = dirtyParts(
      AGENT_FIELD_PART,
      // eslint-disable-next-line react-hooks/refs
      agentDirtyFields(formSnapshot, baselineRef.current, mem.dirty),
    );
    const sections: {
      id: AgentSettingsSection;
      label: string;
      body: ReactNode;
    }[] = [
      {
        id: "general",
        label: t("settings.part.general"),
        body: (
          <>
            {/* The fields of General have no group title of their own:
                one title over name, room and folder. */}
            <h4 className="agent-settings-group-title">
              {t("settings.part.general")}
            </h4>
            {identitySection}
            <section className="agent-settings-group">
              <div className="agent-settings-fields">
                {roomField}
                {directoryField}
              </div>
            </section>
          </>
        ),
      },
      {
        id: "instructions",
        label: t("common.instructionsAndMemory"),
        body: instructionsSection,
      },
      {
        id: "looks",
        label: t("settings.part.looks"),
        body: looksSection,
      },
      {
        id: "access",
        label: t("settings.sidebar.access"),
        body: (
          <section className="agent-settings-group agent-access-section">
            <h4 className="agent-settings-group-title">
              {t("settings.sidebar.access")}
            </h4>
            <div className="agent-settings-fields">{accessFields}</div>
          </section>
        ),
      },
      {
        id: "engine",
        label: t("dialogs.agent.group.engine"),
        body: engineSection,
      },
    ];
    return props.children!({
      parts: sections.map((s) => ({
        id: s.id,
        label: s.label,
        dirty: dirtySections.has(s.id),
      })),
      part: page.section,
      body: sections.find((s) => s.id === page.section)?.body ?? null,
      subtitle: (
        <>
          <span {...noTranslate()}>{agent!.name}</span> &middot; {place}
        </>
      ),
      footer: (
        <SettingsSaveFooter
          error={
            saveError && (
              <>
                {saveError.message}
                {saveError.field === "cwd" &&
                  ` ${t("dialogs.agent.chooseAnotherFolder")}`}
              </>
            )
          }
          prompt={leavePrompt}
          dirty={dirty}
          saving={saving}
          saved={page.saved}
          canSave={
            openCodeModelReady && !engineChoiceBlocked && !codexChoiceBlocked
          }
          // Cancel throws the edits away and stays, as on the room pane;
          // the header's close leaves.
          onCancel={page.onRevert}
          onSave={handleSave}
        />
      ),
      prompt: leavePrompt,
      busy: saving,
    });
  }

  return (
    <div
      onMouseDown={(e) => {
        if (templateListOpen) return;
        if (e.target === e.currentTarget) requestClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 900,
        background: "rgba(0,0,0,0.55)",
        backdropFilter: "blur(10px)",
        display: "flex",
        alignItems: isMobile ? "stretch" : "center",
        justifyContent: "center",
        overflowY: "auto",
        // The card has no backdrop-filter of its own: a blur nested in this
        // one is the suspect for the page painting over the card for a
        // frame during scroll on macOS (task a09fa236). Contain stops a
        // scroll here from chaining into the page.
        overscrollBehavior: "contain",
      }}
    >
      <div
        className={isMobile ? undefined : "spawn-agent-dialog-desktop"}
        style={{
          background: "var(--bg-overlay)",
          border: isMobile ? "none" : "1px solid var(--border-light)",
          borderRadius: isMobile ? 0 : 16,
          display: "flex",
          flexDirection: "column",
          width: isMobile ? "100%" : undefined,
          maxWidth: isMobile ? "100%" : undefined,
          height: isMobile ? "calc(100dvh - var(--banner-h, 0px))" : undefined,
          maxHeight: isMobile
            ? "calc(100dvh - var(--banner-h, 0px))"
            : "calc(90vh - var(--banner-h, 0px))",
          boxShadow: isMobile ? "none" : "0 20px 60px var(--shadow-heavy)",
          animation: "hudIn 0.2s ease-out",
        }}
      >
        <div
          style={{
            overflowY: "auto",
            overscrollBehavior: "contain",
            flex: 1,
            padding: isMobile
              ? `max(24px, ${PHONE_TOP}) 20px 0`
              : "24px 28px 0",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              gap: 8,
              marginBottom: 18,
            }}
          >
            <h3
              style={{
                fontSize: 17,
                fontWeight: 700,
                margin: 0,
                color: "var(--text-primary)",
              }}
            >
              {t("dialogs.agent.titleSpawn")}
            </h3>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {spawnProps!.deskIndex === null
                ? t("dialogs.agent.backRoom")
                : t("dialogs.agent.desk", { desk: spawnProps!.deskIndex + 1 })}
            </span>
          </div>

          <div className="agent-dialog-grid">
            <TemplatePicker
              pickerRef={templatePickerRef}
              triggerRef={templateTriggerRef}
              open={templateListOpen}
              setOpen={setTemplateListOpen}
              closeList={closeTemplateList}
              selectedKey={selectedTemplateKey}
              onPick={pickTemplate}
            />
            {identitySection}
            {engineSection}
            {instructionsSection}
            {accessSection}
            {looksSection}
          </div>

          <RestoreAgents
            reviving={reviving}
            error={reviveError}
            onRevive={handleRevive}
          />
        </div>
        {/* Action footer. The discard prompt lives here rather than over the
            form so it sits next to the buttons that trigger it, and so it can't
            appear scrolled out of view. */}
        <div
          style={{
            padding: isMobile
              ? "16px 20px max(16px, env(safe-area-inset-bottom))"
              : "16px 28px",
            borderTop: "1px solid var(--border)",
            flexShrink: 0,
          }}
        >
          {saveError && (
            <p
              role="alert"
              style={{
                fontSize: 12,
                color: "var(--red-text)",
                margin: "0 0 10px",
                lineHeight: 1.4,
              }}
            >
              {saveError.message}
              {saveError.field === "cwd" &&
                ` ${t("dialogs.agent.chooseAnotherFolder")}`}
            </p>
          )}
          {confirmDiscard && (
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                marginBottom: 10,
                padding: "8px 10px",
                border: "1px solid var(--border)",
                borderRadius: 6,
                background: "var(--bg-input)",
              }}
            >
              <span
                style={{ fontSize: 12, color: "var(--text-muted)", flex: 1 }}
              >
                {t("common.discardPrompt")}
              </span>
              <button
                onClick={commitDiscard}
                style={{
                  padding: "6px 12px",
                  borderRadius: 6,
                  border: "1px solid var(--red)",
                  background: "var(--red-text)",
                  color: "var(--bg-base)",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {t("common.discard")}
              </button>
              <button
                onClick={cancelDiscard}
                style={{
                  padding: "6px 12px",
                  borderRadius: 6,
                  border: secondaryBorder,
                  background: secondaryFill,
                  color: "var(--text-primary)",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {t("common.cancel")}
              </button>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              onClick={() => requestClose()}
              style={cancelBtnStyle}
              disabled={saving}
            >
              {t("common.cancel")}
            </button>
            <button
              onClick={handleSave}
              style={saveBtnStyle}
              disabled={
                saving ||
                !openCodeModelReady ||
                engineChoiceBlocked ||
                codexChoiceBlocked
              }
            >
              {saving ? t("common.saving") : t("dialogs.agent.spawn")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// The model, effort, permission mode and sandbox of the selected engine. The
// form holds every value: this draws them and reports a pick.
function AgentModelSettings({
  isSpawn,
  targetEngine,
  modelFamily,
  setModelFamily,
  effort,
  setEffort,
  permissionMode,
  setPermissionMode,
  codexSandbox,
  setCodexSandbox,
  limited,
  claudeModels,
  access,
  backendModels,
  modelsLoading,
  modelsStarting,
  modelsError,
  engineUnavailable,
  codexChoiceBlocked,
  codexModelNames,
  openCodeCatalogRejectsSelection,
  effortOptions,
  cancelPendingTemplateModelResolution,
}: {
  isSpawn: boolean;
  targetEngine: AgentBackendType;
  modelFamily: string;
  setModelFamily: (modelFamily: string) => void;
  effort: EffortLevel;
  setEffort: (effort: EffortLevel) => void;
  permissionMode: AgentInfo["permissionMode"];
  setPermissionMode: (mode: AgentInfo["permissionMode"]) => void;
  codexSandbox: CodexSandboxMode;
  setCodexSandbox: (sandbox: CodexSandboxMode) => void;
  limited: readonly string[];
  claudeModels: AgentInfo["claudeFamilyModels"];
  access: AgentAccess;
  // The engine's fetched list: null until it is read.
  backendModels: BackendModelWire[] | null;
  modelsLoading: boolean;
  modelsStarting: boolean;
  modelsError: { message: string; authError: boolean } | null;
  engineUnavailable: boolean;
  codexChoiceBlocked: boolean;
  codexModelNames: string[];
  openCodeCatalogRejectsSelection: boolean;
  effortOptions: ReturnType<typeof effortPickerOptions>;
  // A pick by hand wins over the template's model, which may still wait for
  // the list.
  cancelPendingTemplateModelResolution: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const isCodex = targetEngine === "codex";
  const isOpenCode = targetEngine === "opencode";
  const usesBackendModels = isCodex || isOpenCode;
  // Below Standard a Codex model that is not proven cannot be picked
  // (engineRunsAccess).
  const codexModelBlocked = (model: string) =>
    isCodex &&
    belowStandard(access) &&
    !CODEX_BELOW_STANDARD_MODELS.includes(model);
  return (
    <div className="agent-engine-settings agent-settings-fields">
      <div>
        <label style={{ ...dialogLabel, marginTop: 12 }}>
          {t("common.field.model")}
        </label>
        {(() => {
          // Codex model options come from the server (auth-aware via
          // model/list). On fetch failure OR an empty list we fall back to the
          // hardcoded CODEX_MODELS list so the dialog is still usable (an empty
          // fetched list would otherwise render a zero-option select). Claude
          // uses the static MODEL_FAMILIES list either way.
          const backendFetched =
            usesBackendModels && backendModels && backendModels.length > 0;
          const backendVisible = backendFetched
            ? backendModels.filter((m) => !m.hidden)
            : null;
          const pickerModels = backendVisible
            ? partitionBackendModelsForPicker(backendVisible, isOpenCode)
            : null;
          // Pin the stored model as an extra option whenever the rendered
          // list (the fetched list OR the CODEX_MODELS fallback) lacks it, so
          // editing never silently drops a value not offered on this login.
          const renderedModelIds = backendVisible
            ? backendVisible.map((m) => m.id)
            : CODEX_MODELS.map((m) => m.value);
          const storedNotInList =
            !isSpawn &&
            usesBackendModels &&
            !renderedModelIds.includes(modelFamily);
          return (
            <>
              <DialogSelect
                {...noTranslate()}
                value={modelFamily}
                onChange={(e) => {
                  cancelPendingTemplateModelResolution();
                  const next = e.target.value;
                  setModelFamily(next);
                  if (!isCodex)
                    setPermissionMode(
                      claudePermissionModeFor(next, permissionMode, limited),
                    );
                  if (
                    !isCodex &&
                    !claudeFamilySupportsMaxEffort(next, limited) &&
                    effort === "max"
                  )
                    // Same coercion target the server's validateEffort uses
                    // for an invalid Claude "max".
                    setEffort(DEFAULT_EFFORT);
                  // Dynamic backends keep only an effort the selected
                  // model lists (the server's rule for a model change).
                  if ((isCodex || isOpenCode) && backendVisible) {
                    const picked = backendVisible.find((m) => m.id === next);
                    if (picked) {
                      const nextEffort = selectSupportedEffort(
                        effort,
                        picked.supportedEfforts,
                        picked.defaultEffort,
                      );
                      if (nextEffort && nextEffort !== effort)
                        setEffort(nextEffort);
                    }
                  }
                }}
                style={{
                  ...dialogInput,
                  cursor: modelSelectCursor(usesBackendModels, modelsLoading),
                }}
                disabled={usesBackendModels && modelsLoading}
              >
                {usesBackendModels ? (
                  <>
                    {/* OpenCode picker order: Free, then
                                Pay-as-you-go, then Subscription. */}
                    {pickerModels && pickerModels.free.length > 0 && (
                      <optgroup label={t("dialogs.agent.modelTier.free")}>
                        {pickerModels.free.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {pickerModels ? (
                      isOpenCode ? (
                        <>
                          {pickerModels.available.length > 0 && (
                            <optgroup label={t("dialogs.agent.modelTier.payg")}>
                              {pickerModels.available.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {pickerModels.subscription.length > 0 && (
                            <optgroup
                              label={t("dialogs.agent.modelTier.subscription")}
                            >
                              {pickerModels.subscription.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </>
                      ) : (
                        pickerModels.available.map((m) => (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={codexModelBlocked(m.id)}
                          >
                            {m.label}
                          </option>
                        ))
                      )
                    ) : isCodex ? (
                      CODEX_MODELS.map((m) => (
                        <option
                          key={m.value}
                          value={m.value}
                          disabled={codexModelBlocked(m.value)}
                        >
                          {m.label}
                        </option>
                      ))
                    ) : null}
                    {storedNotInList && (
                      <option
                        key={modelFamily}
                        value={modelFamily}
                        disabled={codexModelBlocked(modelFamily)}
                      >
                        {t("common.model.currentOption")}
                      </option>
                    )}
                  </>
                ) : (
                  MODEL_FAMILIES.map((m) => (
                    <option key={m.family} value={m.family}>
                      {familyPickerLabel(m.family, claudeModels)}
                    </option>
                  ))
                )}
              </DialogSelect>
              {/* Only claim the login lacks the model once the check
                          has settled - while the list loads, the fallback
                          list is wrong for backend-model logins and the
                          message flashes on every open. */}
              {!isSpawn &&
                usesBackendModels &&
                storedNotInList &&
                !modelsLoading &&
                (backendVisible !== null || modelsError !== null) && (
                  <p
                    style={{
                      fontSize: 12,
                      color: "var(--red-text)",
                      margin: "3px 0 0",
                    }}
                  >
                    {t("common.model.currentIs", {
                      model: familyDisplayLabel(modelFamily),
                    })}{" "}
                    {modelsError
                      ? t("common.model.checkFailed")
                      : t("common.model.notOffered")}
                  </p>
                )}
            </>
          );
        })()}
        {codexChoiceBlocked && (
          <CodexBelowStandardNote models={codexModelNames} error />
        )}
        {usesBackendModels && modelsLoading && (
          <p
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--orange-text)",
              margin: "3px 0 0",
            }}
          >
            {modelsStarting && isOpenCode
              ? t("common.model.startingOpenCode")
              : t("common.model.loading")}
          </p>
        )}
        {usesBackendModels && modelsError && !modelsLoading && (
          <p
            style={{
              fontSize: 12,
              color: "var(--red-text)",
              margin: "3px 0 0",
            }}
          >
            {engineUnavailable
              ? t("dialogs.agent.engineNeedsLinux")
              : modelListErrorMessage(i18n, isOpenCode, modelsError)}
          </p>
        )}
        {isOpenCode &&
          !modelsLoading &&
          !modelsError &&
          backendModels?.filter((model) => !model.hidden).length === 0 && (
            <p
              style={{
                fontSize: 12,
                color: "var(--red-text)",
                margin: "3px 0 0",
              }}
            >
              {t("common.model.noneConnected")}
            </p>
          )}
        {openCodeCatalogRejectsSelection && (
          <p
            style={{
              fontSize: 12,
              color: "var(--red-text)",
              margin: "3px 0 0",
            }}
          >
            {t("common.model.selectConnected")}
          </p>
        )}
      </div>
      {effortOptions.length > 0 && (
        <div>
          <label style={{ ...dialogLabel, marginTop: 12 }}>
            {t("common.field.effort")}
          </label>
          {/* The words come from the catalog (effortLabel), including for a
              level the table does not carry, which renders as its own id. */}
          <DialogSelect
            value={effort}
            onChange={(e) => {
              cancelPendingTemplateModelResolution();
              setEffort(e.target.value as EffortLevel);
            }}
            style={{
              ...dialogInput,
              cursor: "pointer",
            }}
          >
            {effortOptions.map((opt) => (
              <option key={opt.level} value={opt.level}>
                {effortLabel(i18n, opt.level)}
              </option>
            ))}
          </DialogSelect>
        </div>
      )}
      <div>
        <label style={{ ...dialogLabel, marginTop: 12 }}>
          {isCodex
            ? t("common.field.approvalPolicy")
            : t("common.field.permissionMode")}
        </label>
        <DialogSelect
          value={permissionMode}
          onChange={(e) => {
            cancelPendingTemplateModelResolution();
            setPermissionMode(e.target.value as AgentInfo["permissionMode"]);
          }}
          style={{
            ...dialogInput,
            cursor: "pointer",
          }}
        >
          {isOpenCode ? (
            <>
              <option value="default">
                {t("dialogs.agent.permission.ask")}
              </option>
              <option value="bypassPermissions">
                {t("dialogs.agent.permission.bypassAll")}
              </option>
            </>
          ) : isCodex ? (
            <>
              <option value="untrusted">
                {t("dialogs.agent.permission.codexUntrusted")}
              </option>
              <option value="on-request">
                {t("dialogs.agent.permission.codexOnRequest")}
              </option>
              <option value="never">{t("common.permission.codexNever")}</option>
            </>
          ) : (
            <>
              {claudeFamilySupportsAutoPermission(modelFamily, limited) && (
                <option value="auto">
                  {t("dialogs.agent.permission.claudeAuto")}
                </option>
              )}
              <option value="default">
                {t("dialogs.agent.permission.claudeDefault")}
              </option>
              <option value="acceptEdits">
                {t("dialogs.agent.permission.claudeAcceptEdits")}
              </option>
              <option value="bypassPermissions">
                {t("common.permission.claudeBypass")}
              </option>
            </>
          )}
        </DialogSelect>
        {!isCodex && permissionMode === "bypassPermissions" && (
          <p
            style={{
              ...dialogHint,
              color: "var(--text-ghost)",
              margin: "3px 0 0",
            }}
          >
            {t("dialogs.agent.permission.bypassHint")}
          </p>
        )}
      </div>
      {isCodex && (
        <div>
          <label style={{ ...dialogLabel, marginTop: 12 }}>
            {t("common.field.sandbox")}
          </label>
          <DialogSelect
            value={codexSandbox}
            onChange={(e) =>
              setCodexSandbox(e.target.value as CodexSandboxMode)
            }
            style={{
              ...dialogInput,
              cursor: "pointer",
            }}
          >
            <option value="read-only">{t("common.sandbox.readOnly")}</option>
            <option value="workspace-write">
              {t("common.sandbox.workspaceWrite")}
            </option>
            <option value="danger-full-access">
              {t("common.sandbox.dangerFullAccess")}
            </option>
          </DialogSelect>
        </div>
      )}
    </div>
  );
}

// Each room offers its front and, outside the lobby, its back room (tasks
// f0af4677, e2fb9fa0). The agent's own room offers the area it is not in.
function MoveToRoom({
  agent,
  moveTo,
}: {
  agent: AgentInfo;
  // No desk: the server picks one. Null: a back seat.
  moveTo: (targetRoomId: string, desk?: number | null) => void;
}) {
  const { t } = useI18n();
  const { agents, rooms } = useAppState();
  if (
    rooms.length <= 1 &&
    !hasBackRoom(rooms.find((r) => r.id === agent.roomId))
  )
    return null;
  return (
    <>
      <label style={{ ...dialogLabel, marginTop: 14 }}>
        {t("dialogs.agent.moveToRoom")}
      </label>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {rooms.map((target, i) => {
          const own = target.id === agent.roomId;
          const lobby = target.type === "lobby";
          const back = hasBackRoom(target);
          if (own && !back) return null;
          const inRoom = agents.filter(
            (candidate) => candidate.roomId === target.id,
          );
          const taken = new Set(inRoom.map((a) => a.desk));
          const freeDesk =
            Array.from({ length: roomSlotCount(target) }, (_, d) => d).find(
              (d) => !taken.has(d),
            ) ?? null;
          const backFull =
            inRoom.filter((a) => isBackSeat(a.desk)).length >= BACK_ROOM_SEATS;
          const inBack = isBackSeat(agent.desk);
          const frontOff = freeDesk === null || (own && !inBack);
          const backOff = backFull || (own && inBack);
          const roomName =
            target.name ?? t("common.roomFallback", { number: i + 1 });
          const backLabel = t("dialogs.agent.moveToBackOf", {
            room: roomName,
          });
          return (
            <div key={target.id} style={{ display: "inline-flex" }}>
              <button
                disabled={frontOff}
                // The lobby's one desk needs no number.
                onClick={() => moveTo(target.id, lobby ? undefined : freeDesk)}
                style={moveButtonStyle(frontOff, back ? "left" : "only")}
              >
                {roomName}
              </button>
              {back && (
                <button
                  disabled={backOff}
                  onClick={() => moveTo(target.id, null)}
                  aria-label={backLabel}
                  title={backLabel}
                  style={moveButtonStyle(backOff, "right")}
                >
                  {t("dialogs.agent.backRoom")}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

const moveButtonStyle = (
  disabled: boolean,
  side: "only" | "left" | "right",
): React.CSSProperties => ({
  padding: "5px 12px",
  borderRadius:
    side === "only" ? 6 : side === "left" ? "6px 0 0 6px" : "0 6px 6px 0",
  border: "1px solid var(--border)",
  marginLeft: side === "right" ? -1 : 0,
  background: disabled ? "var(--bg-input)" : "var(--btn-surface)",
  color: disabled ? "var(--text-hint)" : "var(--text-dim)",
  fontSize: 12,
  cursor: "pointer",
  fontFamily: "var(--font-ui)",
});

// The spawn dialog's template row and the list it opens: a popover, or a
// sheet on a phone. The form holds the open state, for its Escape key.
function TemplatePicker({
  pickerRef,
  triggerRef,
  open,
  setOpen,
  closeList,
  selectedKey,
  onPick,
}: {
  pickerRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  // Closes the list and focuses the row.
  closeList: () => void;
  // Null: Blank.
  selectedKey: string | null;
  onPick: (template: AgentTemplate | null) => void;
}) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  const chosenTemplate =
    AGENT_TEMPLATES.find((template) => template.key === selectedKey) ?? null;
  return (
    <section className="agent-settings-group spawn-template-section">
      <label id="spawn-template-label" style={dialogLabel}>
        {t("dialogs.agent.group.template")}
      </label>
      <div ref={pickerRef} style={{ position: "relative" }}>
        <button
          ref={triggerRef}
          type="button"
          data-profile-trigger
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby="spawn-template-label spawn-template-value"
          autoFocus
          onClick={() => setOpen((shown) => !shown)}
          style={{
            ...templateCardStyle(false, chosenTemplate?.group),
            width: "100%",
            // One height with or without an avatar.
            minHeight: 46,
            padding: "6px 10px",
          }}
        >
          {chosenTemplate && (
            <span
              style={{ ...templateAvatarStyle, height: 32 }}
              aria-hidden="true"
            >
              <Character
                state="idle"
                outfit={chosenTemplate.outfit}
                portrait
                height={30}
              />
            </span>
          )}
          <span
            id="spawn-template-value"
            style={{
              ...templateCardTextStyle,
              flex: 1,
              flexDirection: "row",
              alignItems: "baseline",
              gap: 8,
              whiteSpace: "nowrap",
            }}
          >
            <span style={templateCardTitleStyle}>
              {chosenTemplate
                ? t(chosenTemplate.labelKey)
                : t("dialogs.agent.blank")}
            </span>
            <span
              style={{
                ...templateCardDescriptionStyle,
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {chosenTemplate
                ? t(chosenTemplate.descriptionKey)
                : t("dialogs.agent.blankHint")}
            </span>
          </span>
          <FilterChevron />
        </button>
        {open && (
          <>
            {isMobile && (
              <div
                aria-hidden="true"
                onClick={closeList}
                style={templateSheetBackdropStyle}
              />
            )}
            <div
              data-profile-list
              role="listbox"
              aria-labelledby="spawn-template-label"
              style={isMobile ? templateSheetStyle : templatePopoverStyle}
            >
              <p style={{ ...dialogHint, margin: "0 0 8px" }}>
                {t("dialogs.agent.templateHint")}
              </p>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: isMobile
                    ? "minmax(0, 1fr)"
                    : "repeat(auto-fill, minmax(260px, 1fr))",
                  gap: 6,
                }}
              >
                <button
                  type="button"
                  data-profile-option
                  role="option"
                  aria-selected={selectedKey === null}
                  onClick={() => onPick(null)}
                  style={{
                    ...templateCardStyle(selectedKey === null),
                    gridColumn: "1 / -1",
                  }}
                >
                  <span style={templateCardTextStyle}>
                    <span style={templateCardTitleStyle}>
                      {t("dialogs.agent.blank")}
                    </span>
                    <span style={templateCardDescriptionStyle}>
                      {t("dialogs.agent.blankHint")}
                    </span>
                  </span>
                </button>
                {AGENT_TEMPLATES.map((template) => {
                  const selected = selectedKey === template.key;
                  return (
                    <button
                      key={template.key}
                      type="button"
                      data-profile-option
                      role="option"
                      aria-selected={selected}
                      onClick={() => onPick(template)}
                      style={templateCardStyle(selected, template.group)}
                    >
                      <span style={templateAvatarStyle} aria-hidden="true">
                        <Character
                          state="idle"
                          outfit={template.outfit}
                          portrait
                          height={44}
                        />
                      </span>
                      <span style={templateCardTextStyle}>
                        <span style={templateCardTitleStyle}>
                          {t(template.labelKey)}
                        </span>
                        <span style={templateCardDescriptionStyle}>
                          {t(template.descriptionKey)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

// The agents that left, to revive at this desk.
function RestoreAgents({
  reviving,
  error,
  onRevive,
}: {
  // The agent whose revive runs.
  reviving: string | null;
  error: string | null;
  onRevive: (agent: KilledAgentSummary) => void;
}) {
  const { t } = useI18n();
  const { killedAgents, rooms } = useAppState();
  if (killedAgents.length === 0) return null;
  return (
    <section
      className="agent-settings-group agent-restore-section"
      style={{
        paddingTop: 16,
        paddingBottom: 14,
        borderTop: "1px solid var(--border)",
      }}
    >
      <h4 className="agent-settings-group-title">
        {t("dialogs.agent.group.restore")}
      </h4>
      <label style={dialogLabel}>{t("dialogs.agent.revive")}</label>
      {/* Grouped by room (AGENTS.md "UI rules"): one row per room,
          its name first, as the task assignee chips do. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {groupKilledAgentsByRoom(killedAgents, rooms).map((group) => (
          <div
            key={group.roomId}
            data-revive-group={group.roomId}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span
              {...noTranslate()}
              style={{
                fontSize: 11,
                color: "var(--text-hint)",
                fontFamily: "var(--font-ui)",
                marginRight: 2,
              }}
            >
              {group.roomName}
            </span>
            {group.agents.map((killedAgent) => {
              const isThisReviving = reviving === killedAgent.id;
              return (
                <button
                  key={killedAgent.id}
                  {...noTranslate()}
                  type="button"
                  disabled={reviving !== null}
                  title={killedAgent.topic ?? undefined}
                  onClick={() => onRevive(killedAgent)}
                  style={{
                    // A tint of the engine color, so the chip shows
                    // against the dialog's own surface.
                    background: `color-mix(in srgb, ${ENGINE_ACCENT[killedAgent.agentType]} 22%, transparent)`,
                    border: `1.5px solid ${ENGINE_ACCENT[killedAgent.agentType]}`,
                    borderRadius: 999,
                    padding: "5px 10px",
                    fontSize: 12,
                    color: "var(--text-primary)",
                    cursor: "pointer",
                  }}
                >
                  {isThisReviving
                    ? t("dialogs.agent.reviving")
                    : killedAgent.name}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {error && (
        <p
          style={{
            margin: "8px 0 0",
            fontSize: 12,
            color: "var(--red-text)",
          }}
        >
          {error}
        </p>
      )}
    </section>
  );
}

const labelStyle: React.CSSProperties = dialogLabel;
const inputStyle: React.CSSProperties = dialogInput;
const cancelBtnStyle: React.CSSProperties = dialogCancelBtn;
const chipStyle: React.CSSProperties = dialogChip;
const saveBtnStyle: React.CSSProperties = dialogSaveBtn;

const randomBtnStyle: React.CSSProperties = {
  padding: "6px 14px",
  borderRadius: 8,
  border: "1px solid var(--border-light)",
  background: "var(--bg-hover)",
  color: "var(--text-dim)",
  fontSize: 12,
  cursor: "pointer",
};
