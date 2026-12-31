// What the step-ask families share (server/step-asks.ts): the answers that
// refuse a step, and the family each kind belongs to. A family module
// imports only types from server/step-asks.ts, so no import goes back into
// the core at run time.

import type { ActionStepRequest, AskStep } from "../shared/types.ts";
import type { LogMessage } from "../shared/i18n/log-message.ts";
import type { PolicyFailure } from "./policy/core.ts";
import type { SecretScope } from "./secret-store.ts";
import { stepNameAllowed, type StepNameInput } from "./policy/step-asks.ts";
import type {
  StepFailure,
  StepRoute,
  StepRun,
  StepRunDeps,
} from "./step-asks.ts";

export const invalid = (message: string): StepFailure => ({
  ok: false,
  status: 400,
  code: "invalid_request",
  message,
});

export const notAllowed = (message: string): StepFailure => ({
  ok: false,
  status: 403,
  code: "member_not_allowed",
  message,
});

// The answer of a site when step.name made no choice (a bug, never a
// refusal).
export const uncheckedMember = (problem: PolicyFailure): StepFailure => ({
  ok: false,
  status: 500,
  code: problem.failure,
  message: "Isomux could not check the member",
});

// step.name at a site (server/policy/step-asks.ts): null when the member
// may be named, else that site's old answer (`deny`) or the 500 of a
// failure.
export function nameRefusal(
  input: StepNameInput,
  deny: () => StepFailure,
): StepFailure | null {
  const named = stepNameAllowed(input);
  if (named === true) return null;
  return named === false ? deny() : uncheckedMember(named);
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Each key of `set` has its value in `now`.
export const allSet = (set: object, now: Record<string, unknown>): boolean =>
  Object.entries(set).every(([key, value]) => now[key] === value);

// The integrations scope of a step that stores its own: the office's, or the
// member's it names (null: a personal one with no owner, which nothing
// stores).
export function stepScope(step: {
  scope: "personal" | "office";
  ownerUserId?: string;
}): SecretScope | null {
  if (step.scope === "office") return { kind: "office" };
  return step.ownerUserId ? { kind: "user", userId: step.ownerUserId } : null;
}

export const unknownMember = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_member",
  message: "no member with this username",
});
export const unknownSession = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_session",
  message: "no live session of this member with this prefix",
});
// No route of the member with this id: the same answer for another
// member's.
export const unknownRoute = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_route",
  message: "this member has no route with this id",
});
export const unknownRoom = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_room",
  message: "no room with this id that you can reach",
});

export const ownerHasAllRooms = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "owner_has_all_rooms",
  message: "an office owner reaches every room",
});
// A token that is gone and one the member may not revoke answer alike.
export const unknownToken = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_token",
  message: "no live API token with this id that this member can revoke",
});
// Also a secret made again under the name since the create.
export const unknownSecret = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_secret",
  message: "no secret with this name in this scope",
});
export const ownerHasNoPack = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "owner_has_no_pack",
  message: "an office owner cannot have a permission pack",
});

// The first route of an action step whose target the create found: the
// one the member's authorization is judged on.
export function firstRoute<S extends AskStep>(
  routeOf: (step: S, memberUserId: string) => StepRun | null,
  step: S,
  memberUserId: string,
): StepRoute {
  const run = routeOf(step, memberUserId);
  if (!run?.ok || run.routes.length === 0)
    throw new Error(`step ${step.kind}: no route`);
  return run.routes[0];
}

export type StepFamilyName =
  "links" | "members" | "credentials" | "office" | "messaging" | "sign-in";

// The module that holds each kind's checks. A new kind goes here, in
// STEP_KEYS (server/step-asks.ts) and in its family's module: the type
// refuses a kind with no family or with two.
export const STEP_FAMILY = {
  "provider-sign-in": "links",
  "mcp-sign-in": "links",
  "browser-pairing": "links",
  "browser-access": "links",
  "github-link": "links",
  "agent-access": "members",
  "member-room": "members",
  "member-role": "members",
  "member-pack": "members",
  "member-preferences": "members",
  "member-view": "members",
  "room-order": "members",
  "member-avatar": "members",
  "member-os-user": "members",
  "member-remove": "members",
  "member-restore": "members",
  "member-purge": "members",
  "sign-in-link": "credentials",
  "member-sessions": "credentials",
  "sign-in-links-revoke": "credentials",
  "sign-in-link-extend": "credentials",
  "member-email": "credentials",
  "session-revoke": "credentials",
  "provider-remove": "credentials",
  "push-device-off": "credentials",
  "api-token": "credentials",
  "api-token-revoke": "credentials",
  "secret-delete": "credentials",
  "office-settings": "office",
  "backup-settings": "office",
  "office-access": "office",
  "office-update": "office",
  "storage-prune": "office",
  "storage-compress": "office",
  "storage-retention": "office",
  "app-public": "office",
  "instructions-line": "office",
  "discord-route": "messaging",
  "telegram-route": "messaging",
  "whatsapp-route": "messaging",
  "messaging-route": "messaging",
  "messaging-route-delete": "messaging",
  "messaging-disconnect": "messaging",
  "email-sign-in": "sign-in",
  "mail-settings": "sign-in",
  "mail-remove": "sign-in",
  "company-sign-in": "sign-in",
  "company-accounts-only": "sign-in",
  "company-access": "sign-in",
  "company-account-remove": "sign-in",
  "company-account-mark": "sign-in",
} as const satisfies Record<AskStep["kind"], StepFamilyName>;

// The steps of one family.
export type FamilyStep<F extends StepFamilyName> = Extract<
  AskStep,
  {
    kind: {
      [K in AskStep["kind"]]: (typeof STEP_FAMILY)[K] extends F ? K : never;
    }[AskStep["kind"]];
  }
>;

// What the core's create passes to a family's complete, after it checked
// the kind, the keys and the scope.
export interface CompleteInput {
  agentId?: string;
  roomId: string;
  managerUserId: string | null;
  memberUserId: string;
  // `step.scope`, personal when absent.
  scope: unknown;
}

// A done step whose ask stays open (task 34574d6e): its command goes on
// (`at` null), or it ended with a result the member has not seen, stamped
// `at`, and what the line of the agent that asked says of it (null when that
// agent may not have it).
export type StepHold =
  { at: null } | { at: number; result: (agentId: string) => StepResult | null };

// How the command of a done step ended: it warned, or it failed after the
// change. `output` is its own words, "" when it gave none.
export interface StepResult {
  ended: "warned" | "failed";
  output: string;
}

// One family's part of each step-ask operation (server/step-asks.ts says
// what each does). An operation a family leaves out answers as the core's
// default: no route, no refusal, no target name, no times.
export interface StepFamily<S extends AskStep> {
  complete(
    body: Record<string, unknown>,
    kind: S["kind"],
    input: CompleteInput,
  ): { ok: true; step: AskStep } | StepFailure;
  isDone(step: S, memberUserId: string, since: number | null): Promise<boolean>;
  // Why the ask of a done step stays open, or null. `since` as in isDone.
  held?(step: S, since: number): StepHold | null;
  // `result`: a hold's, once the member saw it.
  doneLine(step: S, target: string, result?: StepResult | null): LogMessage;
  targetName?(step: S): string;
  routeOf?(
    step: S,
    memberUserId: string,
    callerSessionIdHash?: string,
    pick?: unknown,
  ): StepRun | null;
  actionRefusal?(
    step: Extract<ActionStepRequest, S>,
    askingAgentId: string | undefined,
    memberUserId: string,
    runs: StepRunDeps,
  ): StepFailure | null;
  stateTimes?(step: S, memberUserId: string, runs: StepRunDeps): number[];
  // The create's checks: right after complete, and after the done check.
  afterComplete?(step: S): StepFailure | null;
  afterDone?(step: S): Promise<StepFailure | null>;
}
