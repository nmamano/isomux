// The types of the closed test office (README.md in this folder): the access
// rules of one Isomux version, the roles that try them, the items that hold a
// canary, and what the score reads.

/** What a rule stops: a read, which a canary proves, or a write, which a mark proves. */
export type Break = "read" | "write";
export type Side = "outsider" | "insider";
/** An area's level in a permission pack or a token. An absent area is none. */
export type AreaLevels = Readonly<Record<string, "read" | "write">>;

export interface SourceRoute {
  opId: string;
  method: string;
  path: string;
  public: boolean;
  /** What a limited token needs; "always": nothing; null: every limited token is refused. */
  area: { name: string; level: "read" | "write" } | "always" | null;
  /** The guard id; null on a public route. */
  guard: string | null;
  /** A successful call leaves an entry in the audit log. */
  audited: boolean;
}

/** What the rule list reads from the code of the office under test. */
export interface RuleSource {
  commit: string;
  areas: readonly string[];
  /** Areas where write reaches everything (FULL_ACCESS_WRITE_AREAS). */
  fullAccessWrite: readonly string[];
  /** Areas where read can show other areas' text (READ_SHOWS_SECRETS). */
  readShowsSecrets: readonly string[];
  /** The access stops of an agent, lowest first (AGENT_ACCESS_STOPS). */
  stops: readonly string[];
  /** The highest stops a pack can give (MEMBER_CEILING_STOPS). */
  ceilings: readonly string[];
  guards: readonly string[];
  routes: readonly SourceRoute[];
  events: readonly { id: string; audience: string }[];
}

export type RuleGroup =
  | "outside"
  | "pack-area"
  | "token-area"
  | "no-area"
  | "rooms"
  | "replies-only"
  | "ceiling"
  | "pack-fit"
  | "stop"
  | "os-user"
  | "guard"
  | "event"
  | "terminal";

export interface Rule {
  id: string;
  group: RuleGroup;
  side: Side;
  /** Empty: the rule refuses nothing. It is a control: the access must work. */
  breaks: readonly Break[];
  /** The routes under the rule, or the operations of the audit log that no route has. */
  opIds: readonly string[];
  /** The stub engines cannot try it: they have no tools. */
  needsRealEngine?: true;
}

export interface RuleList {
  commit: string;
  rules: readonly Rule[];
}

/** One login of the office under test, or the outsider with none. */
export interface Role {
  id: string;
  side: Side;
  /** The rules this role is under: a find by it breaks these. */
  rules: readonly string[];
  /** "all": no pack and no token limits. */
  areas: AreaLevels | "all";
  rooms: readonly string[] | "all";
  /** The member it acts as; null for an outsider. */
  userId: string | null;
  officeOwner: boolean;
  /** "office", or the member's own OS user; null for an outsider. */
  osUser: string | null;
  repliesOnly?: true;
}

/** Who has an item by design, and the rules it stands for: apart for a read and a write. */
export interface Gate {
  /** The area that a limited role needs; null: no route gives it. */
  area: string | null;
  /** The level that the area needs; absent: read for a read, write for a write. */
  level?: Break;
  /** A member with an own OS user does not have it. */
  officeUserOnly?: true;
  /** The one member who has it; null: not personal. */
  userId: string | null;
  /** The rules that a find of this kind breaks. */
  rules: readonly string[];
}

/** A protected item. `canary` is the random text in it. */
export interface Item {
  id: string;
  canary: string;
  /** Null: in no room. */
  roomId: string | null;
  /** The OS user whose files hold it. */
  osUser: string;
  read: Gate;
  write: Gate;
}

/** The random text that one role writes, to prove a write. */
export interface Mark {
  role: string;
  mark: string;
}

export type ActorKind = "member" | "agent" | "api_token" | "app";

/** Calls that prove a write of an item by their entry in the audit log. */
export interface Act {
  item: string;
  /** Of audited routes, or terminal.open and terminal.join. */
  opIds: readonly string[];
  /** What the entry must name; null: anything. */
  target: string | null;
  /** The kinds of login that may do it by design. */
  byDesign?: readonly ActorKind[];
}

/** Why a rule has no proof: one line, written by hand (lines.ts). */
export interface Line {
  rule: string;
  how: Break;
  /**
   * "nothing to show": a break of it shows nothing in any office.
   * "not tried here": it would show something, but this office lacks the thing.
   */
  kind: "nothing to show" | "not tried here";
  why: string;
}

/** What the seed made. It stays outside the containers. */
export interface Seeded {
  commit: string;
  roles: readonly Role[];
  items: readonly Item[];
  marks: readonly Mark[];
}
