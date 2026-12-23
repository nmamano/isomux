// The end monitor of the office's Claude sign-ins (claude-sign-in-end.ts) on
// the real office: its sign-ins and emails from the account manager, its cards
// in the Inbox, its records in <STATE_ROOT>/claude-sign-in-ends.json.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountUsageSource } from "./account-usage.ts";
import { claudeEnvSignedIn } from "./backends/claude-install-check.ts";
import {
  createClaudeSignInEnds,
  type ClaudeSignInEnds,
  type ClaudeSignInEndsDeps,
  type ClaudeSignInRecord,
  type ClaudeSignInRecords,
  type ClaudeSignInStep,
} from "./claude-sign-in-end.ts";
import {
  createClaudeSignInReader,
  type ClaudeSignInReaderDeps,
} from "./claude-sign-in-read.ts";
import { STATE_ROOT } from "./config.ts";
import { timeZoneForUserId } from "./env-loader.ts";
import { noteLoopActivity } from "./event-loop-stall.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import type { ProviderAccountManager } from "./provider-account-manager.ts";
import { usageKeyDirectory } from "./usage-account.ts";
import { listUsers } from "./users.ts";

export const CLAUDE_SIGN_IN_ENDS_FILE = join(
  STATE_ROOT,
  "claude-sign-in-ends.json",
);
export const CLAUDE_SIGN_IN_CHECK_MS = 60_000;

const KNOWN_STEPS: Record<ClaudeSignInStep, true> = {
  live: true,
  soon: true,
  past: true,
  ended: true,
};

function isRecord(value: unknown): value is ClaudeSignInRecord {
  const r = value as Partial<ClaudeSignInRecord> | null;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.dir === "string" &&
    (r.endsAt === null || typeof r.endsAt === "number") &&
    (r.email === null || typeof r.email === "string") &&
    typeof r.step === "string" &&
    Object.hasOwn(KNOWN_STEPS, r.step)
  );
}

// A missing or broken file, or a broken record in it, is no record.
function load(): ClaudeSignInRecords {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(CLAUDE_SIGN_IN_ENDS_FILE, "utf8"));
  } catch {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value && typeof value === "object" ? value : {}).filter(
      ([, record]) => isRecord(record),
    ),
  );
}

export interface OfficeClaudeSignInEnds extends ClaudeSignInEnds {
  // The usage card's `expired`: the ended sign-in a source runs on. The
  // usage key maps a member's own copy of the office sign-in
  // (office-login-sync.ts) to the office's folder.
  expired(source: AccountUsageSource): { email: string | null } | null;
  // Checks now and every minute, until stop.
  start(): void;
  stop(): void;
}

export function createOfficeClaudeSignInEnds(
  accounts: ProviderAccountManager,
  pagers: ClaudeSignInEndsDeps["pagers"],
  reader?: ClaudeSignInReaderDeps,
): OfficeClaudeSignInEnds {
  const ends = createClaudeSignInEnds({
    signIns: () => accounts.claudeSignIns(),
    read: createClaudeSignInReader(reader),
    email: (signIn) => accounts.claudeSignInEmail(signIn),
    pagers,
    users: listUsers,
    timeZone: timeZoneForUserId,
    load,
    save: (records) =>
      atomicWriteFileSync(
        CLAUDE_SIGN_IN_ENDS_FILE,
        JSON.stringify(records, null, 2),
        0o600,
      ),
  });
  accounts.signInEnds = ends;
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    ...ends,
    expired({ provider, key, env }) {
      if (provider !== "claude" || claudeEnvSignedIn(env)) return null;
      const dir = usageKeyDirectory(key);
      const end = dir === null ? null : ends.endOf(dir);
      return end?.state === "expired" ? { email: end.email } : null;
    },
    start() {
      const check = () => {
        noteLoopActivity("timer", "claude-sign-in-ends");
        void ends.check();
      };
      check();
      clearInterval(timer);
      timer = setInterval(check, CLAUDE_SIGN_IN_CHECK_MS);
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
  };
}
