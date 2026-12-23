// Provider accounts: sign-ins, API keys and cloud settings.
// Imported through shared/types.ts.

export type ProviderAccountProvider = "codex" | "claude";
export type ProviderAccountScope = "office" | "personal";
export type ProviderAccountStatus =
  "connected" | "not_connected" | "unavailable";
export type ProviderLoginStatus =
  "idle" | "waiting_external" | "succeeded" | "failed" | "interrupted";

// The holder's own sign-in while it holds the directory. Only on the
// wire of the member who started it: the link and the code are theirs.
export type ProviderLoginWire =
  | { phase: "starting" }
  | { phase: "waiting"; authUrl: string; userCode?: string }
  | { phase: "verifying" };

export interface ProviderLoginQueueWire {
  holderName: string;
  startedAt: number;
}

// Where a variable in an agent's env comes from: the server's own env (the
// agent host's base env), an office or member variable, or an office or
// member secret. The last one to define the name wins.
export type EnvVariableSource =
  | "server"
  | "office_variable"
  | "office_secret"
  | "member_variable"
  | "member_secret";

// A Claude engine env (env-loader.ts, opts.claude) can also get a name from
// the Claude API key set on the Model providers page (task 2abdc171): the
// member's own or the office's.
export type ClaudeEnvSource =
  EnvVariableSource | "member_provider_key" | "office_provider_key";

// The end of a Claude sign-in (server/claude-sign-in-end.ts). may_end: the
// date Claude recorded at the sign-in is near, and Isomux cannot see whether
// it was extended since. expired: Claude said that it reached its time limit.
export type ClaudeSignInEndWire =
  { state: "may_end"; at: number } | { state: "expired" };

export interface ProviderAccountWire {
  provider: ProviderAccountProvider;
  scope: ProviderAccountScope;
  accountStatus: ProviderAccountStatus;
  loginStatus: ProviderLoginStatus;
  login?: ProviderLoginWire;
  // The account's email. With signInEnd "expired", the last one seen.
  accountLabel?: string;
  // Claude only: may_end on a connected account, expired on one that is not.
  signInEnd?: ClaudeSignInEndWire;
  // The viewer's Claude agents sign in with a model key from here:
  // ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN when it reaches the CLI
  // (behind a base URL). Absent: no key, or a sign-in wins.
  apiKeySource?: EnvVariableSource;
  // The variable name of that key.
  apiKeyName?: string;
  // An API key is set on the Model providers page for this scope (tasks
  // 2abdc171, b34bf45c). Never the key itself.
  apiKey?: boolean;
  // Claude only (task e1aabe70): the cloud that owns this scope's route.
  // "entry": the scope's Bedrock or Vertex entry on the Model providers page.
  // "server": on the office wire only, the environment Isomux starts with
  // selects the cloud and no office entry exists. Never a credential, nor
  // which kind of credential.
  cloud?: ProviderCloudWire;
  // Claude only: the cloud switch (CLAUDE_CODE_USE_BEDROCK or
  // CLAUDE_CODE_USE_VERTEX) that this scope's variables or secrets still turn
  // on. It no longer selects a cloud; the card says so.
  cloudVariable?: string;
  shared?: boolean;
  // The one account per provider the viewer's agents use now
  // (ProviderAccountManager.effectiveTarget). Absent when it cannot be told.
  effective?: boolean;
  canBrowserLogin: boolean;
  externalCli?: boolean;
  explicitDirectory?: boolean;
  error?: string;
  loginQueue?: ProviderLoginQueueWire;
}

export interface ProviderAccountsWire {
  accounts: ProviderAccountWire[];
}

export interface ProviderLoginStartReq {
  method?: "browser" | "device";
  scope: ProviderAccountScope;
}

export interface ProviderLoginStartRes {
  account: ProviderAccountWire;
  authUrl?: string;
  userCode?: string;
}

export interface ProviderLoginCallbackReq {
  scope: ProviderAccountScope;
  code: string;
}

// The member routes of an owner (task f183fac3) act on the member's personal
// sign-in only: a scope, if sent, must be "personal".
export interface MemberProviderScopeReq {
  scope?: "personal";
}

export interface MemberProviderLoginStartReq extends MemberProviderScopeReq {
  method?: "browser" | "device";
}

export interface MemberProviderLoginCallbackReq extends MemberProviderScopeReq {
  code: string;
}

export interface ProviderLoginCancelReq {
  scope: ProviderAccountScope;
}

export interface ProviderDisconnectReq {
  scope: ProviderAccountScope;
}

// The Claude or Codex API key of a scope (tasks 2abdc171, b34bf45c).
export interface ProviderApiKeySetReq {
  scope: ProviderAccountScope;
  key: string;
}

export interface ProviderApiKeyRemoveReq {
  scope: ProviderAccountScope;
}

export interface MemberProviderApiKeySetReq extends MemberProviderScopeReq {
  key: string;
}

// A Claude cloud route of the Model providers page (task e1aabe70): Amazon
// Bedrock or Google Vertex AI, set per scope like the API key. "machine":
// no stored credential; the engine uses the credentials of the environment
// it starts in (an instance role, IRSA, ~/.aws, gcloud).
export type ClaudeCloudEntry =
  | {
      cloud: "bedrock";
      region: string;
      credential:
        | { kind: "bedrock_api_key"; apiKey: string }
        | { kind: "access_key"; accessKeyId: string; secretAccessKey: string }
        | { kind: "machine" };
    }
  | {
      cloud: "vertex";
      projectId: string;
      region: string;
      credential:
        { kind: "service_account"; json: string } | { kind: "machine" };
    };

export type ClaudeCloudName = ClaudeCloudEntry["cloud"];

// What the wire says of a cloud route: never the credential.
export interface ProviderCloudWire {
  name: ClaudeCloudName;
  region: string;
  projectId?: string;
  from: "entry" | "server";
}

export interface ProviderCloudSetReq {
  scope: ProviderAccountScope;
  entry: ClaudeCloudEntry;
}

export interface ProviderCloudRemoveReq {
  scope: ProviderAccountScope;
}

export interface MemberProviderCloudSetReq extends MemberProviderScopeReq {
  entry: ClaudeCloudEntry;
}
