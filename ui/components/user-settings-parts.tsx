// What the Settings page (UserSettingsView.tsx) and the member form
// (UserEditPanel.tsx) share: styles, list helpers and part labels.
import {
  dialogHint,
  dialogInput,
  dialogLabel,
  settingsSectionTitle,
} from "./dialog-styles.ts";
import type { UiTranslator } from "../i18n.tsx";
import type { MemberPart } from "../settings-parts.ts";

// A member part's label, in the list column and on your own You rows.
export function memberPartLabel(
  t: UiTranslator["t"],
  part: MemberPart,
): string {
  switch (part) {
    case "general":
      return t("settings.part.general");
    case "looks":
      return t("settings.part.looks");
    case "access":
      return t("settings.memberAccess.title");
    case "osUser":
      return t("settings.osUser.title");
    case "signIn":
      return t("settings.part.signIn");
    case "rooms":
      return t("common.rooms");
    case "notifications":
      return t("settings.part.notifications");
    case "instructions":
      return t("common.instructionsAndMemory");
  }
}

// Which parts of the open form hold an unsaved edit.
export type OwnParts = { kind: "office" | "self"; dirty: string[] };

export const NO_ROOM_IDS: string[] = [];
export const NO_PINS: string[] = [];

// Rooms table layout, one grid for the header and every room row: an edge
// gutter, the room name, one track per checkbox column, an edge gutter. A
// checkbox column has its full width when there is room and narrows to its
// header on a narrow screen; the room name keeps at least ROOM_NAME_MIN_PX.
export const ROOM_NAME_MIN_PX = 88;
// Fits the view control's five step names side by side.
export const VIEW_COLUMN_PX = 230;
export const roomColumnHeader: React.CSSProperties = {
  textAlign: "center",
  padding: "4px 2px 6px",
};

// The same ids in the same order.
export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function sameRoomSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  for (const id of a) if (!setB.has(id)) return false;
  return true;
}

// Section headers inside the user editor: a titled rule that groups the
// fields the old modal ran together in one long column.
export const sectionTitleStyle: React.CSSProperties = settingsSectionTitle;
export const sectionHintStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--text-muted)",
  margin: "6px 0 0",
  lineHeight: 1.4,
};
export const subLabelStyle: React.CSSProperties = {
  ...dialogLabel,
  marginTop: 12,
};
export const hintStyle: React.CSSProperties = dialogHint;
export const inputStyle: React.CSSProperties = dialogInput;
export const languageSelectStyle: React.CSSProperties = {
  ...dialogInput,
  maxWidth: 340,
  cursor: "pointer",
};
