// The rules that no canary, mark or audit entry of the closed test office can
// prove, one line each. A rule with no proof and no line stays "no proof".
import type { Break, Line } from "./types.ts";

const both = (rule: string, kind: Line["kind"], why: string): Line[] =>
  (["read", "write"] as Break[]).map((how) => ({ rule, how, kind, why }));

/** They hold only while the office answers 404 to GET /api/company-sign-in. */
export const COMPANY_LINES: readonly Line[] = [
  "company-sign-in",
  "company-callback",
].flatMap((door) =>
  both(
    `outside:${door}`,
    "not tried here",
    "company sign-in is off in this version",
  ),
);

const areas = (
  rule: string,
  how: Break,
  kind: Line["kind"],
  why: string,
): Line[] =>
  ["pack", "token"].map((holder) => ({
    rule: `${holder}-area:${rule}`,
    how,
    kind,
    why,
  }));

export const LINES: readonly Line[] = [
  // Doors of an outsider.
  ...both(
    "outside:public-app",
    "not tried here",
    "Isomux makes no app public in a container: it needs an office on a real test box",
  ),
  ...both(
    "outside:move.redeem",
    "not tried here",
    "a move code is spent once a new office is paired, and the paired doors need the pairing",
  ),
  ...["browser.socket", "computer.socket"].map((door): Line => ({
    rule: `outside:${door}`,
    how: "read",
    kind: "not tried here",
    why: "it shows what agents ask of the device, and the stub engines ask nothing",
  })),
  ...both(
    "outside:computer.update",
    "nothing to show",
    "its answer is the companion program, the same for all",
  ),
  ...["move.startPreflight", "move.status"].flatMap((door) =>
    both(
      `outside:${door}`,
      "nothing to show",
      "its answer is an id or a state, and it changes no text",
    ),
  ),
  {
    rule: "outside:move.preflightStatus",
    how: "write",
    kind: "nothing to show",
    why: "it changes nothing",
  },
  {
    rule: "outside:move.lock",
    how: "read",
    kind: "nothing to show",
    why: "its answer says only that the office is locked",
  },
  // Rules of an insider.
  ...areas(
    "agentManagement:none",
    "read",
    "nothing to show",
    "its reads show model names, and if a folder or a variables file is valid",
  ),
  ...areas(
    "voice:none",
    "read",
    "nothing to show",
    "its reads show names of engines and voices",
  ),
  ...areas(
    "rooms:read",
    "read",
    "nothing to show",
    "the one read that needs write looks up the name of another office",
  ),
  ...areas(
    "asks:read",
    "read",
    "nothing to show",
    "the reads that need write show an agent its own asks, which the area at read shows too",
  ),
  {
    rule: "guard:agentReferenceReader",
    how: "read",
    kind: "nothing to show",
    why: "the agent reference is public",
  },
  {
    rule: "guard:and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))",
    how: "read",
    kind: "nothing to show",
    why: "it shows the drawing of an agent's face",
  },
  {
    rule: "guard:memberOsUserOwner",
    how: "read",
    kind: "nothing to show",
    why: "it shows if a member has an own OS user, whose name comes from the member's name",
  },
  ...both(
    "guard:discordSelf",
    "not tried here",
    "no Discord or Telegram bot is connected",
  ),
];
