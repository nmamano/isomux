// The owners' card for an email no member has (task 3be8a01f part 4). A
// visitor types an address on the wall that no member holds, confirmed or
// not. The deferred job (email-sign-in.ts) calls noteUnknownEmail after the
// wall limits; the visitor's answer is the same as for a member.
//
// What is kept, all in the mail dir (mode 0600, temp + rename, guarded by the
// safety hooks as a credential store):
// - mail/unknown-email-key: the HMAC key for the seen hashes. Out of backups
//   and office moves (a restore or a move starts a new key, so the old seen
//   hashes stop matching: at worst one more card per address).
// - mail/unknown-emails.json: the seen hashes (HMAC of the address, one per
//   address carded in the last 30 days) and the times of the cards made in
//   the last 24 hours. In backups.
// - mail/unknown-email-cards.json: the side store, card key -> address and
//   when it was carded. The address never goes into the ask (ask_history
//   keeps prompts forever, and agents read asks); a person's browser reads it
//   through unknownEmailCards.get. In backups.
//
// Card lifetime is one rule, applied by reconcileUnknownEmailCards: an open
// card closes when a member holds its address, when its side entry is older
// than 30 days, or when it has no side entry. A side entry goes when no open
// card carries its key. Dismiss closes only the owner's own card.
//
// A file that exists and cannot be read is never treated as empty: no card
// is made and nothing is closed, and the file stays as it is for a person.
//
// Every read-modify-write of the two JSON files is synchronous: no await runs
// between the read and the write.

import { createHmac, randomBytes } from "crypto";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import type { AskStore } from "../asks.ts";
import { listUsers } from "../users.ts";
import { atomicWriteFileSync } from "../persistence.ts";
import {
  UNKNOWN_EMAIL_OFFICE,
  unknownEmailCardKeyOf,
  unknownEmailPageKey,
} from "../unknown-email-key.ts";
import { MAIL_DIR, ensureMailDir, findMemberByEmail } from "./member-emails.ts";
import { emailSignInLive, loadEmailSignIn } from "./email-sign-in-settings.ts";

export const UNKNOWN_EMAIL_KEY_FILE = join(MAIL_DIR, "unknown-email-key");
export const UNKNOWN_EMAILS_FILE = join(MAIL_DIR, "unknown-emails.json");
export const UNKNOWN_EMAIL_CARDS_FILE = join(
  MAIL_DIR,
  "unknown-email-cards.json",
);

export const UNKNOWN_EMAIL_LIMITS = {
  // One card per address in this window.
  perAddressMs: 30 * 24 * 60 * 60 * 1000,
  // At most this many addresses carded in the last 24 hours, however many
  // owners each card goes to.
  cardsPerDay: 5,
  dayMs: 24 * 60 * 60 * 1000,
  // A side entry older than this closes its cards.
  cardLifetimeMs: 30 * 24 * 60 * 60 * 1000,
} as const;

export interface UnknownEmailCardEntry {
  address: string;
  at: number;
}

// The seen file: HMAC of each address carded in the last 30 days -> when,
// and the times of the cards made in the last 24 hours.
interface Seen {
  seen: Record<string, number>;
  carded: number[];
}
type Side = Record<string, UnknownEmailCardEntry>;

// Test clock; Date.now otherwise.
let now: () => number = () => Date.now();
export function _testSetUnknownEmailClock(clock: (() => number) | null): void {
  now = clock ?? (() => Date.now());
}
export function _unknownEmailNow(): number {
  return now();
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

// The parsed file, {} when it does not exist, null when it cannot be read.
function readJson(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    // The file name only: the content is about strangers' addresses.
    console.error(`[mail] could not read ${path.slice(MAIL_DIR.length + 1)}`);
    return null;
  }
}

function writeJson(path: string, value: unknown): void {
  ensureMailDir();
  atomicWriteFileSync(path, JSON.stringify(value, null, 2), 0o600);
}

function readSeen(): Seen | null {
  const raw = readJson(UNKNOWN_EMAILS_FILE);
  if (!raw) return null;
  const seen: Record<string, number> = {};
  if (isObject(raw.seen))
    for (const [h, at] of Object.entries(raw.seen))
      if (typeof at === "number") seen[h] = at;
  const carded = Array.isArray(raw.carded)
    ? raw.carded.filter((t): t is number => typeof t === "number")
    : [];
  return { seen, carded };
}

function readSide(): Side | null {
  const raw = readJson(UNKNOWN_EMAIL_CARDS_FILE);
  if (!raw) return null;
  const side: Side = {};
  for (const [key, v] of Object.entries(raw))
    if (
      isObject(v) &&
      typeof v.address === "string" &&
      typeof v.at === "number"
    )
      side[key] = { address: v.address, at: v.at };
  return side;
}

// The HMAC key, made on first use. null when it exists and cannot be read.
function hmacKey(): Buffer | null {
  if (!existsSync(UNKNOWN_EMAIL_KEY_FILE)) {
    const key = randomBytes(32);
    ensureMailDir();
    atomicWriteFileSync(UNKNOWN_EMAIL_KEY_FILE, key.toString("hex"), 0o600);
    return key;
  }
  try {
    const key = Buffer.from(
      readFileSync(UNKNOWN_EMAIL_KEY_FILE, "utf8").trim(),
      "hex",
    );
    if (key.length < 32) throw new Error("short key");
    return key;
  } catch {
    console.error("[mail] could not read unknown-email-key");
    return null;
  }
}

// The deferred job's part for an address no member holds. In order: the
// setting (off: nothing is written), stillCurrent, the 30-day check, the day
// cap (a dropped address stores nothing), then the seen hash and the day
// count, then the side entry under a new random key, then the owners' cards
// (the hook). No await runs from the stillCurrent check to the last write.
// Never throws.
export function noteUnknownEmail(
  email: string,
  stillCurrent: () => boolean,
): void {
  try {
    if (!loadEmailSignIn().notifyUnknown || !emailSignInLive()) return;
    if (!stillCurrent()) return;
    const t = now();
    const state = readSeen();
    const side = readSide();
    if (!state || !side) return;
    const { perAddressMs, dayMs, cardsPerDay } = UNKNOWN_EMAIL_LIMITS;
    for (const [h, at] of Object.entries(state.seen))
      if (t - at > perAddressMs) delete state.seen[h];
    state.carded = state.carded.filter((at) => t - at <= dayMs);
    const key = hmacKey();
    if (!key) return;
    const hash = createHmac("sha256", key).update(email).digest("hex");
    if (state.seen[hash] !== undefined) return;
    if (state.carded.length >= cardsPerDay) return;
    state.seen[hash] = t;
    state.carded.push(t);
    writeJson(UNKNOWN_EMAILS_FILE, state);
    const cardKey = randomBytes(16).toString("hex");
    side[cardKey] = { address: email, at: t };
    writeJson(UNKNOWN_EMAIL_CARDS_FILE, side);
    onCard(cardKey);
  } catch {
    console.error("[mail] the unknown-email card could not be made");
  }
}

// The address of an open unknown-email card, or null.
export function unknownEmailCardAddress(cardKey: string): string | null {
  return readSide()?.[cardKey]?.address ?? null;
}

// The reconcile closes asks, and each closed card runs it again (the ask
// store's change hook): the inner run is skipped.
let reconciling = false;

// Applies the lifetime rule above to every open card and side entry. Runs on
// every member-email change, on every ask close and at boot. Never throws.
export function reconcileUnknownEmailCards(store: AskStore | undefined): void {
  if (!store || reconciling) return;
  reconciling = true;
  try {
    const side = readSide();
    if (!side) return;
    const t = now();
    const carried = new Set<string>();
    for (const entry of store.listAll()) {
      const key = unknownEmailCardKeyOf(entry);
      if (key === null) continue;
      const e = side[key];
      if (
        !e ||
        findMemberByEmail(e.address) !== null ||
        t - e.at > UNKNOWN_EMAIL_LIMITS.cardLifetimeMs
      )
        store.remove(entry.id, { outcome: "done" });
      else carried.add(key);
    }
    const gone = Object.keys(side).filter((key) => !carried.has(key));
    if (gone.length > 0) {
      for (const key of gone) delete side[key];
      writeJson(UNKNOWN_EMAIL_CARDS_FILE, side);
    }
  } catch {
    console.error("[mail] unknown-email cards could not be reconciled");
  } finally {
    reconciling = false;
  }
}

// The clock's part of the lifetime rule, so a quiet office deletes too: the
// reconcile (a side entry 30 days old goes with its cards), then the seen
// file pruned (hashes older than 30 days, card times older than 24 hours),
// written only on a change. An unreadable seen file stays as it is. The
// main process runs it every minute. Never throws.
export function sweepUnknownEmails(store: AskStore | undefined): void {
  reconcileUnknownEmailCards(store);
  try {
    if (!existsSync(UNKNOWN_EMAILS_FILE)) return;
    const state = readSeen();
    if (!state) return;
    const t = now();
    const before = Object.keys(state.seen).length + state.carded.length;
    for (const [h, at] of Object.entries(state.seen))
      if (t - at > UNKNOWN_EMAIL_LIMITS.perAddressMs) delete state.seen[h];
    state.carded = state.carded.filter(
      (at) => t - at <= UNKNOWN_EMAIL_LIMITS.dayMs,
    );
    if (Object.keys(state.seen).length + state.carded.length !== before)
      writeJson(UNKNOWN_EMAILS_FILE, state);
  } catch {
    console.error("[mail] the unknown-email seen file could not be pruned");
  }
}

// Opens one card per owner for a new side entry (isomux-office.ts sets it to
// openUnknownEmailCards with the ask store).
let onCard: (cardKey: string) => void = () => {};
export function setOnUnknownEmailCard(cb: (cardKey: string) => void): void {
  onCard = cb;
}

const CARD_PROMPT =
  `Someone asked to sign in with an email no member has.\n\n` +
  `Anyone can type any address on the sign-in page: Isomux did not check ` +
  `that this person owns it.`;

// One P2 office ask per owner that rings nobody (asks.ts ringsNobody: no
// alarm, push or Ack; task 1251e31d), with the page key from the card key.
// The prompt carries no address. Then the reconcile, which drops the side
// entry when no card could be made. Never throws.
export function openUnknownEmailCards(
  store: AskStore | undefined,
  cardKey: string,
): void {
  if (!store) return;
  const key = unknownEmailPageKey(cardKey);
  for (const owner of listUsers().filter((u) => u.role === "owner")) {
    try {
      const source = {
        kind: "office" as const,
        feature: UNKNOWN_EMAIL_OFFICE.feature,
        memberUserId: owner.id,
      };
      if (store.openPaged(source, key)) continue;
      const made = store.create({
        agentId: "",
        memberUserId: owner.id,
        office: { ...UNKNOWN_EMAIL_OFFICE },
        prompt: CARD_PROMPT,
        priority: "P2",
        page: { recipients: [], key },
      });
      if (!made.ok)
        console.error(`[mail] unknown-email card not opened: ${made.code}`);
    } catch {
      console.error("[mail] unknown-email card could not be opened");
    }
  }
  reconcileUnknownEmailCards(store);
}

export function _testResetUnknownEmail(): void {
  now = () => Date.now();
  reconciling = false;
}
