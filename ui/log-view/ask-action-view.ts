// The shared shape of an ask action card's view (AskActionBlock.tsx), for the
// modules that draw one kind of card.
import type { ReactNode } from "react";
import type { MemberBrowserStatus } from "../../shared/browser-extension-protocol.ts";
import type {
  MemberOsUserWire,
  PrunePlanWire,
} from "../../shared/contract-shapes.ts";
import type { ActionStepRequest, AppOsUserReach } from "../../shared/types.ts";
import type { UiTranslator } from "../i18n.tsx";
import type { useAppState } from "../store.tsx";
import type { UserView } from "../user-merge.ts";

export type Step<K extends ActionStepRequest["kind"]> = Extract<
  ActionStepRequest,
  { kind: K }
>;

// In the place of a value that is not known: nothing was chosen yet, or the read
// did not give it.
export const NOT_KNOWN = "—";

export interface Value {
  value: string;
  label: string;
  // Of a list: the names that show whole. The label then has the others.
  first?: string;
}

// One key of a kind that sets several: its label, the value now (undefined
// until it is read) and asked for, and what the setting does.
export interface Row {
  key: string;
  label: string;
  current?: Value;
  requested: Value;
  hint?: string;
  stacked?: Stacked;
  // Of a stacked list that a step adds to or takes from: the step's own names.
  // They stand there from the start, in the value now or in the asked one, and
  // hold their place also when the read has other ones (Value.first).
  named?: { current?: string; requested?: string };
}

// The value now and the value asked for take a line each, at every width, so
// the card keeps its height when the read brings them (task cd2816ed). The
// value now is cut to one line. The asked value of a "step" shows whole and at
// once: the agent wrote it, and nothing of it may hide behind the cut. One that
// the "read" gives is cut too.
export type Stacked = "step" | "read";

// What a kind draws: the target's name, the value now (undefined when the
// state does not hold it), the value asked for or one row per key, the lines
// under them, the data-* marks, and whether the target is gone. A kind with
// no value now leaves out an asked value that only says its button is done
// ("Deleted"): alone beside the name it reads as already done (task
// 54cd111b). `loading`: the value now is still being read, so a placeholder
// holds its place.
export interface ActionView {
  // A menu in it (PickMenu) stands in the place of the target's name.
  name: ReactNode;
  // The name line has the menu's height from the start: a read can bring one.
  menuLine?: boolean;
  current?: Value;
  loading?: boolean;
  requested?: Value;
  // For the name line, as in Row.
  stacked?: Stacked;
  rows?: Row[];
  lines: ReactNode[];
  marks: Record<string, string>;
  gone: string | null;
  // Only the read can tell that the target is gone: the line keeps the height
  // of the Apply that it replaces.
  goneFromRead?: true;
  // Why there is nothing to apply, found by the read (no match, not read): in
  // the place of `beforeApply` and Apply, whose height it keeps.
  refusal?: ReactNode;
  // The gone line says the asked end state already holds (the member is
  // removed, the sessions ended): a note, not a blocker.
  goneDone?: boolean;
  // No Apply: the viewer is not the member who can run it.
  noApply?: boolean;
  // Apply waits for a choice on the card.
  waiting?: boolean;
  // A line right above Apply.
  beforeApply?: ReactNode;
  // Why Apply cannot run now, beside a dimmed Apply; null while it can.
  blocked?: string | null;
  // The change is made and the ask waits for the member to see how it ended:
  // Close in the place of Apply, for the result with this stamp.
  closeAt?: number;
}

type AppState = ReturnType<typeof useAppState>;

// What a kind's view reads besides its step: the office state, and the card's
// own values of this render. A view calls no hook.
export interface ActionContext
  extends
    Pick<
      AppState,
      | "activeSessions"
      | "activeSessionsLoaded"
      | "agents"
      | "allRooms"
      | "invitesList"
      | "invitesLoaded"
      | "rooms"
      | "sessionContext"
      | "updateInfo"
      | "users"
    >,
    Pick<UiTranslator, "language" | "rich" | "t" | "tn"> {
  i18n: UiTranslator;
  isMobile: boolean;
  small: number;
  muted: ReturnType<typeof actionTextStyles>["muted"];
  blocker: ReturnType<typeof actionTextStyles>["blocker"];
  askingAgentId: string;
  // The member the ask is for, and their own record.
  memberUserId?: string;
  self?: UserView;
  // The asking agent's manager, and the line for a change to their reach.
  managerUserId?: string | null;
  managerLine: (userId: string) => ReactNode;
  memberById: (userId: string) => UserView | undefined;
  // Values with their label: a switch, any setting, an age in days.
  onOff: (on: boolean) => Value;
  setting: (value: unknown) => Value;
  olderThan: (days: number) => Value;
  // The settings that the state does not carry: the path, what it gave, and
  // the path whose read last ended.
  read: string | null;
  fetched: unknown;
  readEnded: string | null;
  // Reads that path again. It drops a call while a read is out.
  readAgain: () => void;
  phase: "idle" | "confirming" | "previewing" | "running" | "ran";
  // A prune's dry run.
  preview: PrunePlanWire | null;
  // When the card first drew.
  drawnAt: number;
  appOsUser?: AppOsUserReach;
  // A browser-access step: whether the viewer is its member, the browser, and
  // whether its value may be old.
  browserMember: boolean;
  browser?: MemberBrowserStatus["browsers"][number];
  stale: boolean;
  // A member-os-user step: the read, the run's result and the password.
  osView: MemberOsUserWire | null;
  osWarned: MemberOsUserWire["attempt"] | null;
  osResult: MemberOsUserWire["attempt"] | null;
  osPassword: string;
  setOsPassword: (password: string) => void;
  // Whether the viewer is the member the ask is for. A step on the viewer's
  // own accounts or devices is read and run only by them.
  isMember: boolean;
  // A push-device-off step: the device the member picked.
  pushPick: string | null;
  setPushPick: (deviceId: string) => void;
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
