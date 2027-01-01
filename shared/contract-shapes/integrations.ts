// Integrations request and wire shapes: variables, connections, connection
// tests, secrets, sudo requests, MCP servers, the pager and Web Push.
// Re-exported by shared/contract-shapes.ts.
import type { ExchangeSpec, SecretForm } from "../secret-hosts.ts";
import type { EnvVariableSource, PagerDeliveryFailure } from "../types.ts";

// `notes`: the usage note of each variable that has one (integrations A4).
export type UserEnvRes = {
  mode: "managed";
  values: Record<string, string>;
  notes?: Record<string, string>;
};

// Owner-only member connections. These explicit projections exclude variable
// values, provider account labels, directory facts, and probe errors.
export type MemberProviderStatus = {
  provider: "claude" | "codex";
  status: "connected" | "not_connected" | "unknown";
};
export type UserEnvNamesRes = {
  names: string[];
  // A name with no note has no key.
  notes: Record<string, string>;
  providers: MemberProviderStatus[];
};

// GET /api/me/opencode: OpenCode's state for the caller's agents. freeLimitAt:
// when an agent of this office last met OpenCode's free usage limit, which is
// per network, while that is younger than OPENCODE_FALLBACK_RETRY_MS; else
// null. keySource: where the caller's agents get OPENCODE_API_KEY, or null.
export type OpenCodeStatusRes = {
  freeLimitAt: number | null;
  keySource: EnvVariableSource | null;
};

// GET /api/office/env/names: the office variables' names and notes, for
// members too. Never a value.
export type OfficeEnvNamesRes = {
  variables: { name: string; note: string | null }[];
};

// The integrations list (GET /api/me/connections): every connection the
// caller's agents can use, names only. A variable never carries its value.
// Office variables reach every member, names and notes only (Nil, ruling 2,
// 2026-10-13). claudeConnectors has one entry per Claude sign-in with a
// claude.ai login: seenAt null means no Claude turn on that sign-in since the
// server started, names [] with a seenAt means it really has none.
export type ConnectionScope = "office" | "personal";
export type ConnectionsListRes = {
  // `note` on variables, MCP servers and secrets: the member's usage note for
  // agents (A4). Absent from servers before A4.
  variables: { scope: ConnectionScope; name: string; note?: string | null }[];
  signIns: {
    scope: ConnectionScope;
    engine: "claude" | "codex";
    account: string | null;
  }[];
  claudeConnectors: {
    scope: ConnectionScope;
    seenAt: number | null;
    names: string[];
    // Each name's status from the last after-turn status read; a name with
    // no entry has not been read yet. Absent from servers before A3. `tools`
    // is the tool count the read saw, absent when it reported none.
    statuses?: { name: string; status: McpServerStatus; tools?: number }[];
  }[];
  // Remote MCP servers Isomux gives every engine. The host only: the path of
  // some hosted servers carries the token. `secret` is the credential's name,
  // null for an office server when the caller is not an owner. `overridden`:
  // the caller's own server with the same name replaces this office one.
  mcpServers: {
    scope: ConnectionScope;
    name: string;
    host: string;
    credential: boolean;
    secret: string | null;
    problem: McpServerProblem | null;
    overridden: boolean;
    note?: string | null;
    // Signs in through the MCP authorization flow (integrations A2b).
    oauth?: boolean;
  }[];
  // MCP servers set in Claude itself, as the caller's Claude sessions last
  // reported them: user settings, or a project's .mcp.json in `folder`.
  // `signIn`: for a user or local server, the caller's sign-in whose Claude
  // config directory holds it; null for a project server (it belongs to the
  // folder) and for a directory neither sign-in uses now. Absent from older
  // servers.
  engineMcpServers: {
    engine: "claude";
    name: string;
    source: "user" | "project" | "local";
    folder: string | null;
    signIn?: ConnectionScope | null;
    // Null until an after-turn status read; absent from servers before A3.
    status?: McpServerStatus | null;
    tools?: number;
  }[];
  // Secrets, names and hosts only, office ones for every member. `test` names
  // the identity check a Test runs, null when there is none or when the
  // caller may not run it (an office secret, for a member). Absent from
  // servers before A3.
  secrets?: {
    scope: ConnectionScope;
    name: string;
    hosts: string[];
    test: SecretTestKind | null;
    note?: string | null;
  }[];
};

// GET /api/agent-connections (A4): the connections the calling agent gets,
// with their usage notes. Never a value, a URL path or a secret name.
// `engineName` is the MCP server's name in the agent's tools.
export type AgentConnectionKind = "variable" | "secret" | "mcp-server";
export interface AgentConnectionWire {
  kind: AgentConnectionKind;
  scope: ConnectionScope;
  name: string;
  engineName?: string;
  hosts: string[];
  note: string | null;
  // A secret's form: where the agent puts the placeholder (the header, or
  // the web address parameter of the query form).
  form?: SecretForm;
  // A secret with a token exchange (task 124eb47e): the proxy sends a token
  // it gets from this host, not the stored value.
  exchange?: { host: string };
}
export interface AgentConnectionsRes {
  connections: AgentConnectionWire[];
}

// An MCP server's status as Claude reports it (the SDK's closed set).
export const MCP_SERVER_STATUSES = [
  "connected",
  "failed",
  "needs-auth",
  "pending",
  "disabled",
] as const;
export type McpServerStatus = (typeof MCP_SERVER_STATUSES)[number];

// One of the set above, or null for any other value.
export function knownMcpStatus(value: unknown): McpServerStatus | null {
  return (MCP_SERVER_STATUSES as readonly unknown[]).includes(value)
    ? (value as McpServerStatus)
    : null;
}

// Connection tests (integrations A3). A result names hosts only: never a
// credential, a URL path or a query, and no text the service wrote except the
// account or server name, which the server checks first.
export const SECRET_TEST_KINDS = ["github", "stripe", "fly"] as const;
export type SecretTestKind = (typeof SECRET_TEST_KINDS)[number];
export type ConnectionTestReason =
  // 401: the service does not accept the credential.
  | "refused"
  // 401 from an MCP server registered with no credential.
  | "no_credential"
  // 403: the service knows the credential, but it cannot read the account.
  | "forbidden"
  // Another status that is not 2xx (in `status`).
  | "status"
  // 3xx: the test does not follow redirects.
  | "redirect"
  | "timeout"
  // No connection: DNS, TCP or TLS.
  | "unreachable"
  // An answer the test cannot read.
  | "unexpected"
  // The MCP server asks for an OAuth sign-in.
  | "needs_oauth"
  // Nothing to test: no identity check for the secret's hosts, or the MCP
  // server's secret is missing or does not list its host.
  | "not_testable";
export type ConnectionTestResult =
  | { ok: true; kind: "secret"; host: string; account: string | null }
  | {
      ok: true;
      kind: "mcp";
      host: string;
      server: string | null;
      tools: number;
    }
  | {
      ok: false;
      host: string | null;
      reason: ConnectionTestReason;
      status?: number;
    };
export interface ConnectionTestRes {
  result: ConnectionTestResult;
}

// Why a registered server is left out of agent sessions.
// An OAuth server with no access token: "sign_in" before the first sign-in,
// "sign_in_again" when its authorization server refused the refresh.
// "secret_exchange": the server's header is bound to a secret with a token
// exchange, which only the secret proxy runs.
export type McpServerProblem =
  | "secret_missing"
  | "secret_host"
  | "secret_exchange"
  | "sign_in"
  | "sign_in_again";

// `notes` absent keeps the notes of the names that remain.
export interface UserEnvReplaceReq {
  values: Record<string, string>;
  notes?: Record<string, string>;
}
// PUT /api/users/:username/env/:name. `note` absent keeps the saved note;
// null or "" clears it.
export interface UserEnvSetReq {
  value: string;
  note?: string | null;
}

// Secrets (internal-docs/secrets-design.md, section 1). Only Show
// (SecretValueRes) carries a value.
export interface SecretWire {
  name: string;
  hosts: string[];
  form: SecretForm;
  // The token exchange (task 124eb47e); absent when the value goes as is.
  exchange?: ExchangeSpec;
  createdAt: number;
  valueSetAt: number;
  updatedAt: number;
  note: string | null;
  // The live apps that read the raw value from their environment (task
  // c7007f8b). A grant whose app was deleted is not listed.
  apps: string[];
  // Present on a secret of a restored member: its value was deleted at the
  // removal (task 321e7b8e), and nothing reads it until a new one is set.
  needsValue?: true;
  // What else of the scope uses it (task 07fddc2a), in the full rows of the
  // list only. Absent when it could not be read.
  usedBy?: SecretUsedBy;
}
// The MCP servers that send the secret or keep their sign-in in it, and the
// open rooms whose GitHub issues link reads it (an office secret only).
export interface SecretUsedBy {
  mcpServers: string[];
  roomIds: string[];
}
export interface SecretListRes {
  secrets: SecretWire[];
}
export interface SecretCreateReq {
  name: string;
  value: string;
  hosts: string[];
  form: SecretForm;
  exchange?: ExchangeSpec;
  note?: string | null;
  // App names. Only a human caller may send them.
  apps?: string[];
}
export interface SecretRotateReq {
  value: string;
}
export interface SecretUpdateReq {
  hosts?: string[];
  form?: SecretForm;
  // null removes it. Only a human adds, changes or removes it.
  exchange?: ExchangeSpec | null;
  note?: string | null;
  // The whole new list. Only a human caller may add an app.
  apps?: string[];
}
export interface SecretRes {
  secret: SecretWire;
}
// Show (GET .../secrets/:name/value): the one response with a value. Only the
// secret's own member, or an owner for an office secret.
export interface SecretValueRes {
  value: string;
}
// GET /api/office/secrets: an owner gets SecretWire rows, a member this
// summary only (Nil, 2026-10-13).
export interface OfficeSecretSummaryWire {
  name: string;
  hosts: string[];
  note: string | null;
}
export interface OfficeSecretListRes {
  secrets: SecretWire[] | OfficeSecretSummaryWire[];
}

// Secret requests (secrets loop, B4). The agent proposes; the member saves
// the value with the hosts and form as edited on the card.
export interface SecretRequestReq {
  name: string;
  hosts: string[];
  form?: SecretForm;
  reason: string;
  scope?: "personal" | "office";
  // Absent: a secret. Which fields each kind takes: OPEN_KEYS in
  // server/secret-requests.ts.
  kind?: "secret" | "variable" | "mcp-server" | "discord-bot" | "telegram-bot";
  exchange?: ExchangeSpec;
  // The app that gets the secret.
  app?: string;
  // The username of the member who answers.
  member?: string;
  // The page where the member gets the value.
  link?: string;
  // An MCP server: its address, the name of its secret, its client.
  url?: string;
  secret?: string | null;
  oauth?: McpServerOAuthReq | null;
  // A Discord bot: the application the agent made.
  applicationId?: string;
}
export interface SecretRequestRes {
  requestId: string;
}
export interface SecretRequestSaveReq {
  value: string;
  hosts?: string[];
  form?: SecretForm;
  // null removes the proposed one.
  exchange?: ExchangeSpec | null;
  // The name of the member's own saved secret or variable, sent alone in
  // place of a value.
  copyFrom?: string;
}
export interface SecretRequestAnswerRes {
  name: string;
}

// Sudo requests (task 43a28eed). The agent asks; an office owner types the
// box account's password, and the server runs the command once with it.
export interface SudoRequestReq {
  command: string;
  reason: string;
  member?: string;
}
export interface SudoRequestRes {
  requestId: string;
}
export interface SudoRequestRunReq {
  password: string;
}
export interface SudoRequestAnswerRes {
  requestId: string;
}

// Remote MCP servers (integrations loop, A2). `secret` names a secret in the
// same scope; the editor's own list is the only response with the whole URL.
export interface McpServerWire {
  name: string;
  url: string;
  secret: string | null;
  createdAt: number;
  updatedAt: number;
  note: string | null;
  // The MCP authorization flow (integrations A2b): null for a server with a
  // static credential or none. `clientId` is the pasted or registered client.
  // `signedIn`: a refresh token is stored, also one that the authorization
  // server refused. `signInNeeded`: the member must sign in, for the first
  // time or again.
  oauth: {
    clientId: string | null;
    signedIn: boolean;
    signInNeeded: boolean;
  } | null;
}
// A pasted client; absent fields mean dynamic client registration.
export interface McpServerOAuthReq {
  clientId?: string;
  clientSecret?: string;
}
export interface McpServerListRes {
  servers: McpServerWire[];
}
// GET /api/office/mcp-servers: an owner gets McpServerWire rows, a member
// this summary only: the host, never the URL path (it can carry a token) or
// the credential's secret name.
export interface OfficeMcpServerSummaryWire {
  name: string;
  host: string;
  note: string | null;
}
export interface OfficeMcpServerListRes {
  servers:
    McpServerWire[] | OfficeMcpServerSummaryWire[] | AgentMcpServerWire[];
}
// A server as an agent reads it from the MCP server routes (Lead, 2026-10-14):
// the host in place of the URL, whose path or query can carry a token. An
// agent never receives a URL path; it can still set a whole URL.
export type AgentMcpServerWire = Omit<McpServerWire, "url"> & { host: string };
export interface AgentMcpServerListRes {
  servers: AgentMcpServerWire[];
}
export interface AgentMcpServerRes {
  server: AgentMcpServerWire;
}
export interface McpServerCreateReq {
  name: string;
  url: string;
  secret: string | null;
  note?: string | null;
  oauth?: McpServerOAuthReq | null;
}
export interface McpServerUpdateReq {
  url?: string;
  secret?: string | null;
  note?: string | null;
  oauth?: McpServerOAuthReq | null;
}
export interface McpServerRes {
  server: McpServerWire;
}
// The ask card a sign-in starts from (task e3d1bc63): the callback goes back
// to it.
export interface McpServerSignInReq {
  askId?: string;
}
export interface McpServerSignInRes {
  authorizationUrl: string;
}

// How a new ask rings the member's devices (server/ask-rings.ts): "once" is
// silent after a ring until the member opens the Inbox, "every" is not.
// "urgent": only P0 asks and permission waits ring.
export type AskRingMode = "once" | "every" | "urgent" | "off";
// How a 1:1 message rings them: "once" is silent after a ring until the
// recipient uses that chat.
export type MessageRingMode = "every" | "once" | "off";
// How an agent's answer in a room at Push rings them: "once" is silent after a
// ring until the member uses the office. No room at Push is its "off".
export type AnswerRingMode = "every" | "once";

// A member's pager settings (server/pager-settings.ts). The webhook URL is a
// credential: responses carry only its masked form.
export interface PagerSettingsRes {
  webhookUrlMasked: string | null;
  discordUserId: string | null;
  // Minutes between repeats of an open page; null = never.
  repeatMinutes: number | null;
  // False: no page rings, on the devices and on Discord.
  pagesRing: boolean;
  askRings: AskRingMode;
  messageRings: MessageRingMode;
  answerRings: AnswerRingMode;
}

// PATCH body: an absent key keeps the saved value, null clears it. The
// four ring settings take no null.
export interface PagerSettingsReq {
  webhookUrl?: string | null;
  discordUserId?: string | null;
  repeatMinutes?: number | null;
  pagesRing?: boolean;
  askRings?: AskRingMode;
  messageRings?: MessageRingMode;
  answerRings?: AnswerRingMode;
}

export type PagerTestRes =
  { delivered: true } | { delivered: false; failure: PagerDeliveryFailure };

// Web Push (server/web-push-*.ts). A device where the member turned on
// notifications; the endpoint never leaves the server.
export type PushDeviceFailure = "gone" | "rejected" | "unreachable";

// What holds the registration: our phone app or a browser.
export type PushDeviceKind = "app" | "browser";

export interface PushDevice {
  id: string;
  label: string;
  // Absent: an entry from before the field, at an address that does not tell.
  kind?: PushDeviceKind;
  createdAt: number;
  lastFailure?: PushDeviceFailure;
  // An iPhone that our server cannot wake: the office has no address of it.
  noAddress?: true;
}

export interface PushDevicesRes {
  // The VAPID public key (base64url) the browser subscribes with.
  publicKey: string;
  devices: PushDevice[];
}

export interface PushDeviceReq {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label?: string;
  kind?: PushDeviceKind;
}

// The iPhone app (server/phone-notifications.ts). The app makes a secret for
// each office and gives the page only its SHA-256 (base64url).
export interface PushPhoneReq {
  secretHash: string;
  // Where our server wakes the phone, sealed by the app. Missing: the phone asks
  // only when iOS starts the app.
  address?: string;
  label?: string;
}

// POST /phone-news: the phone asks what is new, with its secret and no cookie.
export interface PhoneNewsReq {
  // The ids that it showed or counted.
  have: string[];
  // It asks nothing, it only says what it has.
  last?: boolean;
}

export interface PhoneNewsItem {
  id: string;
  // A newer item with the same tag takes the place of the older one.
  tag: string;
  title: string;
  body: string;
  // A path in the office.
  url: string;
  sound: boolean;
}

export interface PhoneNewsRes {
  items: PhoneNewsItem[];
  // Items whose text is gone: the phone shows how many.
  more: string[];
  // The tags of lines that go from the phone.
  gone: string[];
}

export type PushTestRes =
  { delivered: true } | { delivered: false; failure: PushDeviceFailure };
