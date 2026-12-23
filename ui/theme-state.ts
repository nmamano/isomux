// Which theme this browser shows, as a pure reducer (ui/theme-provider.tsx
// runs it and sends the saves).
//
// The theme is a preference of the member (UserRecord.theme). A pick shows at
// once and is saved to the record; a change of the record, from another
// device or an ask, shows here. The browser keeps the shown theme in
// localStorage only for the first paint. With no pick anywhere the theme
// follows the system's light or dark.

import type { ThemeId } from "../shared/theme-ids.ts";

export type ThemeSave =
  | { kind: "idle" }
  // One PATCH in flight for `sending`. `seq` is new for each PATCH. A pick
  // meanwhile only sets `wanted`, sent once this one lands; absent, nothing
  // more is to send. `before` is what a failed save goes back to when the
  // record has no theme. `other` is the record's latest change that is not
  // `sending`: another device's pick.
  | {
      kind: "saving";
      seq: number;
      sending: ThemeId;
      wanted?: ThemeId;
      before: { shown: ThemeId; picked: boolean };
      other?: ThemeId;
    }
  // Until the next pick or record change.
  | { kind: "failed"; reason: string };

export interface ThemeState {
  shown: ThemeId;
  // Someone picked `shown`; false while the theme follows the system.
  picked: boolean;
  // The theme on the member's record. Absent: not loaded, or never picked.
  record?: ThemeId;
  save: ThemeSave;
  // The last PATCH's number.
  seq: number;
}

export type ThemeEvent =
  | { type: "pick"; theme: ThemeId }
  // The member's loaded record. Not sent before it loads.
  | { type: "record"; theme: ThemeId | undefined }
  | { type: "saved"; seq: number }
  | { type: "saveFailed"; seq: number; reason: string }
  // Another window of this browser wrote or cleared the kept theme.
  | { type: "storage"; theme: ThemeId | null; system: ThemeId }
  // The system's light or dark changed.
  | { type: "system"; theme: ThemeId };

export function initialThemeState(
  stored: ThemeId | null,
  system: ThemeId,
): ThemeState {
  return {
    shown: stored ?? system,
    picked: stored !== null,
    save: { kind: "idle" },
    seq: 0,
  };
}

export function themeReducer(state: ThemeState, event: ThemeEvent): ThemeState {
  const { save } = state;
  switch (event.type) {
    case "pick": {
      const shown = { ...state, shown: event.theme, picked: true };
      if (save.kind === "saving") {
        // The theme in flight needs no second PATCH, unless another device's
        // pick may have replaced it.
        const inFlight =
          event.theme === save.sending && save.other === undefined;
        return {
          ...shown,
          save: { ...save, wanted: inFlight ? undefined : event.theme },
        };
      }
      const seq = state.seq + 1;
      return {
        ...shown,
        seq,
        save: {
          kind: "saving",
          seq,
          sending: event.theme,
          before: { shown: state.shown, picked: state.picked },
        },
      };
    }
    case "record": {
      const { theme } = event;
      // Every edit of the record comes here: only a new theme counts.
      if (theme === state.record) return state;
      if (save.kind === "saving")
        return {
          ...state,
          record: theme,
          save: { ...save, other: theme === save.sending ? undefined : theme },
        };
      return {
        ...state,
        record: theme,
        save: { kind: "idle" },
        ...(theme === undefined ? {} : { shown: theme, picked: true }),
      };
    }
    case "saved": {
      if (save.kind !== "saving" || save.seq !== event.seq) return state;
      // The PATCH answer and the record's event come in no order: take the
      // saved theme as the record's now, so a late event of it is no change.
      const record = save.other ?? save.sending;
      if (save.wanted !== undefined) {
        const seq = state.seq + 1;
        return {
          ...state,
          record,
          seq,
          save: {
            kind: "saving",
            seq,
            sending: save.wanted,
            before: { shown: record, picked: true },
          },
        };
      }
      return {
        ...state,
        record,
        shown: save.other ?? state.shown,
        save: { kind: "idle" },
      };
    }
    case "saveFailed":
      if (save.kind !== "saving" || save.seq !== event.seq) return state;
      return {
        ...state,
        ...(state.record === undefined
          ? save.before
          : { shown: state.record, picked: true }),
        save: { kind: "failed", reason: event.reason },
      };
    case "storage":
      // During a save the other window only repeats the theme of an earlier
      // pick here; the save's end shows the right one.
      if (save.kind === "saving") return state;
      return {
        ...state,
        shown: event.theme ?? event.system,
        picked: event.theme !== null,
      };
    case "system":
      return state.picked ? state : { ...state, shown: event.theme };
  }
}

// The wall window walks this fixed order, lightest to darkest, and wraps.
export const THEME_CYCLE_ORDER: readonly ThemeId[] = [
  "light",
  "solarized-light",
  "nord",
  "solarized-dark",
  "dracula",
  "dark",
];

export function nextTheme(current: ThemeId): ThemeId {
  const at = THEME_CYCLE_ORDER.indexOf(current);
  return THEME_CYCLE_ORDER[(at + 1) % THEME_CYCLE_ORDER.length];
}
