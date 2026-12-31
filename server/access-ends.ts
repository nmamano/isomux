// Every kind of access to the office, and how each one ends. The code that
// ends them does not read this table: it says what must be true after an
// event, and server/test-support/access-ends.test.ts makes each kind, fires
// the event and tries it again. A new kind or event without an answer fails
// the type check.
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
  // What a member's agents use outside the office: secrets, sign-ins at MCP
  // servers, the sign-ins of the engines.
  | "secret"
  | "mcp-sign-in"
  | "engine-sign-in"
  | "opencode-sign-in"
  | "os-user";

export type AccessEvent =
  // By an owner, by an owner's agent, or on the host; the undo is the unlock.
  | "office-locked"
  // The first start of an office from a backup copy; there is no undo.
  | "backup-restored"
  // The first start of a new office from a copy of this one (task 63490736),
  // tried in the new office; there is no undo. The old office does not change.
  | "office-copied";

// What a try shows after the event, and again after its undo.
export type Fate =
  // Never works again.
  | { is: "gone" }
  // Refused now, works again after the undo. `needs`: what an owner does first.
  | { is: "held"; needs?: string }
  // Ends with the access that it came from.
  | { is: "endsWith"; kind: AccessKind }
  | { is: "stays"; why: string; needs?: string }
  | { is: "notApplicable"; why: string };

const gone = { is: "gone" } as const;
const held = { is: "held" } as const;
const endsWith = <K extends AccessKind>(kind: K) =>
  ({ is: "endsWith", kind }) as const;
const stays = (why: string) => ({ is: "stays", why }) as const;
const ENTER_SECRET =
  "An owner enters the client secret of company sign-in, tests it and turns it on.";
const notApplicable = (why: string) => ({ is: "notApplicable", why }) as const;

export const ACCESS_ENDS = {
  session: {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "app-session": {
    "office-locked": endsWith("session"),
    "backup-restored": endsWith("session"),
    "office-copied": endsWith("session"),
  },
  phone: {
    "office-locked": endsWith("session"),
    "backup-restored": endsWith("session"),
    "office-copied": endsWith("session"),
  },
  "live-socket": {
    "office-locked": endsWith("session"),
    "backup-restored": endsWith("session"),
    "office-copied": endsWith("session"),
  },
  terminal: {
    "office-locked": endsWith("live-socket"),
    "backup-restored": endsWith("live-socket"),
    "office-copied": endsWith("live-socket"),
  },
  "editor-watch": {
    "office-locked": endsWith("live-socket"),
    "backup-restored": endsWith("live-socket"),
    "office-copied": endsWith("live-socket"),
  },
  "sign-in-link": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "device-link": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "confirm-link": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "email-code": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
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
  },
  "setup-key": {
    "office-locked": notApplicable("An office with an owner has none."),
    "backup-restored": notApplicable("An office with an owner has none."),
    "office-copied": notApplicable("An office with an owner has none."),
  },
  "api-token": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "agent-token": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "run-token": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "app-token": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  app: {
    "office-locked": held,
    "backup-restored": stays("It opens only with a new session."),
    "office-copied": {
      is: "held",
      needs: "The app starts turned off. A member turns it on.",
    },
  },
  pairing: {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "pairing-code": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "move-code": {
    "office-locked": gone,
    "backup-restored": gone,
    "office-copied": gone,
  },
  schedule: {
    "office-locked": held,
    "backup-restored": stays("The office's work goes on."),
    "office-copied": { is: "held", needs: "A member turns it on." },
  },
  "scheduled-message": {
    "office-locked": held,
    "backup-restored": stays("The office's work goes on."),
    "office-copied": gone,
  },
  webhook: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "chat-bridge": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  push: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  secret: {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "mcp-sign-in": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  "engine-sign-in": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
  },
  // In one database with the conversations, which a backup copies without it.
  "opencode-sign-in": {
    "office-locked": held,
    "backup-restored": gone,
    "office-copied": gone,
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
  owner: "sign-in-link",
  self: "device-link",
  email: "email-code",
  confirm: "confirm-link",
} as const satisfies Record<InviteKind, AccessKind>;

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
