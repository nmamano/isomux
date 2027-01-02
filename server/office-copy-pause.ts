// The first steps of a copied office (task 63490736), in the swap at boot,
// before any state module loads: what would run in both offices is turned
// off, and the names of what is missing are written down.
//
// - off: each schedule, app (shouldRun false on every record) and webhook,
//   and company sign-in (its provider and groups stay).
// - private: each app. An office owner makes one public again; its sandbox
//   mark stays.
// - gone: the queued messages, the scheduled messages, the turns in flight,
//   the resume after a usage limit (agents.json, killed agents too), an app's
//   ranBeforeMove, the mark of a schedule's run in progress (its row then only
//   ends at the boot, cronjob-restart.ts), and the lock's three app records.
//   The old office still does that work. The message log's waiting rows end as
//   refused.
// - members with their own OS user: `movedIn: {home: "", copied: true}`, so
//   their agents wait for the enable command and never run as the office
//   user.
//
// A file that does not parse is set aside (`<name>.corrupt-<time>`) and named
// in the result: nothing of it runs, and the swap goes on. Runs again with the
// same end state, and with the same result: what was on is written to
// COPY_SETUP_FILE before anything is turned off.

import { Database } from "bun:sqlite";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import type { CopyOwner, CopyPaused } from "../shared/office-copy.ts";
import { errMessage } from "../shared/errors.ts";
import { OFFICE_DATABASE } from "./audit-store.ts";
import {
  LOCKDOWN_APPS_FILE,
  LOCKDOWN_DISABLED_APPS_FILE,
  LOCKDOWN_WAITING_APPS_FILE,
} from "./lockdown.ts";
import {
  copiedMemberEntry,
  MEMBER_OS_USERS_FILE,
  validOsUser,
} from "./member-os-users.ts";
import { refuseWaitingInCopy } from "./messaging/message-log.ts";
import type { CopySetup } from "./office-copy-setup.ts";
import { atomicWriteFileSync } from "./persistence/base.ts";
import { createSecretStore } from "./secret-store.ts";

/** In the state root (0600), names only. The page's rows come from it. */
export const COPY_SETUP_FILE = "copy-setup.json";

/** What the file holds. */
export interface CopySetupFile {
  version: 1;
  copiedAt: number;
  setup: CopySetup;
  paused: CopyPaused;
  /** Ids of rows that were done or skipped once: they never come back. */
  closed: string[];
  /** Those of `closed` that a person skipped: a bot closes a row only for one
   *  that it stands for. */
  skipped?: string[];
  /** The agents' folders that did not exist here at the first read. */
  folders?: CopyFolder[];
  /** The members whose OS user was not set up here at the first read. */
  osUsers?: string[];
}

export interface CopyFolder {
  owner: CopyOwner;
  path: string;
  agentIds: string[];
}

const SCHEDULES = "cronjobs/cronjobs.json";
const APPS = "apps/apps.json";
const WEBHOOKS = "webhooks/webhooks.json";
const AGENTS = "agents.json";
const COMPANY = "company-sign-in/settings.json";

// The work that waits, which the old office does.
const DROPPED = [
  "message-queues.json",
  "scheduled-messages.json",
  "turns-in-flight.json",
  LOCKDOWN_APPS_FILE,
  LOCKDOWN_WAITING_APPS_FILE,
  LOCKDOWN_DISABLED_APPS_FILE,
];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  !!v && typeof v === "object" && !Array.isArray(v);
const objects = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter(isObject) : [];
const text = (v: unknown) => (typeof v === "string" ? v : "");

// Each file with work in it: its records, or null when the file has another
// shape, and what turns them off (an app also private).
const FILES: {
  file: string;
  records: (content: unknown) => Json[] | null;
  off: (record: Json) => void;
}[] = [
  {
    file: SCHEDULES,
    records: (v) => (Array.isArray(v) ? objects(v) : null),
    off: (job) => (job.enabled = false),
  },
  {
    file: APPS,
    records: (v) =>
      isObject(v) && Array.isArray(v.apps) ? objects(v.apps) : null,
    off: (app) => {
      app.shouldRun = false;
      delete app.ranBeforeMove;
      delete app.public;
    },
  },
  {
    file: WEBHOOKS,
    records: (v) =>
      isObject(v) && Array.isArray(v.webhooks) ? objects(v.webhooks) : null,
    off: (hook) => (hook.enabled = false),
  },
  {
    file: AGENTS,
    // Rooms with their agents; an old file holds lists of agents, or agents.
    records: (v) =>
      Array.isArray(v)
        ? v.flatMap((one) =>
            Array.isArray(one)
              ? objects(one)
              : isObject(one)
                ? [one, ...objects(one.agents)]
                : [],
          )
        : null,
    off: (agent) => delete agent.limitResumeAt,
  },
  {
    file: COMPANY,
    records: (v) => (isObject(v) ? [v] : null),
    off: (settings) => {
      settings.enabled = false;
      settings.onlyCompany = false;
    },
  },
];

/** Turns the copy's work off and writes COPY_SETUP_FILE, then the secret
 *  shapes as secrets with no value (a live secret of the same name wins). */
export function pauseCopiedOffice(input: {
  stateRoot: string;
  setup: CopySetup;
  now: Date;
  /** Test seam: called before each step; a throw from it stands for a
   *  crash. */
  onStep?: (step: string) => void;
}): CopyPaused {
  const at = (rel: string) => join(input.stateRoot, rel);
  const step = (name: string) => input.onStep?.(name);

  step("names");
  let file = readSetupFile(at(COPY_SETUP_FILE));
  if (!file) {
    file = {
      version: 1,
      copiedAt: input.now.getTime(),
      setup: input.setup,
      paused: whatIsOn(input.stateRoot, input.now),
      closed: [],
    };
    replace(at(COPY_SETUP_FILE), JSON.stringify(file), 0o600);
  }
  const { paused } = file;

  for (const { file: broken, aside } of paused.setAside) {
    step(`aside ${broken}`);
    if (existsSync(at(broken)) && !existsSync(at(aside)))
      renameSync(at(broken), at(aside));
  }
  for (const { file: name, records, off } of FILES) {
    step(`off ${name}`);
    edit(at(name), (content) => records(content)?.forEach(off));
  }
  for (const name of DROPPED) {
    step(`drop ${name}`);
    rmSync(at(name), { force: true });
  }
  step("schedule runs");
  for (const file of runFiles(input.stateRoot))
    edit(at(file), (content) => {
      for (const run of objects(content))
        if (run.status === "running") delete run.turn;
    });
  step("message log");
  if (existsSync(at(OFFICE_DATABASE))) {
    const db = new Database(at(OFFICE_DATABASE), { readwrite: true });
    try {
      refuseWaitingInCopy(db);
    } finally {
      db.close();
    }
  }
  step(MEMBER_OS_USERS_FILE);
  // One that does not parse stays: it keeps every member off the office's OS
  // user. So does an entry with no user in it.
  if (readContent(at(MEMBER_OS_USERS_FILE)).kind === "ok")
    edit(at(MEMBER_OS_USERS_FILE), (content) => {
      if (!isObject(content)) return;
      for (const [userId, entry] of Object.entries(content))
        if (validOsUser(entry)) content[userId] = copiedMemberEntry(entry);
    });
  step("secrets");
  const secrets = createSecretStore(input.stateRoot);
  for (const { owner, shapes } of file.setup.secrets)
    try {
      secrets.importScopeShapes(owner, shapes);
    } catch (err) {
      // The page still names them.
      console.error(
        `[move-in] could not add the secrets that wait for a value: ${errMessage(err)}`,
      );
    }
  return paused;
}

// Each schedule's runs.json (cronjob-persistence.ts).
function runFiles(stateRoot: string): string[] {
  const jobs = join(stateRoot, "cronjobs");
  if (!existsSync(jobs)) return [];
  return readdirSync(jobs, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join("cronjobs", entry.name, "runs.json"));
}

function readSetupFile(path: string): CopySetupFile | null {
  const read = readContent(path);
  return read.kind === "ok" && isObject(read.content)
    ? (read.content as unknown as CopySetupFile)
    : null;
}

type Read =
  { kind: "absent" } | { kind: "broken" } | { kind: "ok"; content: unknown };

function readContent(path: string): Read {
  if (!existsSync(path)) return { kind: "absent" };
  const bytes = readFileSync(path, "utf8");
  try {
    return { kind: "ok", content: JSON.parse(bytes) };
  } catch {
    return { kind: "broken" };
  }
}

// What the pause turns off, and the files that it cannot read.
function whatIsOn(stateRoot: string, now: Date): CopyPaused {
  const records = new Map<string, Json[]>();
  const setAside: CopyPaused["setAside"] = [];
  for (const one of FILES) {
    const read = readContent(join(stateRoot, one.file));
    if (read.kind === "absent") continue;
    const found = read.kind === "ok" ? one.records(read.content) : null;
    if (found) records.set(one.file, found);
    else
      setAside.push({
        file: one.file,
        aside: `${one.file}.corrupt-${now.getTime()}`,
      });
  }
  const named = (r: Json) => ({ id: text(r.id), name: text(r.name) });
  return {
    schedules: (records.get(SCHEDULES) ?? [])
      .filter((job) => job.enabled === true)
      .map(named),
    // A record with no mark comes from before the marks: maybe it ran.
    apps: (records.get(APPS) ?? [])
      .filter(
        (app) =>
          app.shouldRun !== false &&
          app.ranBeforeMove !== false &&
          app.archived !== true,
      )
      .map((app) => ({
        name: text(app.name),
        createdAt: typeof app.createdAt === "number" ? app.createdAt : 0,
        ...(app.public === true ? { public: true as const } : {}),
      })),
    webhooks: (records.get(WEBHOOKS) ?? [])
      .filter((hook) => hook.enabled === true)
      .map(named),
    setAside,
  };
}

// Changes a JSON file in place; writes only a change.
function edit(path: string, change: (content: unknown) => void): void {
  const read = readContent(path);
  if (read.kind !== "ok") return;
  const before = JSON.stringify(read.content);
  change(read.content);
  if (JSON.stringify(read.content) !== before)
    replace(
      path,
      JSON.stringify(read.content, null, 2),
      statSync(path).mode & 0o777,
    );
}

function replace(path: string, content: string, mode: number): void {
  atomicWriteFileSync(path, `${content}\n`, mode);
}
