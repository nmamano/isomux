// What a browser session brought back from the provider and nobody clicked yet:
// the result of Test sign-in, and one offer, "Connect this account", from a
// passed test or from Connect. In memory, by the hash of the session.

import { randomBytes } from "crypto";
import type { CompanySignInReason } from "../../shared/contract-shapes.ts";
import type { CompanyIdentity } from "./provider.ts";
import type { StoredToken } from "./rules.ts";

const OFFER_TTL_MS = 10 * 60 * 1000;
const RESULT_TTL_MS = 24 * 60 * 60 * 1000;

export interface Offer {
  // The click sends it back: it connects the account that the page showed.
  id: string;
  from: "connect" | "test";
  identity: CompanyIdentity;
  // Null: the provider gave none, and the office holds one for this account.
  token: StoredToken | null;
  // providerHash of the provider that named the account.
  providerHash: string;
  // When the provider answered.
  at: number;
}

export type TestResult = { at: number; providerHash: string } & (
  | { ok: true; identity: CompanyIdentity }
  | { ok: false; reason: CompanySignInReason; detail: string | null }
);

const offers = new Map<string, Offer>();
const results = new Map<string, TestResult>();

function put<T extends { at: number }>(
  map: Map<string, T>,
  session: string,
  value: T,
  ttl: number,
) {
  const now = Date.now();
  for (const [key, old] of map) if (now - old.at >= ttl) map.delete(key);
  map.set(session, value);
}

export function putOffer(session: string, offer: Omit<Offer, "id">): void {
  const id = randomBytes(16).toString("hex");
  put(offers, session, { ...offer, id }, OFFER_TTL_MS);
}
export function offerOf(session: string | null): Offer | null {
  const offer = session === null ? undefined : offers.get(session);
  return offer && Date.now() - offer.at < OFFER_TTL_MS ? offer : null;
}
export function dropOffer(session: string): void {
  offers.delete(session);
}

export function putTestResult(session: string, result: TestResult): void {
  put(results, session, result, RESULT_TTL_MS);
}
export function testResultOf(session: string | null): TestResult | null {
  return (session !== null && results.get(session)) || null;
}

export function _testResetOffers(): void {
  offers.clear();
  results.clear();
}
