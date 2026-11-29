// Member sign-in emails (task 3be8a01f), in ~/.isomux/mail/member-emails.json
// (mode 0600), not in users.json: the user record rides wires that reach
// agents (users.create, users.update, the removed-members archive) and
// users.json is readable by agents. A separate store keeps the address off
// all of them. Deleting a member removes their entry, so a restored member
// comes back with no email.

import { existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";
import { STATE_ROOT } from "../config.ts";
import { atomicWriteFileSync } from "../persistence.ts";

export const MAIL_DIR = join(STATE_ROOT, "mail");
export const MEMBER_EMAILS_FILE = join(MAIL_DIR, "member-emails.json");

export interface MemberEmail {
  email: string; // normalized (shared/member-email.ts)
  confirmedAt: number | null;
  setAt: number;
}

export type SetMemberEmailResult =
  | {
      ok: true;
      // false when the member already had this address (nothing written).
      changed: boolean;
      previous: MemberEmail | null;
      current: MemberEmail;
    }
  | { ok: false; error: "email_taken" };

// The hash a confirm or email link stores for the address it was sent to.
export function addressHash(email: string): string {
  return createHash("sha256").update(email).digest("hex");
}

// The mail dir, owner-only from its creation.
export function ensureMailDir(): void {
  mkdirSync(MAIL_DIR, { recursive: true, mode: 0o700 });
}

let cache: Map<string, MemberEmail> | null = null;
let unreadableLogged = false;

function isMemberEmail(v: unknown): v is MemberEmail {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.email === "string" &&
    (e.confirmedAt === null || typeof e.confirmedAt === "number") &&
    typeof e.setAt === "number"
  );
}

// The file's rows, or null when it exists and cannot be read: a bad file is
// never treated as empty, or the next save would delete every address.
function readFile(): Map<string, MemberEmail> | null {
  const map = new Map<string, MemberEmail>();
  if (!existsSync(MEMBER_EMAILS_FILE)) return map;
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(MEMBER_EMAILS_FILE, "utf8"),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("not an object");
    for (const [userId, v] of Object.entries(parsed))
      if (isMemberEmail(v))
        map.set(userId, {
          email: v.email,
          confirmedAt: v.confirmedAt,
          setAt: v.setAt,
        });
  } catch {
    // The file name only: its content is personal data. Once per bad spell.
    if (!unreadableLogged)
      console.error("[mail] could not read member-emails.json");
    unreadableLogged = true;
    return null;
  }
  unreadableLogged = false;
  return map;
}

// Reads see no addresses while the file is unreadable; the cache stays unset,
// so a fixed file is read again on the next call.
function load(): Map<string, MemberEmail> {
  if (cache) return cache;
  const map = readFile();
  if (map) cache = map;
  return map ?? new Map<string, MemberEmail>();
}

// The rows to change. Throws while the file is unreadable, so the file stays
// as it is for a person to fix.
function loadWritable(): Map<string, MemberEmail> {
  load();
  if (!cache) throw new Error("member-emails.json is unreadable");
  return cache;
}

function persist(map: Map<string, MemberEmail>): void {
  ensureMailDir();
  atomicWriteFileSync(
    MEMBER_EMAILS_FILE,
    JSON.stringify(Object.fromEntries(map), null, 2),
    0o600,
  );
}

// After every saved change (part 4: an unknown-email card closes once a
// member holds its address). A throw is logged and swallowed.
let onChanged: () => void = () => {};
export function setOnMemberEmailsChanged(cb: () => void): void {
  onChanged = cb;
}

// Apply `change` to a copy and save it; memory changes only after the save.
function write(change: (next: Map<string, MemberEmail>) => void): void {
  const next = new Map(loadWritable());
  change(next);
  persist(next);
  cache = next;
  try {
    onChanged();
  } catch {
    console.error("[mail] member email change hook threw");
  }
}

export function getMemberEmail(userId: string): MemberEmail | null {
  const e = load().get(userId);
  return e ? { ...e } : null;
}

// The member holding this normalized address, confirmed or not.
export function findMemberByEmail(email: string): string | null {
  for (const [userId, e] of load()) if (e.email === email) return userId;
  return null;
}

// Set a member's address (normalized by the caller). The same address keeps
// its confirmation; a new one starts unconfirmed. An address another member
// holds is refused. Synchronous: the check and the write cannot interleave.
export function setMemberEmail(
  userId: string,
  email: string,
): SetMemberEmailResult {
  const holder = findMemberByEmail(email);
  if (holder !== null && holder !== userId)
    return { ok: false, error: "email_taken" };
  const previous = getMemberEmail(userId);
  if (previous?.email === email)
    return { ok: true, changed: false, previous, current: previous };
  const current: MemberEmail = { email, confirmedAt: null, setAt: Date.now() };
  write((next) => next.set(userId, current));
  return { ok: true, changed: true, previous, current: { ...current } };
}

// Mark the member's address confirmed when it still hashes to `hash`.
export function confirmMemberEmail(userId: string, hash: string): boolean {
  const e = load().get(userId);
  if (!e || addressHash(e.email) !== hash) return false;
  if (e.confirmedAt !== null) return true;
  write((next) => next.set(userId, { ...e, confirmedAt: Date.now() }));
  return true;
}

// Remove the member's address; returns what was removed.
export function removeMemberEmail(userId: string): MemberEmail | null {
  const e = loadWritable().get(userId);
  if (!e) return null;
  write((next) => next.delete(userId));
  return { ...e };
}

export function _testResetMemberEmails(): void {
  cache = null;
  unreadableLogged = false;
}
