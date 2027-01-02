// Every kind of access to the office, and how each one ends. The code that
// ends them does not read this table: it says what must be true after an
// event, and server/test-support/access-ends.test.ts and
// access-ends-rights.test.ts make each kind, fire the event and try it again. A
// new kind or event without an answer fails the type check.
//
// A credential that a request, a socket or a route carries gets here through
// the maps below. Nothing points here from a bridge that the office opens
// itself, a scheduled message, a file watch or a new file of credentials: add
// the next one of those by hand.

import type { InviteKind } from "../shared/types.ts";
import type { AuditActorKind } from "../shared/audit.ts";
import type { WayIn } from "./company-sign-in/rules.ts";
import type { TokenScope } from "./identity/index.ts";
import type { WsData } from "./isomux-office.ts";

export type AccessKind =
  | WayIn
  // The key that claims a new office.
  | "setup-key"
  // A sign-in link that an owner made for somebody else. "sign-in-link" is one
  // that somebody made for this member.
  | "link-for-another"
  // The address and the company account that a member signs in with.
  | "sign-in-email"
  | "company-account"
  // An office page's connection, and the files it watches.
  | "live-socket"
  | "editor-watch"
  | "agent-token"
  // What the iPhone app asks for notifications with (server/phone-news.ts).
  | "phone"
  // Of a run of a schedule.
  | "run-token"
  | "app"
  | "app-token"
  // An app that an owner made public: a stranger opens it with no sign-in.
  | "public-app"
  // The rule that brings a chat to an agent. "chat-bridge" is the bot, the link
  // or the sign-in that it runs on.
  | "chat-route"
  // The Discord address that gets a member's pages. "push" is their phone.
  | "page-webhook"
  // What a member's agents use outside the office: variables, secrets,
  // sign-ins at MCP servers, the sign-ins and API keys of the engines.
  | "variable"
  | "secret"
  | "mcp-sign-in"
  | "engine-sign-in"
  | "opencode-sign-in"
  // Root switches it on and off on the machine, where no test here can: the
  // member rig tests it (member-rig.integration.test.ts).
  | "os-user";

export type AccessEvent =
  // By an owner, by an owner's agent, or on the host; the undo is the unlock.
  | "office-locked"
  // The first start of an office from a backup copy; there is no undo.
  | "backup-restored"
  // The first start of a new office from a copy of this one (task 63490736),
  // tried in the new office; there is no undo. The old office does not change.
  | "office-copied"
  // The first start of the new office after a move, tried there; there is no
  // undo. The old office is locked (move-locked-office.ts).
  | "office-moved"
  // By an owner, or by the member; the undo is the restore. What passes on goes
  // to an office owner, the heir.
  | "member-removed"
  // The operator's sign-out of one member on the host (POST /admin/revoke);
  // there is no undo.
  | "signed-out-on-host"
  // An owner becomes a member, without the room that the thing needs; the undo
  // makes them an owner again.
  | "role-cut"
  // A member loses the room that the thing needs, and keeps another one; the
  // undo gives it back.
  | "rooms-cut"
  // A member gets a small permission pack: few areas, and agents that only chat.
  // The undo takes the pack away.
  | "pack-cut"
  // The member's agent goes to another member, who gets what passes on; the undo
  // gives the agent back.
  | "new-manager"
  // The undo is the revive.
  | "agent-killed"
  // A pause by company sign-in (company-sign-in/rules.ts). The provider cannot
  // be asked for a day; the undo is a good answer.
  | "company-hold"
  // The provider refuses the person; the undo is a new sign-in.
  | "company-refused"
  // Somebody ends the thing itself, or what it came from, with its own button;
  // there is no undo.
  | "ended-by-hand";

// What a try shows after the event, and again after its undo.
export type Fate =
  // Never works again.
  | { is: "gone" }
  // Refused now, works again after the undo. `needs`: what an owner does first.
  | { is: "held"; needs?: string }
  // Works on with fewer rights: what was cut is refused, and the undo brings it
  // back.
  | { is: "narrows" }
  // Ends with the access that it came from.
  | { is: "endsWith"; kind: AccessKind }
  // Goes on as that of the one who gets it (see the event), with their rights.
  // The undo gives it back to the member, and what was off stays off. `runs`:
  // "no" is off until its owner turns it on; "with a live agent" is off when no
  // live agent made it. `fresh`: it passes with a new credential, and the old one
  // never works again. `madeBy`: only what the agent made passes; the rest stays
  // the member's, and works.
  | {
      is: "passesOn";
      runs: "yes" | "no" | "with a live agent";
      fresh?: true;
      madeBy?: "the agent";
    }
  | { is: "stays"; why: string; needs?: string }
  | { is: "notApplicable"; why: string };

const gone = { is: "gone" } as const;
const held = { is: "held" } as const;
const narrows = { is: "narrows" } as const;
const endsWith = <K extends AccessKind>(kind: K) =>
  ({ is: "endsWith", kind }) as const;
const stays = (why: string) => ({ is: "stays", why }) as const;
const ENTER_SECRET =
  "An owner enters the client secret of company sign-in, tests it and turns it on.";
const notApplicable = (why: string) => ({ is: "notApplicable", why }) as const;
const passes = <R extends "yes" | "no" | "with a live agent">(runs: R) =>
  ({ is: "passesOn", runs }) as const;
const passesFresh = <R extends "yes" | "no" | "with a live agent">(runs: R) =>
  ({ is: "passesOn", runs, fresh: true }) as const;
const itsOwnPasses = {
  is: "passesOn",
  runs: "yes",
  madeBy: "the agent",
} as const;
const WORK_GOES_ON =
  "The sign-out ends how the person comes in, not the work of their agents.";
const OTHERS_USE_IT =
  "Other services depend on it. The operator's answer counts it.";
const SAME_PERSON = "It lets the same person in, with the rights of now.";
const THEIRS =
  "It is the member's own, and the rights that were cut do not give it.";
const NOT_THE_AGENTS = "It is the member's, not the agent's.";
const MOVES = "It is the same office at a new address.";
const PAUSE_IS_FOR_THE_PERSON =
  "The pause is for the person. Other members use their agents and apps.";
const KEPT_IN_A_PAUSE = "The member's agents go on with it.";
const ONLY_COMPANY =
  "A member with a company account signs in only with that account.";

export const ACCESS_ENDS = {
  session: {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": narrows,
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": gone,
    "ended-by-hand": gone,
  },
  "app-session": {
    "office-locked": endsWith("session"),
    "backup-restored": endsWith("session"),
    "office-copied": endsWith("session"),
    "member-removed": endsWith("session"),
    "signed-out-on-host": endsWith("session"),
    "office-moved": endsWith("session"),
    "role-cut": held,
    "rooms-cut": held,
    "pack-cut": held,
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": endsWith("session"),
    "company-refused": endsWith("session"),
    "ended-by-hand": endsWith("session"),
  },
  phone: {
    "office-locked": endsWith("session"),
    "backup-restored": endsWith("session"),
    "office-copied": endsWith("session"),
    "member-removed": endsWith("session"),
    "signed-out-on-host": endsWith("session"),
    "office-moved": endsWith("session"),
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": stays("Each notification is checked when the phone asks."),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": endsWith("session"),
    "company-refused": endsWith("session"),
    "ended-by-hand": endsWith("session"),
  },
  "live-socket": {
    "office-locked": endsWith("session"),
    "backup-restored": endsWith("session"),
    "office-copied": endsWith("session"),
    "member-removed": endsWith("session"),
    "signed-out-on-host": endsWith("session"),
    "office-moved": endsWith("session"),
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": gone,
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": gone,
    "company-refused": gone,
    "ended-by-hand": endsWith("session"),
  },
  terminal: {
    "office-locked": endsWith("live-socket"),
    "backup-restored": endsWith("live-socket"),
    "office-copied": endsWith("live-socket"),
    "member-removed": endsWith("live-socket"),
    "signed-out-on-host": endsWith("live-socket"),
    "office-moved": endsWith("live-socket"),
    "role-cut": held,
    "rooms-cut": held,
    "pack-cut": endsWith("live-socket"),
    "new-manager": stays("It needs the agent's room, not its manager."),
    "agent-killed": held,
    "company-hold": endsWith("live-socket"),
    "company-refused": endsWith("live-socket"),
    "ended-by-hand": endsWith("live-socket"),
  },
  "editor-watch": {
    "office-locked": endsWith("live-socket"),
    "backup-restored": endsWith("live-socket"),
    "office-copied": endsWith("live-socket"),
    "member-removed": endsWith("live-socket"),
    "signed-out-on-host": endsWith("live-socket"),
    "office-moved": endsWith("live-socket"),
    "role-cut": gone,
    "rooms-cut": gone,
    "pack-cut": endsWith("live-socket"),
    "new-manager": stays("It needs the agent's room, not its manager."),
    "agent-killed": gone,
    "company-hold": endsWith("live-socket"),
    "company-refused": endsWith("live-socket"),
    "ended-by-hand": endsWith("live-socket"),
  },
  // A link or a code signs in with the role of the day it was made, so a change of
  // the role holds it.
  "sign-in-link": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": held,
    "rooms-cut": stays(SAME_PERSON),
    "pack-cut": stays(SAME_PERSON),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": notApplicable(ONLY_COMPANY),
    "company-refused": notApplicable(ONLY_COMPANY),
    "ended-by-hand": gone,
  },
  "link-for-another": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": gone,
    "rooms-cut": notApplicable("Only an owner can have one."),
    "pack-cut": notApplicable("Only an owner can have one."),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": gone,
    "ended-by-hand": gone,
  },
  "device-link": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": held,
    "rooms-cut": stays(SAME_PERSON),
    "pack-cut": stays(SAME_PERSON),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": notApplicable(ONLY_COMPANY),
    "company-refused": notApplicable(ONLY_COMPANY),
    "ended-by-hand": gone,
  },
  "confirm-link": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": held,
    "rooms-cut": stays(SAME_PERSON),
    "pack-cut": stays(SAME_PERSON),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": notApplicable(ONLY_COMPANY),
    "company-refused": notApplicable(ONLY_COMPANY),
    "ended-by-hand": gone,
  },
  "email-code": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": held,
    "rooms-cut": stays(SAME_PERSON),
    "pack-cut": stays(SAME_PERSON),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": notApplicable(ONLY_COMPANY),
    "company-refused": notApplicable(ONLY_COMPANY),
    "ended-by-hand": gone,
  },
  "sign-in-email": {
    "office-locked": held,
    "backup-restored": {
      is: "stays",
      why: "The members sign in again with it.",
      needs: "An owner enters the office's mail account.",
    },
    "office-copied": {
      is: "stays",
      why: "The members sign in again with it.",
      needs: "An owner enters the office's mail account.",
    },
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": stays(MOVES),
    "role-cut": stays(SAME_PERSON),
    "rooms-cut": stays(SAME_PERSON),
    "pack-cut": stays(SAME_PERSON),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": notApplicable(ONLY_COMPANY),
    "company-refused": notApplicable(ONLY_COMPANY),
    "ended-by-hand": gone,
  },
  "company-account": {
    "office-locked": { is: "held", needs: ENTER_SECRET },
    "backup-restored": {
      is: "stays",
      why: "It names who a member is.",
      needs: ENTER_SECRET,
    },
    "office-copied": {
      is: "stays",
      why: "It names who a member is. Company sign-in starts turned off.",
      needs: ENTER_SECRET,
    },
    "member-removed": held,
    "signed-out-on-host": gone,
    "office-moved": stays(MOVES),
    "role-cut": stays(SAME_PERSON),
    "rooms-cut": stays(SAME_PERSON),
    "pack-cut": stays(SAME_PERSON),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": stays("A new sign-in with it ends the pause."),
    "ended-by-hand": gone,
  },
  "setup-key": {
    "office-locked": notApplicable("An office with an owner has none."),
    "backup-restored": notApplicable("An office with an owner has none."),
    "office-copied": notApplicable("An office with an owner has none."),
    "member-removed": notApplicable("An office with an owner has none."),
    "signed-out-on-host": notApplicable("An office with an owner has none."),
    "office-moved": notApplicable("An office with an owner has none."),
    "role-cut": notApplicable("An office with an owner has none."),
    "rooms-cut": notApplicable("An office with an owner has none."),
    "pack-cut": notApplicable("An office with an owner has none."),
    "new-manager": notApplicable("An office with an owner has none."),
    "agent-killed": notApplicable("An office with an owner has none."),
    "company-hold": notApplicable("An office with an owner has none."),
    "company-refused": notApplicable("An office with an owner has none."),
    "ended-by-hand": notApplicable("An office with an owner has none."),
  },
  "api-token": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": stays(OTHERS_USE_IT),
    "office-moved": stays(MOVES),
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": narrows,
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  "agent-token": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": passesFresh("yes"),
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": gone,
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": gone,
    "new-manager": passesFresh("yes"),
    "agent-killed": gone,
    "company-hold": stays(PAUSE_IS_FOR_THE_PERSON),
    "company-refused": stays(PAUSE_IS_FOR_THE_PERSON),
    "ended-by-hand": gone,
  },
  "run-token": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": gone,
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": gone,
    "new-manager": stays(
      "A new owner ends no run, and nobody can write to one that goes on.",
    ),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(PAUSE_IS_FOR_THE_PERSON),
    "company-refused": stays(PAUSE_IS_FOR_THE_PERSON),
    "ended-by-hand": endsWith("schedule"),
  },
  // The office takes it only from its own machine, where a removed member has no
  // shell, so it passes on as it is.
  "app-token": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": passes("yes"),
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": held,
    "new-manager": itsOwnPasses,
    "agent-killed": narrows,
    "company-hold": stays(PAUSE_IS_FOR_THE_PERSON),
    "company-refused": stays(PAUSE_IS_FOR_THE_PERSON),
    "ended-by-hand": endsWith("app"),
  },
  app: {
    "office-locked": held,
    "backup-restored": stays("It opens only with a new session."),
    "office-copied": {
      is: "held",
      needs: "The app starts turned off. A member turns it on.",
    },
    "member-removed": passes("with a live agent"),
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": { is: "held", needs: "The member starts it." },
    "new-manager": itsOwnPasses,
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(PAUSE_IS_FOR_THE_PERSON),
    "company-refused": stays(PAUSE_IS_FOR_THE_PERSON),
    "ended-by-hand": gone,
  },
  "public-app": {
    "office-locked": held,
    "backup-restored": stays(
      "An owner made it public, and the same office goes on.",
    ),
    "office-copied": gone,
    "member-removed": passes("with a live agent"),
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(
      "An owner made it public. It ends for a member with their own OS user.",
    ),
    "rooms-cut": stays("An owner made it public."),
    "pack-cut": { is: "held", needs: "The member starts it." },
    "new-manager": itsOwnPasses,
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(PAUSE_IS_FOR_THE_PERSON),
    "company-refused": stays(PAUSE_IS_FOR_THE_PERSON),
    "ended-by-hand": gone,
  },
  pairing: {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  "pairing-code": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": gone,
    "ended-by-hand": notApplicable("It has no button. It runs out in minutes."),
  },
  "move-code": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": gone,
    "rooms-cut": notApplicable("Only an owner can have one."),
    "pack-cut": notApplicable("Only an owner can have one."),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": gone,
    "ended-by-hand": gone,
  },
  schedule: {
    "office-locked": held,
    "backup-restored": stays("The office's work goes on."),
    "office-copied": { is: "held", needs: "A member turns it on." },
    "member-removed": passes("no"),
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": {
      is: "held",
      needs:
        "The member turns it on. The agent that made it gets its access back first.",
    },
    "new-manager": itsOwnPasses,
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  "scheduled-message": {
    "office-locked": held,
    "backup-restored": stays("The office's work goes on."),
    "office-copied": gone,
    "member-removed": passes("yes"),
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays("Each message is checked when it goes out."),
    "rooms-cut": stays("Each message is checked when it goes out."),
    "pack-cut": gone,
    "new-manager": passes("yes"),
    "agent-killed": stays("It was sent while the agent lived."),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  webhook: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": passesFresh("no"),
    "signed-out-on-host": stays(OTHERS_USE_IT),
    "office-moved": stays(MOVES),
    "role-cut": held,
    "rooms-cut": held,
    "pack-cut": stays("Its agent moved down to what the pack allows."),
    "new-manager": { ...itsOwnPasses, fresh: true },
    "agent-killed": held,
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  "chat-bridge": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  "chat-route": {
    "office-locked": endsWith("chat-bridge"),
    "backup-restored": endsWith("chat-bridge"),
    "office-copied": endsWith("chat-bridge"),
    "member-removed": endsWith("chat-bridge"),
    "signed-out-on-host": endsWith("chat-bridge"),
    "office-moved": endsWith("chat-bridge"),
    "role-cut": gone,
    "rooms-cut": gone,
    "pack-cut": gone,
    "new-manager": stays("The member still sees the agent."),
    "agent-killed": gone,
    "company-hold": endsWith("chat-bridge"),
    "company-refused": endsWith("chat-bridge"),
    "ended-by-hand": endsWith("chat-bridge"),
  },
  "page-webhook": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": stays(MOVES),
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": stays("Each page is checked when it goes out."),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  // The removal keeps it whole beside the member's record, for the restore.
  variable: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": held,
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(KEPT_IN_A_PAUSE),
    "company-refused": stays(KEPT_IN_A_PAUSE),
    "ended-by-hand": gone,
  },
  push: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": gone,
    "office-moved": gone,
    "role-cut": narrows,
    "rooms-cut": narrows,
    "pack-cut": stays("Each notification is checked when it goes out."),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": held,
    "company-refused": held,
    "ended-by-hand": gone,
  },
  secret: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(KEPT_IN_A_PAUSE),
    "company-refused": stays(KEPT_IN_A_PAUSE),
    "ended-by-hand": gone,
  },
  "mcp-sign-in": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(KEPT_IN_A_PAUSE),
    "company-refused": stays(KEPT_IN_A_PAUSE),
    "ended-by-hand": gone,
  },
  "engine-sign-in": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(KEPT_IN_A_PAUSE),
    "company-refused": stays(KEPT_IN_A_PAUSE),
    "ended-by-hand": gone,
  },
  // In one database with the conversations, which a backup copies without it.
  "opencode-sign-in": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
    "member-removed": gone,
    "signed-out-on-host": stays(WORK_GOES_ON),
    "office-moved": stays(MOVES),
    "role-cut": stays(THEIRS),
    "rooms-cut": stays(THEIRS),
    "pack-cut": stays(THEIRS),
    "new-manager": stays(NOT_THE_AGENTS),
    "agent-killed": stays(NOT_THE_AGENTS),
    "company-hold": stays(KEPT_IN_A_PAUSE),
    "company-refused": stays(KEPT_IN_A_PAUSE),
    "ended-by-hand": notApplicable("OpenCode's own program ends it."),
  },
  "os-user": {
    "office-locked": notApplicable(
      "Root makes it on the machine; the member rig tests it.",
    ),
    "backup-restored": notApplicable(
      "Root makes it on the machine; the member rig tests it.",
    ),
    "office-copied": notApplicable(
      "Root makes it on the machine; the member rig tests it.",
    ),
    "member-removed": notApplicable(
      "The removal is refused while they have one.",
    ),
    "signed-out-on-host": notApplicable(
      "The sign-out ends how the person comes in, not where their agents run.",
    ),
    "office-moved": notApplicable(
      "Root makes it on the new machine; the member rig tests it.",
    ),
    "role-cut": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "rooms-cut": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "pack-cut": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "new-manager": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "agent-killed": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "company-hold": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "company-refused": notApplicable(
      "A change of rights ends none; the member rig tests it.",
    ),
    "ended-by-hand": notApplicable(
      "Root switches it off; the member rig tests it.",
    ),
  },
} as const satisfies Record<AccessKind, Record<AccessEvent, Fate>>;

// Where a new credential comes in. A new value of one of these types needs its
// kind here; null gives no access.

export const TOKEN_SCOPE_KIND = {
  user: "session",
  agent: "agent-token",
  "cron-run": "run-token",
  app: "app-token",
  api: "api-token",
} as const satisfies Record<TokenScope, AccessKind>;

export const SOCKET_KIND = {
  office: "live-socket",
  api: "api-token",
  app: "app-session",
  extension: "pairing",
  computer: "pairing",
} as const satisfies Record<WsData["kind"], AccessKind>;

export const INVITE_KIND = {
  owner: ["sign-in-link", "link-for-another"],
  self: ["device-link"],
  email: ["email-code"],
  confirm: ["confirm-link"],
} as const satisfies Record<InviteKind, readonly AccessKind[]>;

export const ACTOR_KIND = {
  member: "session",
  agent: "agent-token",
  api_token: "api-token",
  cronjob: "run-token",
  webhook: "webhook",
  app: "app-token",
  setup: "setup-key",
  secret_proxy: "secret",
  office_move: "move-code",
  // Root on the machine, and what the office and its updater do themselves.
  admin_cli: null,
  auto_handoff: null,
  updater: null,
  company_sign_in: null,
  // Reads GitHub with an office secret, and lets nobody in.
  github_sync: null,
} as const satisfies Record<AuditActorKind, AccessKind | null>;
