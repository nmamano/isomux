// The directories that hold member and office credentials as plain text: the
// secret store, the managed variable files and the MCP server registrations,
// whose URLs can carry a token, and the archive of removed members, which
// keeps their variables and MCP server URLs, the members' WhatsApp sessions
// (each full access to that member's WhatsApp) and their Discord bot tokens. Also the app token files beside the app
// launchers (apps/units/<app>.env), which hold each app's office token. Routes that read or write a
// file by path (the editor, read-file, validate.env) and the agents' safety
// hooks refuse them.
//
// This is accident protection, not a boundary: an agent or a terminal that
// reads these files on purpose, as the server's OS user, still can
// (internal-docs/secrets-design.md, section 4).

import { realpathSync } from "fs";
import { basename, dirname, isAbsolute, join, resolve } from "path";

import { STATE_ROOT } from "./config.ts";

const STORE_DIRS = [
  "secrets",
  "user-env",
  "office-env",
  "mcp-servers",
  "removed-members",
  "whatsapp",
  "discord",
  "telegram",
  "gmail",
  // The office's mail account (its password) and the members' sign-in
  // emails (task 3be8a01f).
  "mail",
  // Company sign-in: the client secret, the refresh tokens and the members'
  // company accounts (task ab6183d8).
  "company-sign-in",
] as const;

// The app token files: the .env files directly in this directory. The
// launcher scripts beside them are not credentials.
const APP_TOKEN_DIR = join("apps", "units");

// The error text of a route that refuses such a path.
export const CREDENTIAL_PATH_MESSAGE =
  "This file holds credentials, so Isomux does not open it here.";

// The real path of the deepest part that exists, with the rest appended, so a
// symlink anywhere above a file that does not exist yet is still resolved.
export function realOrNearest(path: string): string {
  let head = path;
  const tail: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...tail);
    } catch {
      const parent = dirname(head);
      if (parent === head) return path;
      tail.unshift(basename(head));
      head = parent;
    }
  }
}

function isAtOrBelow(path: string, root: string): boolean {
  return path === root || path.startsWith(root + "/");
}

// Where a path in a folder of a lock or a restored copy (lockdown.ts
// quarantineCredentials) was before: company sign-in's secrets move there.
function movedFrom(path: string, root: string): string {
  const rest = path.slice(root.length + 1);
  return join(root, rest.replace(/^(?:lockdown|restored)-[^/]+\//, ""));
}

// True when an absolute path names one of the credential directories or a
// file below it, before or after symlinks are resolved. A relative path is
// never one: callers resolve it against their own cwd first.
export function isCredentialStorePath(path: string): boolean {
  if (!isAbsolute(path)) return false;
  const literal = resolve(path);
  const real = realOrNearest(literal);
  const stateRoot = resolve(STATE_ROOT);
  const roots = [stateRoot, realOrNearest(stateRoot)];
  return [literal, real].some((candidate) =>
    roots.some(
      (root) =>
        // Most paths are outside the state root: they end here.
        isAtOrBelow(candidate, root) &&
        (STORE_DIRS.some((dir) =>
          isAtOrBelow(movedFrom(candidate, root), join(root, dir)),
        ) ||
          (dirname(candidate) === join(root, APP_TOKEN_DIR) &&
            candidate.endsWith(".env"))),
    ),
  );
}
