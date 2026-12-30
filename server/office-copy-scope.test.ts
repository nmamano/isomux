// What a copy of the office takes from a backup copy, and what the new office
// keeps of its own (task 63490736). A backup made by an older release can
// still hold a store that this release leaves out, so the scope is asked for
// each one, and not only for what a backup of today holds.

import { describe, expect, it } from "bun:test";
import { BACKUP_EXCLUSIONS } from "./backup-exclusions.ts";
import { QUARANTINED_FILES } from "./lockdown.ts";
import { copyKeepsFresh, createCopyScope } from "./office-copy-scope.ts";
import { moveScope, type MoveEntryKind } from "./office-move-scope.ts";

const DB = "opencode/profiles/p1/data/opencode/opencode-v2.db";

describe("the scope of a copy", () => {
  const takes = (rel: string, kind: MoveEntryKind = "file") =>
    moveScope(createCopyScope("/backups/isomux-2026-12-29/.isomux"), rel, kind)
      .in;

  it("takes the office's work", () => {
    const work = [
      "agents.json",
      "users.json",
      "office.sqlite",
      "logs/a1/s1.jsonl",
      "cronjobs/cronjobs.json",
      "webhooks/webhooks.json",
      "apps/apps.json",
      "apps/data/hello/notes.txt",
      "company-sign-in/settings.json",
      "mail/member-emails.json",
      "codex-home/sessions/r.jsonl",
      "provider-homes/u1/claude/projects/p/s.jsonl",
      // A backup writes it without its sign-ins.
      DB,
      // A name of the list deep in an app's own data is the member's file.
      "apps/data/hello/secrets/office.json",
      "apps/data/hello/office-id",
      "apps/data/hello/sessions.json",
    ];
    expect(work.filter((rel) => !takes(rel))).toEqual([]);
  });

  it("leaves out each credential store, the files of the old office's address, its id and marks, and the side files of a database", () => {
    // A path that each glob matches: "*" stands for one name.
    const stores = BACKUP_EXCLUSIONS.flatMap((e) =>
      e
        .archivePatterns("ROOT")
        .map((glob) => glob.replace("ROOT/", "").replaceAll("*", "x")),
    );
    expect(stores.length).toBeGreaterThan(40);
    const out = [
      ...stores,
      ...QUARANTINED_FILES,
      "app-sessions.json",
      "web-push.json",
      "sessions.json.tmp",
      "sessions.json.corrupt-1",
      "lockdown-2026-12-01/sessions.json",
      "lockdown-2026-12-01/api-tokens.json",
      "restored-2026-12-01/sessions.json",
      "office-id",
      "setup-key",
      "RESTORED-FROM-BACKUP",
      "member-os-uid-ties.json",
      "office-move.json",
      "office-move-in.json",
      "move-pull/m.ndjson",
      `${DB}-wal`,
      `${DB}-shm`,
      `${DB}-journal`,
      `${DB}.tmp`,
    ];
    expect(out.filter((rel) => takes(rel))).toEqual([]);
    expect(takes("agent.sock", "other")).toBe(false);
  });
});

it("the new office keeps what a person entered in it, its sign-ins, its id and the files of the move, and nothing that belongs beside the data it gave up", () => {
  const kept = [
    "secrets/office.json",
    "secrets/users/u1.json",
    "user-env/u1.env",
    "office-env/office.env",
    "mail/settings.json",
    "provider-homes/u1/claude/.credentials.json",
    "provider-homes/u1/codex/auth.json",
    "codex-home/auth.json",
    "provider-keys/claude/office.key",
    "mcp-servers/office.json",
    "sessions.json",
    "app-sessions.json",
    "invites.json",
    "api-tokens.json",
    "browser-connections.json",
    "computers.json",
    "web-push.json",
    "office-id",
    "office-move-in.json",
  ];
  const aside = [
    "users.json",
    "agents.json",
    "office.sqlite",
    "office.sqlite-wal",
    "logs/a1/s1.jsonl",
    "codex-home/sessions/r.jsonl",
    // Of the fresh office's own OpenCode server and engines.
    DB,
    `${DB}-wal`,
    `${DB}-shm`,
    "opencode/profiles/p1/server.lock",
    "opencode/profiles/p1/opencode.json",
    "engine-sessions/a1/s1/x.jsonl",
    "apps/units/hello.sh",
  ];
  expect([
    kept.filter((rel) => !copyKeepsFresh(rel)),
    aside.filter((rel) => copyKeepsFresh(rel)),
  ]).toEqual([[], []]);
});
