// The deliveries each webhook refused in a row, and when somebody was last
// told (task 5a0898d5). A hook whose sender signs with an old secret refuses
// every delivery, and the sender alone sees the 401. After a few refusals in
// a row the office tells one receiver (server/webhook-notice.ts).
//
// File: STATE_ROOT/webhooks/refusals.json, {[hookId]: RefusalState}. It holds
// no secret and nothing from a request. A counter, not a truth: a file that
// cannot be read is logged and counts as empty.
//
// ANYONE WHO KNOWS THE ADDRESS CAN CAUSE A REFUSAL, so a hook tells at most
// once in NOTICE_GAP_MS, and its row stops at REFUSALS_BEFORE_NOTICE: past
// it a refusal writes nothing until the notice is due. The state is stored
// before the tell, and a failed write keeps it in memory, so neither a throw
// nor a full disk lifts the limit.
//
// LEAF: the clock, the directory, the writer and the receivers are injected.

import { chmodSync, mkdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { STATE_ROOT } from "../config.ts";
import { atomicWriteFileSync } from "../persistence.ts";
import type { WebhookRecord } from "../../shared/types.ts";

export const REFUSALS_BEFORE_NOTICE = 3;
export const NOTICE_GAP_MS = 24 * 60 * 60 * 1000;

export type WebhookRefusalReason = "bad_signature" | "secret_missing";

export interface RefusalState {
  // Refusals since the last accepted delivery or notice, at most
  // REFUSALS_BEFORE_NOTICE.
  row: number;
  noticedAt: number | null;
  // The member whose ask about this hook is open.
  askOf: string | null;
}

export interface WebhookRefusalsOptions {
  // STATE_ROOT/webhooks; tests point it elsewhere.
  dir?: string;
  now?: () => number;
  writeFile?: (path: string, data: string) => void;
  // Tells one receiver. The member whose ask it opened, or null.
  tell: (record: WebhookRecord, reason: WebhookRefusalReason) => string | null;
  closeAsk: (userId: string, hookId: string) => void;
}

// No method throws: ingress calls the first two while it answers a request.
export interface WebhookRefusals {
  refused(record: WebhookRecord, reason: WebhookRefusalReason): void;
  // A delivery passed the signature check, the hook went off, or it passed
  // to another owner: the row ends and the open ask closes. noticedAt stays,
  // so none of these lifts the daily limit.
  settled(hookId: string): void;
  // Somebody was told that the hook has a new secret (a manager change).
  // `askOf`: the member whose ask was opened for it, or null.
  secretChanged(hookId: string, askOf: string | null): void;
  // The hook is deleted.
  forget(hookId: string): void;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function isState(v: unknown): v is RefusalState {
  return (
    isPlainObject(v) &&
    Number.isInteger(v.row) &&
    (v.row as number) >= 0 &&
    (v.noticedAt === null || Number.isFinite(v.noticedAt)) &&
    (v.askOf === null || typeof v.askOf === "string")
  );
}

export function createWebhookRefusals(
  options: WebhookRefusalsOptions,
): WebhookRefusals {
  const dir = resolve(options.dir ?? join(STATE_ROOT, "webhooks"));
  const file = join(dir, "refusals.json");
  const now = options.now ?? (() => Date.now());
  const writeFile = options.writeFile ?? atomicWriteFileSync;

  const load = (): Map<string, RefusalState> => {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf-8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`[webhooks] ${file} counts as empty:`, err);
      return new Map();
    }
    const entries = isPlainObject(raw) ? Object.entries(raw) : [];
    return new Map(
      entries.filter((entry): entry is [string, RefusalState] =>
        isState(entry[1]),
      ),
    );
  };
  let loaded: Map<string, RefusalState> | null = null;
  const states = () => (loaded ??= load());

  const save = () => {
    try {
      // The folder holds the secrets file too (registry.ts).
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      writeFile(file, JSON.stringify(Object.fromEntries(states())));
    } catch (err) {
      console.error(`[webhooks] could not write ${file}:`, err);
    }
  };
  // Memory first: it keeps the state when the write fails.
  const put = (hookId: string, state: RefusalState) => {
    states().set(hookId, state);
    save();
  };
  const stateOf = (hookId: string): RefusalState =>
    states().get(hookId) ?? { row: 0, noticedAt: null, askOf: null };

  const close = (userId: string, hookId: string) => {
    try {
      options.closeAsk(userId, hookId);
    } catch (err) {
      console.error(`[webhooks] the ask on ${hookId} did not close:`, err);
    }
  };
  // Every ask of a hook has the same key, so an ask of the same member is the
  // one just opened and stays.
  const setAskOf = (hookId: string, askOf: string | null) => {
    const state = stateOf(hookId);
    if (state.askOf === askOf) return;
    put(hookId, { ...state, askOf });
    if (state.askOf !== null) close(state.askOf, hookId);
  };

  return {
    refused(record, reason) {
      const state = stateOf(record.id);
      const t = now();
      // The distance, so a noticedAt from a clock that ran ahead does not
      // silence the hook for longer than the gap.
      const due =
        state.noticedAt === null ||
        Math.abs(t - state.noticedAt) >= NOTICE_GAP_MS;
      const row = Math.min(state.row + 1, REFUSALS_BEFORE_NOTICE);
      if (row < REFUSALS_BEFORE_NOTICE || !due) {
        if (row !== state.row) put(record.id, { ...state, row });
        return;
      }
      put(record.id, { ...state, row: 0, noticedAt: t });
      try {
        setAskOf(record.id, options.tell(record, reason));
      } catch (err) {
        console.error(`[webhooks] nobody was told about ${record.id}:`, err);
      }
    },

    settled(hookId) {
      const state = stateOf(hookId);
      if (state.row === 0 && state.askOf === null) return;
      put(hookId, { ...state, row: 0, askOf: null });
      if (state.askOf !== null) close(state.askOf, hookId);
    },

    secretChanged(hookId, askOf) {
      put(hookId, { ...stateOf(hookId), row: 0, noticedAt: now() });
      setAskOf(hookId, askOf);
    },

    forget(hookId) {
      const { askOf } = stateOf(hookId);
      if (!states().delete(hookId)) return;
      save();
      if (askOf !== null) close(askOf, hookId);
    },
  };
}
