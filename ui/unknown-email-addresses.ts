// The typed addresses of unknown-email cards (task cd72cecd): one read of
// GET /api/unknown-email-cards/:askId per card, shared and kept, so the card
// draws its address on its first render instead of a placeholder that
// changes width when the read lands. No ask wire carries the address
// (internal-docs/member-email-sign-in-design.md), so the client reads it
// before the card shows: useAsksSync waits for it (capped) before the asks
// land, and useUnknownEmailPrefetch reads it for each card that arrives live.

import { useEffect } from "react";
import { ApiError, apiFetch } from "./api.ts";
import { useAppState } from "./store.tsx";
import type { UnknownEmailCardRes } from "../shared/contract-shapes.ts";

// askId -> the address, or null when the server refused the read (403: the
// card is not this owner's; 404: it closed). Any other failure (the network,
// a 5xx during a restart, a 429, a locked office's answer) is not kept.
const kept = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();

// The kept answer for a card: undefined when there is none yet.
export function keptUnknownEmailAddress(
  askId: string,
): string | null | undefined {
  return kept.has(askId) ? kept.get(askId) : undefined;
}

// The card's address, or null when the server refused the read. Any other
// failure resolves null too, but is not kept: the next caller reads again.
export function readUnknownEmailAddress(askId: string): Promise<string | null> {
  if (kept.has(askId)) return Promise.resolve(kept.get(askId) ?? null);
  const pending = inFlight.get(askId);
  if (pending) return pending;
  const read = apiFetch<UnknownEmailCardRes>(
    "GET",
    `/api/unknown-email-cards/${encodeURIComponent(askId)}`,
  ).then(
    (res) => {
      const address = typeof res?.address === "string" ? res.address : null;
      kept.set(askId, address);
      return address;
    },
    (err: unknown) => {
      if (
        err instanceof ApiError &&
        !err.locked &&
        (err.status === 403 || err.status === 404)
      )
        kept.set(askId, null);
      return null;
    },
  );
  const tracked = read.finally(() => {
    if (inFlight.get(askId) === tracked) inFlight.delete(askId);
  });
  inFlight.set(askId, tracked);
  return tracked;
}

// Reads the address of each of the member's open unknown-email cards that
// is not kept yet, whenever the asks change. Mounted once, by App.
export function useUnknownEmailPrefetch(): void {
  const { asks } = useAppState();
  useEffect(() => {
    for (const entry of asks)
      if (entry.unknownEmailCard && !kept.has(entry.id))
        void readUnknownEmailAddress(entry.id);
  }, [asks]);
}

// Tests: forget every kept address and read in flight.
export function resetUnknownEmailAddresses(): void {
  kept.clear();
  inFlight.clear();
}
