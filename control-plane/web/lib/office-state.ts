/**
 * The state of an office, as its page, its card on the home page and the MCP
 * give it. They all take it from here, so that they never disagree.
 */

import type { ProgressView } from "./services.server";
import type { PlainMessageKey } from "./i18n/translate";

/** Whether the office does not answer our outside checks. */
export function officeNotAnswering(
  attention: Pick<ProgressView["attention"][number], "kind">[],
): boolean {
  return attention.some((item) => item.kind === "office_down");
}

export interface OfficeStateFacts {
  ended: boolean;
  poweredOff: boolean;
  notAnswering: boolean;
  /** The setup is done. It stays true while the office is down. */
  ready: boolean;
}

/** The chip's `data-state` and its word. */
export function officeChip(facts: OfficeStateFacts): {
  state: "ended" | "powered-off" | "failed" | "done" | "active";
  word: PlainMessageKey;
} {
  if (facts.ended) return { state: "ended", word: "home.ended" };
  if (facts.poweredOff)
    return { state: "powered-off", word: "home.poweredOff" };
  if (facts.notAnswering)
    return { state: "failed", word: "office.notAnswering" };
  return facts.ready
    ? { state: "done", word: "home.ready" }
    : { state: "active", word: "home.notReady" };
}
