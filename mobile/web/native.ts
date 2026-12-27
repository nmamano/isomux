// What the first screen asks of the app around it.

import { LOCKED_HEADER } from "../../shared/errors.ts";
import type { OfficeAnswer } from "../../shared/office-answer.ts";

// How an office view ended: the person left it, or the office did not load.
export type OfficeViewEnd = "closed" | "failed";

// What Capacitor's native HTTP resolves with (9.2.1). data is the parsed value
// of a JSON body and a string for any other; header names are lowercase on iOS
// and as the server sent them on Android.
export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  data: unknown;
}

export function toOfficeAnswer(result: HttpResult): OfficeAnswer {
  const header = (name: string) =>
    Object.entries(result.headers).find(
      ([key]) => key.toLowerCase() === name.toLowerCase(),
    )?.[1] ?? null;
  return {
    status: result.status,
    contentType: header("content-type"),
    locked: header(LOCKED_HEADER),
    text:
      typeof result.data === "string"
        ? result.data
        : (JSON.stringify(result.data) ?? ""),
  };
}

export interface Native {
  // The answer at the office card's address, read outside the page: an office
  // allows no other site to read it. Null when nothing answers in 8 s.
  readCard(origin: string): Promise<OfficeAnswer | null>;
  // Opens the office over this screen, and resolves when that view ends.
  openOffice(office: { url: string; origin: string }): Promise<OfficeViewEnd>;
  // Opens a page in the phone's browser.
  openOutside(url: string): void;
}
