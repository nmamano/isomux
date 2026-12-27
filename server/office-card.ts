// The public office card (shared/floors.ts OFFICE_CARD_PATH) and the probe
// another office runs against it before it adds a floor.
//
// The card is answered before the auth wall: it reads and sets no cookie, and
// its body is the office name the sign-in page title already shows. The probe
// sends no credentials, follows no redirect and reads a few KB at most. It
// tells four answers apart at one fixed path: a card, the auth wall of an
// office from before the card ("outdated"), a locked office ("locked"), and
// anything else (null).

import { OFFICE_CARD_PATH, type OfficeCard } from "../shared/floors.ts";
import { LOCKED_HEADER } from "../shared/errors.ts";
import {
  readOfficeAnswer,
  type OfficeAnswer,
  type OfficeReading,
} from "../shared/office-answer.ts";

export const OFFICE_PROBE_TIMEOUT_MS = 8_000;
export const OFFICE_CARD_MAX_BYTES = 4096;

export function officeCardResponse(name: string | null): Response {
  const card: OfficeCard = { isomux: 1, name: name?.trim() || null };
  return new Response(JSON.stringify(card), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export interface OfficeProbeOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

// The office card at `origin`; "outdated" when the address answers as an
// Isomux office from before the card; "locked" when it answers as a locked
// office (server/locked-office.ts); null when it does not answer as an
// Isomux office. The timeout covers the whole read, body included. The name
// is trimmed, a blank one is null, and a long one is cut to
// MAX_FLOOR_NAME_CHARS.
export async function probeOffice(
  origin: string,
  opts: OfficeProbeOptions = {},
): Promise<OfficeReading> {
  const doFetch = opts.fetch ?? fetch;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, opts.timeoutMs ?? OFFICE_PROBE_TIMEOUT_MS);
  });
  const read = async (): Promise<OfficeReading> => {
    const res = await doFetch(origin + OFFICE_CARD_PATH, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const answer: OfficeAnswer = {
      status: res.status,
      contentType: res.headers.get("content-type"),
      locked: res.headers.get(LOCKED_HEADER),
      text: "",
    };
    if (res.body && (res.status === 200 || res.status === 401)) {
      const text = await readCapped(res.body, OFFICE_CARD_MAX_BYTES);
      if (text === null) return null;
      answer.text = text;
    } else {
      void res.body?.cancel().catch(() => {});
    }
    return readOfficeAnswer(answer);
  };
  try {
    return await Promise.race([read().catch(() => null), timedOut]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// The body as text, or null when it passes `max` bytes.
async function readCapped(
  body: ReadableStream<Uint8Array>,
  max: number,
): Promise<string | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
