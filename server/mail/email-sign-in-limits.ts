// Rate limits of the wall's email field (task 3be8a01f part 3), in memory: a
// restart resets them. Every POST /auth/email-link is counted before the
// answer, matched or not, so the limits do not tell which addresses are
// members. A request over any limit gets the same answer, enqueues nothing
// and is counted in no window: the windows hold the requests the office
// admitted. Windows slide: timestamps per key, pruned on access, and a key
// with no timestamps left is dropped.
//
// The office day cap counts mails SENT (in the deferred job, after the
// answer), so random addresses cannot use it up.

import { isIP } from "net";
import { trustedProxy } from "../proxy-trust.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Flood bounds and limits. The office-wide request limit and the address key
// cap hold even when the per-IP limit is skipped; a normal office is far
// below each.
export const EMAIL_LINK_LIMITS = {
  perClientPerHour: 10,
  perAddressPerMinute: 1,
  perAddressPerHour: 3,
  perAddressPerDay: 10,
  officePerHour: 300,
  // At the cap, a new address counts as over its limit.
  maxAddressKeys: 10_000,
} as const;

export interface EmailLinkRequest {
  // The rate-limit key from proxy-trust (where.client).
  client: string;
  // False when every visitor shares one address: a loopback peer with a
  // forwarding header and no trusted proxy declared.
  countClient: boolean;
  // The normalized address, or null for a refused input (counts against the
  // per-client and office-wide limits only).
  email: string | null;
}

function isLoopback(address: string): boolean {
  const a = address.startsWith("::ffff:") ? address.slice(7) : address;
  const kind = isIP(a);
  if (kind === 4) return a.split(".")[0] === "127";
  if (kind === 6) return a === "::1";
  return false;
}

// True when the per-client limit applies to a request from `where`. A
// loopback client off the box (it carries a forwarding header) with no
// trusted proxy declared is a same-host tunnel the owner did not declare:
// every visitor has the same address, so the limit is skipped.
export function clientLimitApplies(where: {
  onBox: boolean;
  client: string;
}): boolean {
  return !(
    !where.onBox &&
    trustedProxy() === "none" &&
    isLoopback(where.client)
  );
}

let clock: () => number = Date.now;
export function emailLinkNow(): number {
  return clock();
}

const clients = new Map<string, number[]>();
const addresses = new Map<string, number[]>();
let office: number[] = [];
let mailsSent: number[] = [];
let lastCapRefusalAt: number | null = null;
let lastSweepAt = 0;

// Timestamps of `key` younger than `window` (the stored list is pruned).
function recent(list: number[], now: number, window: number): number[] {
  const from = list.findIndex((t) => t > now - window);
  return from === -1 ? [] : from === 0 ? list : list.slice(from);
}

// Drops the keys whose newest request is older than their longest window,
// at most once a minute, so the maps do not keep dead keys.
function sweep(now: number): void {
  if (now - lastSweepAt < MINUTE) return;
  lastSweepAt = now;
  for (const [k, list] of clients)
    if (!list.length || list[list.length - 1] <= now - HOUR) clients.delete(k);
  for (const [k, list] of addresses)
    if (!list.length || list[list.length - 1] <= now - DAY) addresses.delete(k);
}

// Counts the request and says whether it is within every limit.
export function admitEmailLinkRequest(req: EmailLinkRequest): boolean {
  const now = clock();
  sweep(now);
  const L = EMAIL_LINK_LIMITS;
  office = recent(office, now, HOUR);
  if (office.length >= L.officePerHour) return false;

  let clientList: number[] | null = null;
  if (req.countClient) {
    clientList = recent(clients.get(req.client) ?? [], now, HOUR);
    if (clientList.length >= L.perClientPerHour) return false;
  }

  let addressList: number[] | null = null;
  if (req.email !== null) {
    const known = addresses.get(req.email);
    if (!known && addresses.size >= L.maxAddressKeys) return false;
    addressList = recent(known ?? [], now, DAY);
    if (
      addressList.length >= L.perAddressPerDay ||
      recent(addressList, now, HOUR).length >= L.perAddressPerHour ||
      recent(addressList, now, MINUTE).length >= L.perAddressPerMinute
    )
      return false;
  }

  office.push(now);
  if (clientList) clients.set(req.client, [...clientList, now]);
  if (addressList && req.email !== null)
    addresses.set(req.email, [...addressList, now]);
  return true;
}

// The office's mails a day: 10 x matchable members + 20.
export function officeDayCap(matchable: number): number {
  return 10 * matchable + 20;
}

// Takes one mail from the office cap (the mails of the last 24 hours). At
// the cap: ok false, and firstToday true for the first refusal in 24 hours
// (the owners' page).
export function takeOfficeDayMail(
  matchable: number,
): { ok: true } | { ok: false; firstToday: boolean } {
  const now = clock();
  mailsSent = recent(mailsSent, now, DAY);
  if (mailsSent.length < officeDayCap(matchable)) {
    mailsSent.push(now);
    return { ok: true };
  }
  const firstToday = lastCapRefusalAt === null || now - lastCapRefusalAt >= DAY;
  if (firstToday) lastCapRefusalAt = now;
  return { ok: false, firstToday };
}

export function _testSetEmailLinkClock(now: (() => number) | null): void {
  clock = now ?? Date.now;
}
export function _testResetEmailSignInLimits(): void {
  clock = Date.now;
  clients.clear();
  addresses.clear();
  office = [];
  mailsSent = [];
  lastCapRefusalAt = null;
  lastSweepAt = 0;
}
