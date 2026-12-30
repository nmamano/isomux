import { isAbsolute, resolve } from "path";

// Backend login files are both protected from agent reads and omitted from
// office backups. Keep the two consumers on this shared list: adding a backend
// credential location must update both policies in the same change. An entry
// with backup "clean" is protected from agent reads, but not omitted: it holds
// more than a login, so the backup writes it without its logins.
//
// The two consumers agree on the paths Isomux creates, not on every path. A
// read regex accepts any prefix and matches one component with [^/]+. A tar
// exclusion is rooted at the state root (anywhere() adds one level that
// matches any depth), and its "*" also matches "/". So a backup omits
// opencode/profiles/a/b/data/opencode/auth.json, which agents may read, and
// keeps x/opencode/profiles/p/opencode.json, which agents may not. Isomux
// creates neither path.

export type BackendCredentialPath = {
  id:
    | "claude-login"
    | "codex-login"
    | "provider-api-key"
    | "opencode-login"
    | "opencode-mcp-login"
    | "opencode-database"
    | "opencode-database-temp"
    | "opencode-isomux-config"
    | "opencode-server-record"
    | "browser-profile";
  pattern: RegExp;
} & (
  | { backup?: undefined; archivePatterns: (stateRootName: string) => string[] }
  | { backup: "clean" }
);

function anywhere(stateRootName: string, suffix: string): string[] {
  return [`${stateRootName}/${suffix}`, `${stateRootName}/*/${suffix}`];
}

// An OpenCode database, or a side file that SQLite keeps beside it.
export const OPENCODE_DATABASE_FILE =
  /(^|\/)(?:\.local\/share\/opencode|opencode\/profiles\/[^/]+\/data\/opencode)\/opencode[^/]*\.db(?:-wal|-shm|-journal)?$/;

// The side file alone.
export const OPENCODE_DATABASE_SIDE_FILE = new RegExp(
  `(?:${OPENCODE_DATABASE_FILE.source})(?<=-(?:wal|shm|journal))`,
);

export const BACKEND_CREDENTIAL_PATHS: readonly BackendCredentialPath[] = [
  {
    id: "browser-profile",
    pattern:
      /(^|\/)browser-profiles\/[^/]+\/storage-state\.json(?:\.corrupt-\d+)?$/,
    archivePatterns: (root) => [
      `${root}/browser-profiles/*/storage-state.json`,
      `${root}/browser-profiles/*/storage-state.json.corrupt-*`,
    ],
  },
  {
    id: "claude-login",
    pattern: /(^|\/)\.credentials\.json$/,
    archivePatterns: (root) => anywhere(root, ".credentials.json"),
  },
  // The Claude and Codex API keys of the Model providers page
  // (provider-api-keys.ts) and the Claude cloud entries
  // (claude-cloud-entries.ts), with the temp file of an atomic write.
  {
    id: "provider-api-key",
    pattern:
      /(^|\/)provider-keys\/(?:(?:claude|codex)\/(?:office|users\/[^/]+)\.key|claude-cloud\/(?:office|users\/[^/]+)\.json)(?:\.tmp)?$/,
    archivePatterns: (root) => [
      ...["claude", "codex"].flatMap((provider) => [
        `${root}/provider-keys/${provider}/office.key*`,
        `${root}/provider-keys/${provider}/users/*.key*`,
      ]),
      `${root}/provider-keys/claude-cloud/office.json*`,
      `${root}/provider-keys/claude-cloud/users/*.json*`,
    ],
  },
  // auth.json is a generic name (locale files, fixtures), so unlike the
  // Claude entry this one matches only the directory shapes Isomux uses. A
  // member who sets CODEX_HOME elsewhere is covered by codexLoginFile in the
  // safety policy; the backup leaves out only the shapes below.
  {
    id: "codex-login",
    pattern:
      /(^|\/)(?:\.codex|codex-home|provider-homes\/[^/]+\/codex)\/auth\.json$/,
    archivePatterns: (root) => [
      ...anywhere(root, ".codex/auth.json"),
      ...anywhere(root, "codex-home/auth.json"),
      `${root}/provider-homes/*/codex/auth.json`,
    ],
  },
  {
    id: "opencode-login",
    pattern:
      /(^|\/)(?:\.local\/share\/opencode|opencode\/profiles\/[^/]+\/data\/opencode)\/auth\.json$/,
    archivePatterns: (root) => [
      ...anywhere(root, ".local/share/opencode/auth.json"),
      `${root}/opencode/profiles/*/data/opencode/auth.json`,
    ],
  },
  {
    id: "opencode-mcp-login",
    pattern:
      /(^|\/)(?:\.local\/share\/opencode|opencode\/profiles\/[^/]+\/data\/opencode)\/mcp-auth\.json$/,
    archivePatterns: (root) => [
      ...anywhere(root, ".local/share/opencode/mcp-auth.json"),
      `${root}/opencode/profiles/*/data/opencode/mcp-auth.json`,
    ],
  },
  // OpenCode 2 keeps every provider credential in its database
  // (opencode-v2.db; opencode.db is the version 1 file a profile keeps for a
  // rollback). The database also holds every OpenCode session, so a backup
  // takes it without the credentials (opencode-backup-clean.ts).
  {
    id: "opencode-database",
    pattern: OPENCODE_DATABASE_FILE,
    backup: "clean",
  },
  // A whole copy of a database, credentials included: opencode-v2.db.tmp of a
  // profile's first OpenCode 2 start (start-server.ts), and the work files of
  // a member's backup (member-backup-send.ts). A killed run can leave one.
  {
    id: "opencode-database-temp",
    pattern:
      /(^|\/)(?:\.local\/share\/opencode|opencode\/profiles\/[^/]+\/data\/opencode)\/opencode[^/]*\.db[^/]*\.tmp(?:-wal|-shm|-journal)?$/,
    archivePatterns: (root) =>
      [".tmp", ".tmp-*"].flatMap((end) => [
        ...anywhere(root, `.local/share/opencode/opencode*.db*${end}`),
        `${root}/opencode/profiles/*/data/opencode/opencode*.db*${end}`,
      ]),
  },
  // The config Isomux writes for each OpenCode profile. Under OpenCode 1 it
  // carried the headers of the remote MCP servers Isomux registers
  // (integrations A2); a profile keeps that file until its first OpenCode 2
  // start rewrites it without them.
  {
    id: "opencode-isomux-config",
    pattern: /(^|\/)opencode\/profiles\/[^/]+\/opencode\.json$/,
    archivePatterns: (root) => [`${root}/opencode/profiles/*/opencode.json`],
  },
  // The server record of each OpenCode profile holds the server password,
  // which opens every stored provider secret (gate E2). A restored record
  // is of no use: its pid and start time never match a process again.
  {
    id: "opencode-server-record",
    pattern: /(^|\/)opencode\/profiles\/[^/]+\/server\.lock$/,
    archivePatterns: (root) => [`${root}/opencode/profiles/*/server.lock`],
  },
];

export function isBackendCredentialPath(path: string): boolean {
  return BACKEND_CREDENTIAL_PATHS.some((entry) => entry.pattern.test(path));
}

// The Codex login inside a CODEX_HOME the agent runs with, or null when the
// value is unset or not an absolute path.
export function codexLoginFile(
  codexHome: string | null | undefined,
): string | null {
  const home = codexHome?.trim();
  return home && isAbsolute(home) ? resolve(home, "auth.json") : null;
}
