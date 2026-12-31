// A member's OpenCode profiles with a planted sign-in in every place that
// OpenCode or Isomux writes one, for the tests of a member's removal. Made
// once per process and copied: the databases take most of a second to make.
import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openCodeProfileKey } from "../backends/opencode/access.ts";
import {
  cleanUpProfileFixtures,
  profile,
} from "../backends/opencode/profile-fixture.ts";
import {
  openCodeDatabasePath,
  openCodeProfilePaths,
} from "../backends/opencode/profile-paths.ts";
import {
  closedSignInsDb,
  plantedFiles,
  plantedKey,
} from "./opencode-sign-ins-db.ts";
import { removeStateDir } from "./temp-state.ts";

/** The files of one such profile that hold a sign-in. */
export const SIGNED_IN_FILES = 7;

let template: string | null = null;
const copies = new Set<string>();

function signedInTemplate(): string {
  if (template) return template;
  const made = profile("signed-in-profile-template");
  const data = dataOf(made);
  const v2 = new Database(openCodeDatabasePath(made, "v2"));
  v2.exec("CREATE TABLE credential (id TEXT, value TEXT)");
  v2.query("INSERT INTO credential VALUES ('c', ?)").run(plantedKey("v2"));
  v2.close();
  // Without the sign-ins that were deleted before: a removal leaves those in
  // free pages until the delete for good.
  const v1 = new Database(closedSignInsDb(openCodeDatabasePath(made, "v1")));
  v1.exec("VACUUM");
  v1.close();
  for (const path of [
    join(data, "auth.json"),
    join(data, "mcp-auth.json"),
    join(data, "opencode-v2.db.tmp"),
    join(data, "opencode-v2.db.tmp-wal"),
    join(made, "opencode.json"),
  ])
    writeFileSync(path, plantedKey("file"));
  expect(plantedFiles(made)).toHaveLength(SIGNED_IN_FILES);
  const dir = mkdtempSync(join(tmpdir(), "opencode-signed-in-"));
  cpSync(made, dir, { recursive: true });
  cleanUpProfileFixtures();
  return (template = dir);
}

export const dataOf = (profileDir: string) =>
  join(profileDir, "data", "opencode");

/** The keys of an owner's profiles: from standard on, and below it. */
export const profileLevels = (key: string) => [
  key,
  openCodeProfileKey(key, "chat"),
];

export const profileDirsOf = (key: string) =>
  profileLevels(key).map((level) => openCodeProfilePaths(level).profileDir);

/** Makes the owner's two profiles, each with `sessionId` stored. */
export function signedInProfiles(key: string, sessionId = "ses_own"): string[] {
  const from = signedInTemplate();
  return profileDirsOf(key).map((dir) => {
    copies.add(dir);
    cpSync(from, dir, { recursive: true });
    const v2 = new Database(openCodeDatabasePath(dir, "v2"));
    v2.query("INSERT INTO session_v2 (id) VALUES (?)").run(sessionId);
    v2.query(
      "INSERT INTO session_message (id, session_id, type) VALUES ('m', ?, 'user')",
    ).run(sessionId);
    v2.close();
    return dir;
  });
}

/** afterEach: the profiles that signedInProfiles made. */
export function removeSignedInProfiles(): void {
  for (const dir of copies) removeStateDir(dir);
  copies.clear();
}

/** afterAll. */
export function removeSignedInTemplate(): void {
  if (template) removeStateDir(template);
  template = null;
}
