// What an address answered at OFFICE_CARD_PATH (shared/floors.ts): the office
// card, an office from before the card ("outdated"), a locked office
// ("locked"), or no Isomux office (null). Pure: the office server
// (server/office-card.ts) and the phone apps (mobile/web/native.ts) each read
// the answer their own way and judge it here.

import { MAX_FLOOR_NAME_CHARS, type OfficeCard } from "./floors.ts";

export interface OfficeAnswer {
  status: number;
  contentType: string | null;
  // The LOCKED_HEADER value (shared/errors.ts), or null.
  locked: string | null;
  text: string;
}

export type OfficeReading = OfficeCard | "outdated" | "locked" | null;

export function readOfficeAnswer(answer: OfficeAnswer): OfficeReading {
  if (answer.status === 503) return answer.locked === "1" ? "locked" : null;
  if (answer.status === 401)
    return answer.contentType?.startsWith("application/json") &&
      isWallRefusal(answer.text)
      ? "outdated"
      : null;
  return answer.status === 200 ? parseCard(answer.text) : null;
}

// An office from before the card has no route for it, so its auth wall
// answers a cookieless JSON request with 401 and exactly this body
// (server/auth-middleware.ts unauthorized(), every release up to v2026.10.29).
function isWallRefusal(text: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return false;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const keys = Object.keys(raw);
  return (
    keys.length === 1 &&
    (raw as Record<string, unknown>).error === "unauthenticated"
  );
}

function parseCard(text: string): OfficeCard | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { isomux, name } = raw as Record<string, unknown>;
  if (isomux !== 1) return null;
  if (name === null) return { isomux: 1, name: null };
  if (typeof name !== "string") return null;
  return { isomux: 1, name: cutName(name.trim()) || null };
}

// At most MAX_FLOOR_NAME_CHARS UTF-16 units, never half a surrogate pair.
function cutName(name: string): string {
  if (name.length <= MAX_FLOOR_NAME_CHARS) return name;
  let cut = name.slice(0, MAX_FLOOR_NAME_CHARS);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd();
}
