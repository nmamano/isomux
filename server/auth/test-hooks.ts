// Test helpers (NOT exposed via routes; only callable from in-process tests).
// A runtime no-auth bypass is forbidden, so tests exercise the real path
// through this helper.
import type { UserRole } from "../../shared/types.ts";
import { _testResetBootState } from "../public-origin.ts";
import { codeBindings } from "../mail/email-code.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import { acceptInvite } from "./accept.ts";
import { resetOfficeId } from "./cookies.ts";
import { insertInvite } from "./invites.ts";
import { resetPersistThrottle } from "./sessions.ts";
import {
  ensureLoaded,
  hashOf,
  INVITE_TTL_MS,
  mutate,
  persistSessions,
  randomToken,
  resetStore,
  sessions,
  type StoredInvite,
} from "./state.ts";

export interface TestSeedResult {
  rawToken: string;
  rawSessionId: string;
  username: string;
  role: UserRole;
}

// Insert a legacy invite row, a kind no production path mints anymore but
// invites.json can still hold: a bootstrap invite, or a new-member invite (the
// default).
export async function _testMintLegacyInvite(row: {
  username: string | null;
  role: UserRole;
  bootstrap?: boolean;
  label?: string;
  language?: SupportedLanguageCode;
  memberPrompt?: string;
  allowedRooms?: string[];
  createdBy?: string | null;
  ttlMs?: number;
}): Promise<{ rawToken: string; invite: StoredInvite }> {
  return mutate(() => {
    ensureLoaded();
    const { raw, hash, prefix } = randomToken();
    const now = Date.now();
    const invite: StoredInvite = {
      tokenHash: hash,
      tokenPrefix: prefix,
      kind: "owner",
      username: row.username,
      ...(row.bootstrap ? {} : { newUser: true as const }),
      ...(row.label ? { label: row.label } : {}),
      ...(row.language ? { language: row.language } : {}),
      ...(row.memberPrompt ? { memberPrompt: row.memberPrompt } : {}),
      role: row.role,
      createdBy: row.createdBy ?? null,
      createdAt: now,
      expiresAt: now + (row.ttlMs ?? INVITE_TTL_MS),
      consumed: false,
      consumedAt: null,
      bootstrap: !!row.bootstrap,
      ...(row.allowedRooms?.length ? { allowedRooms: row.allowedRooms } : {}),
    };
    insertInvite(invite, []);
    return { rawToken: raw, invite };
  });
}

export async function _testSeedOwner(
  displayName: string,
): Promise<TestSeedResult> {
  const m = await _testMintLegacyInvite({
    username: null,
    role: "owner",
    bootstrap: true,
  });
  const a = await acceptInvite(m.rawToken, {
    userAgent: "test",
    chosenName: displayName,
  });
  if (!a.ok) throw new Error(`seed: accept failed: ${a.error}`);
  return {
    rawToken: m.rawToken,
    rawSessionId: a.rawSessionId,
    username: a.username,
    role: a.role,
  };
}

// Back-date (or extend) a live session's expiry stamps so tests can drive the
// expiry branches of validateByHash - rolling expiry, the absolute cap, and the
// refresh clamp - without a clock seam or a 30-day wait. Writes through to disk
// so a cold reload sees the same stamps. Test-only; no production caller.
export function _testSetSessionExpiry(
  rawSessionId: string,
  fields: { expiresAt?: number; absoluteExpiresAt?: number },
): boolean {
  ensureLoaded();
  const session = sessions!.get(hashOf(rawSessionId));
  if (!session) return false;
  if (fields.expiresAt !== undefined) session.expiresAt = fields.expiresAt;
  if (fields.absoluteExpiresAt !== undefined)
    session.absoluteExpiresAt = fields.absoluteExpiresAt;
  persistSessions();
  return true;
}

// Drop the in-memory caches; intended for tests only. Does not touch disk.
// Both maps go back to `null`, the not-yet-loaded sentinel, so the next
// ensureLoaded() re-reads invites.json / sessions.json - matching what a real
// process restart does, and mirroring users.ts's `loaded = false`. (Assigning
// empty Maps instead would leave the module permanently "loaded" with nothing,
// so a harness cold-restart over preserved state would silently serve an empty
// auth state and reject every still-valid cookie.)
export function _testResetState() {
  // Repeated in-process harness boots must not inherit a prior run's mutex
  // chain, persist throttle, or boot state. Reset them so each boot starts
  // from a known-idle auth module.
  resetStore();
  // A restart ends every pending email code (codeBindings).
  codeBindings.clear();
  resetPersistThrottle();
  _testResetBootState();
  resetOfficeId();
}
