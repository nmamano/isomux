// The wire types of a copied office (task 63490736): the rows of the page
// "Finish the copy".

/** What a row of the page asks for. */
export type CopyRowKind =
  | "secret"
  | "variable"
  | "mcp-server"
  | "provider"
  | "mail"
  | "company-sign-in"
  | "discord-bot"
  | "telegram-bot"
  | "gmail"
  | "whatsapp"
  | "pager-webhook"
  | "webhook"
  | "api-token"
  | "browser"
  | "computer"
  | "schedule"
  | "app"
  | "folder"
  | "os-user";

/** The office's, or one member's. */
export type CopyOwner = { kind: "office" } | { kind: "user"; userId: string };

/** What the copy turned off, by id, and what it could not read. */
export interface CopyPaused {
  /** Schedules and webhooks by id, apps by name: those that were on. */
  schedules: { id: string; name: string }[];
  /** public: anyone could open it in the old office. Absent also in a file
   *  from before this mark. */
  apps: { name: string; createdAt: number; public?: true }[];
  webhooks: { id: string; name: string }[];
  /** State files that did not parse, set aside: their names now. Nothing of
   *  them runs, and nothing of them is in the office. */
  setAside: { file: string; aside: string }[];
}

/** An MCP server that the copy left out, as the page makes it again. The
 *  address is typed: only its origin came along. */
export interface CopyMcpServer {
  name: string;
  /** scheme://host[:port], nothing after it. */
  origin: string;
  /** The name of the secret it signs in with. */
  secret: string | null;
  note?: string;
  /** It signs in with OAuth. clientId only for a pasted client;
   *  clientSecret is the name of the secret that held its secret. */
  oauth?: { clientId?: string; clientSecret?: string };
}

/** One row of the page "Finish the copy". */
export interface CopyRow {
  /** Stable: "<kind>:<office | user id>:<name or target>". */
  id: string;
  kind: CopyRowKind;
  owner: CopyOwner;
  /** The secret, variable, server, provider id, bot, schedule, app, webhook
   *  or folder path. A token, browser or computer row: "". An os-user row: the
   *  member's user id. */
  name: string;
  /** schedule and webhook: its id. app: its name. */
  target?: string;
  /** api-token, browser, computer: what the old office had. folder: the names
   *  of the agents that use it. */
  names?: string[];
  mcp?: CopyMcpServer;
  /** An app that was public in the old office. The copy made it private. */
  wasPublic?: true;
  /** A bot's routes in the old office. `agent` is the name of an agent that is
   *  here, else its id. */
  routes?: { place: string; agent: string }[];
}

/** GET /api/copy-setup. An office that is no copy: empty lists. */
export interface CopySetupRes {
  /** The caller's open rows. An owner's also hold the office's. */
  rows: CopyRow[];
  /** Owners only: each other member with open rows. */
  members: { userId: string; left: number }[];
  /** Owners only: files that did not parse, and lists that were cut. */
  setAside: string[];
  cut: string[];
}
