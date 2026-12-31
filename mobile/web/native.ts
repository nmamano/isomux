// What the first screen asks of the app around it.

import { LOCKED_HEADER } from "../../shared/errors.ts";
import type { OfficeAnswer } from "../../shared/office-answer.ts";
import type { ReportRequest } from "./report.ts";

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

// Why this page starts. "open": the person started the app. "leave": they
// asked for the list of offices before a page was there to hear it (onLeave).
// "stay": the page came again, while an office is open or was just left.
export type PageStart = "open" | "stay" | "leave";

// What the person tapped outside the app. origin: a notification, or something
// they shared; path comes from the message. link: an address of isomux.com that
// they opened with the app, unread. Any app can send one.
export type Tap = { origin: string; path: string } | { link: string };

export interface Native {
  // Call it once in each page, after onLeave.
  start(): Promise<PageStart>;
  // The person asked for the list of offices, on the iPhone: with the button
  // beside the home bar, or with a long press on the app's icon.
  // An office that was open is closed already.
  onLeave(listener: () => void): void;
  // The person tapped a notification of an office, shared something from another
  // app or opened a link with this one, and no office is open.
  onTap(listener: () => void): void;
  // The last tap, once. Null when there is none.
  takeTap(): Promise<Tap | null>;
  // Whether something that the person shared waits for the first office.
  hasShare(): Promise<boolean>;
  // The offices of this phone, for the notifications that come with no page and
  // for what the person shares.
  keepOffices(offices: { origin: string; name: string | null }[]): void;
  // The answer at the office card's address, read outside the page: an office
  // allows no other site to read it. Null when nothing answers in 8 s.
  readCard(origin: string): Promise<OfficeAnswer | null>;
  // CapacitorHttp's request, for Report.
  request(options: ReportRequest): Promise<HttpResult>;
  // Opens the office over this screen, and resolves when that view ends.
  openOffice(office: { url: string; origin: string }): Promise<OfficeViewEnd>;
  // Ends the office that opens or is open. Resolves when another can open.
  closeOffice(): Promise<void>;
  // Forgets what the app keeps for an office that goes from the list, also the
  // person's yes for the microphone there and its notifications. signOut: also
  // deletes the cookies of its host. Cookies know no port, so false when another
  // office of the list has the same host.
  forget(office: { origin: string; signOut: boolean }): Promise<void>;
  // Android's Back goes through the history of this page. The steps of the demo
  // stay in it when the demo is gone. The iPhone has no such way back.
  forgetHistory(): void;
  // Opens a page in the phone's browser.
  openOutside(url: string): void;
}
