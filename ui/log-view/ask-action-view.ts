// The shared shape of an ask action card's view (AskActionBlock.tsx), for the
// modules that draw one kind of card.
import type { ReactNode } from "react";
import type { ActionStepRequest } from "../../shared/types.ts";

export type Step<K extends ActionStepRequest["kind"]> = Extract<
  ActionStepRequest,
  { kind: K }
>;

export interface Value {
  value: string;
  label: string;
}

// One key of a kind that sets several: its label, the value now (undefined
// until it is read) and asked for, and what the setting does.
export interface Row {
  key: string;
  label: string;
  current?: Value;
  requested: Value;
  hint?: string;
}

// What a kind draws: the target's name, the value now (undefined when the
// state does not hold it), the value asked for or one row per key, the lines
// under them, the data-* marks, and whether the target is gone. `loading`:
// the value now is still being read, so a placeholder holds its place.
export interface ActionView {
  name: string;
  current?: Value;
  loading?: boolean;
  requested?: Value;
  rows?: Row[];
  lines: ReactNode[];
  marks: Record<string, string>;
  gone: string | null;
  // The gone line says the asked end state already holds (the member is
  // removed, the sessions ended): a note, not a blocker.
  goneDone?: boolean;
  // No Apply: the viewer is not the member who can run it.
  noApply?: boolean;
  // Apply waits for a choice on the card.
  waiting?: boolean;
  // A line right above Apply.
  beforeApply?: ReactNode;
  // Why Apply cannot run now: drawn in the space of beforeApply and Apply.
  blocked?: string | null;
  // The change is made and the ask waits for the member to see how it ended:
  // Close in the place of Apply, for the result with this stamp.
  closeAt?: number;
}

// The card's text sizes, and the muted and blocker line styles.
export function actionTextStyles(isMobile: boolean) {
  const fontSize = isMobile ? 13 : 12;
  const small = isMobile ? 12 : 11;
  const muted = { color: "var(--text-muted)", fontSize: small };
  // A line that says why Apply cannot run: in the error colour and set apart,
  // so it does not read as a note under a warning (task a1971631).
  const blocker = { color: "var(--red-text)", fontSize: small, marginTop: 4 };
  return { fontSize, small, muted, blocker };
}

export const memberById = <U extends { id: string }>(
  users: Map<string, U>,
  userId: string,
) => [...users.values()].find((u) => u.id === userId);
