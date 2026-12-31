// What an app may send to POST /api/app/messages: the rules of its body, and
// how often.

import {
  APP_MESSAGES_EVERY_MAX,
  APP_MESSAGES_EVERY_MIN,
  APP_MESSAGES_ID_MAX,
  APP_MESSAGES_ITEMS_MAX,
  APP_MESSAGES_TEXT_MAX,
  APP_MESSAGE_RESULTS,
  type AppMessagesReq,
} from "../../shared/message-log.ts";

// A sender's clock can be a little ahead of the office's.
export const APP_REPORT_AHEAD_MS = 60_000;

const REPORT_FIELDS = ["state", "problem", "everySeconds", "items"];
const ITEM_FIELDS = ["id", "chat", "at", "result", "reason", "agentId"];

// A control character, a line separator, or one that turns the direction of
// the text around it.
const UNSAFE_CHARS_RE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWhole = (value: unknown, min: number, max: number): boolean =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

const isText = (value: unknown, max: number): boolean =>
  typeof value === "string" &&
  value.trim() !== "" &&
  value.length <= max &&
  !UNSAFE_CHARS_RE.test(value);

const textRule = (max: number) =>
  `must be 1 to ${max} characters of plain text on one line`;

// What is wrong with one item, after the name of its field; null when nothing.
function itemFault(item: unknown, now: number): string | null {
  if (!isObject(item)) return " must be an object";
  const unknown = Object.keys(item).find((k) => !ITEM_FIELDS.includes(k));
  if (unknown !== undefined) return `.${unknown} is not a field of an item`;
  if (!isText(item.id, APP_MESSAGES_ID_MAX))
    return `.id ${textRule(APP_MESSAGES_ID_MAX)}`;
  if (!isText(item.chat, APP_MESSAGES_TEXT_MAX))
    return `.chat ${textRule(APP_MESSAGES_TEXT_MAX)}`;
  if (!isWhole(item.at, 0, now + APP_REPORT_AHEAD_MS))
    return ".at must be a whole number of epoch milliseconds, not in the future";
  if (!(APP_MESSAGE_RESULTS as readonly unknown[]).includes(item.result))
    return `.result must be one of ${APP_MESSAGE_RESULTS.join(", ")}`;
  if (item.reason !== undefined && !isText(item.reason, APP_MESSAGES_TEXT_MAX))
    return `.reason ${textRule(APP_MESSAGES_TEXT_MAX)}, or absent`;
  if (
    item.agentId !== undefined &&
    (typeof item.agentId !== "string" || item.agentId === "")
  )
    return ".agentId must be a non-empty string, or absent";
  return null;
}

function reportFault(body: unknown, now: number): string | null {
  if (!isObject(body)) return "the body must be an object";
  const { state, problem, everySeconds, items } = body;
  const unknown = Object.keys(body).find((k) => !REPORT_FIELDS.includes(k));
  if (unknown !== undefined) return `${unknown} is not a field of a report`;
  if (state !== "ok" && state !== "problem")
    return "state must be ok or problem";
  if (state === "ok" && problem !== undefined)
    return "problem goes only with state problem";
  if (state === "problem" && !isText(problem, APP_MESSAGES_TEXT_MAX))
    return `problem ${textRule(APP_MESSAGES_TEXT_MAX)}`;
  if (
    everySeconds !== undefined &&
    !isWhole(everySeconds, APP_MESSAGES_EVERY_MIN, APP_MESSAGES_EVERY_MAX)
  )
    return `everySeconds must be a whole number from ${APP_MESSAGES_EVERY_MIN} to ${APP_MESSAGES_EVERY_MAX}, or absent`;
  if (items === undefined) return null;
  if (!Array.isArray(items) || items.length > APP_MESSAGES_ITEMS_MAX)
    return `items must be a list of at most ${APP_MESSAGES_ITEMS_MAX}`;
  for (const [i, item] of items.entries()) {
    const fault = itemFault(item, now);
    if (fault !== null) return `items[${i}]${fault}`;
  }
  return null;
}

// The body as a report, or what is wrong with it: the text names the field.
export function parseAppReport(
  body: unknown,
  now: number,
): { ok: true; report: AppMessagesReq } | { ok: false; message: string } {
  const message = reportFault(body, now);
  return message === null
    ? { ok: true, report: body as AppMessagesReq }
    : { ok: false, message };
}

export const APP_REPORT_LIMIT = 30;
export const APP_REPORT_WINDOW_MS = 60_000;

// Per source (appSourceId), in memory.
export interface AppReportLimiter {
  // Spends one report. Refused: the seconds to wait.
  take(source: string): { ok: true } | { ok: false; retryAfterSec: number };
  forget(source: string): void;
  clear(): void;
}

export function createAppReportLimiter(now: () => number): AppReportLimiter {
  // The times of the reports in the window, oldest first.
  const taken = new Map<string, number[]>();
  return {
    take(source) {
      const at = now();
      const recent = (taken.get(source) ?? []).filter(
        (t) => t > at - APP_REPORT_WINDOW_MS,
      );
      if (recent.length >= APP_REPORT_LIMIT)
        return {
          ok: false,
          retryAfterSec: Math.ceil(
            (recent[0] + APP_REPORT_WINDOW_MS - at) / 1000,
          ),
        };
      taken.set(source, [...recent, at]);
      return { ok: true };
    },
    forget(source) {
      taken.delete(source);
    },
    clear() {
      taken.clear();
    },
  };
}

export const appReportLimiter = createAppReportLimiter(() => Date.now());

// TEST-ONLY: the harness starts the office again in one process.
export function _testResetAppReportLimits(): void {
  appReportLimiter.clear();
}
