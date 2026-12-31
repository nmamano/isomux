// The client of the old office, for a move into this office: its requests, one
// failure type with what the owner sees, the time and size limits of an answer,
// and the reading of an answer. office-move-in.ts and office-move-in-pass.ts
// call it.

import { isAbsolute, normalize } from "node:path";
import { errMessage } from "../shared/errors.ts";
import type { MoveInDeps } from "./office-move-in.ts";
import type { MoveInPairing } from "./office-move-in-state.ts";
import {
  MoveSealError,
  openMoveStream,
  type MoveSealContext,
} from "./office-move-pull.ts";
import type { MoveBoxInfo, MoveOfficeUnit } from "./office-move.ts";

/** A failure of the move-in with what the owner sees. */
export class MoveInFail extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** Overrides the default (retryable once the lock may have arrived). */
    readonly retryable?: boolean,
    readonly status = 502,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MoveInFail";
  }
}

/** A failed request or a cut body. */
export const unreachable = (err: unknown) =>
  err instanceof MoveInFail
    ? err
    : new MoveInFail(
        "old_office_unreachable",
        `The old office did not answer: ${errMessage(err)}`,
      );

/** Any error as a failure the owner sees. Only a request and its body name the
 *  old office; every other error is this office's own. */
export function asFail(err: unknown): MoveInFail {
  if (err instanceof MoveInFail) return err;
  if (err instanceof MoveSealError)
    return new MoveInFail(
      "old_office_answer",
      `The data from the old office cannot be read: ${err.message}`,
    );
  return new MoveInFail(
    "move_in_failed",
    `This office had an error: ${errMessage(err)}`,
    undefined,
    500,
  );
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted)
      return reject(new MoveInFail("cancelled", "Cancelled."));
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new MoveInFail("cancelled", "Cancelled."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** Rejects after `ms` unless `p` settles first. */
export function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  what: string,
  onTimeout?: () => void,
): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<never>((_, reject) => {
    t = setTimeout(() => {
      onTimeout?.();
      reject(
        new MoveInFail(
          "old_office_timeout",
          `The old office took too long: ${what}.`,
        ),
      );
    }, ms);
  });
  p.catch(() => {});
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}

/** A body read in full, at most `max` bytes. */
export async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? NaN);
  const tooLarge = () =>
    new MoveInFail(
      "answer_too_large",
      `An answer of the old office is larger than ${max} bytes.`,
    );
  if (Number.isFinite(declared) && declared > max) {
    res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const r = await reader.read().catch((err) => {
        throw unreachable(err);
      });
      if (r.done) break;
      size += r.value.byteLength;
      if (size > max) {
        reader.cancel().catch(() => {});
        throw tooLarge();
      }
      parts.push(r.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts).toString("utf8");
}

/** A body's chunks; a pause longer than `idleMs` fails it. */
export async function* idleLimited(
  body: ReadableStream<Uint8Array>,
  idleMs: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      if (signal.aborted) throw new MoveInFail("cancelled", "Cancelled.");
      const read = reader.read();
      read.catch(() => {});
      let t: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        t = setTimeout(
          () =>
            reject(
              new MoveInFail(
                "stream_idle",
                `The old office sent nothing for ${idleMs} ms.`,
              ),
            ),
          idleMs,
        );
      });
      const r = await Promise.race([read, idle])
        .catch((err) => {
          throw unreachable(err);
        })
        .finally(() => clearTimeout(t));
      if (r.done) return;
      yield r.value;
    }
  } finally {
    // Never awaited: a stalled source may never settle its cancel.
    reader.cancel().catch(() => {});
  }
}

export type JsonObject = Record<string, unknown>;

export const isObject = (v: unknown): v is JsonObject =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** An error answer of the old office as a failure the owner sees. */
export function answerFail(status: number, body: unknown): MoveInFail {
  const b = isObject(body) ? body : {};
  const e = isObject(b.error) ? b.error : {};
  const code = typeof e.code === "string" ? e.code : `old_office_${status}`;
  const message =
    typeof e.message === "string"
      ? e.message
      : `The old office answered ${status}.`;
  const extra = Object.fromEntries(
    Object.entries(b).filter(([k]) => k !== "error"),
  );
  return new MoveInFail(
    code,
    message,
    undefined,
    status,
    Object.keys(extra).length > 0 ? extra : undefined,
  );
}

/** A service unit's file name. */
const UNIT_NAME_RE = /^[A-Za-z0-9:_.@\\-]+\.service$/;

/** A box in an answer of the old office, or null when it does not parse. */
export function asBox(v: unknown): MoveBoxInfo | null {
  if (!isObject(v)) return null;
  const nullable = (x: unknown) => x === null || typeof x === "string";
  if (
    !nullable(v.release) ||
    !nullable(v.commit) ||
    typeof v.homePath !== "string" ||
    typeof v.stateRoot !== "string"
  )
    return null;
  // Slice 2c-1: the old office's own unit (null: a system unit or none). An
  // answer without the key comes from an older release.
  const u = v.officeUnit;
  let officeUnit: MoveOfficeUnit | null;
  if (u === null) officeUnit = null;
  // The swap renames by these: a unit file name, and an absolute path with
  // no "." or ".." in it, never a path that leaves the stage.
  else if (
    isObject(u) &&
    typeof u.name === "string" &&
    UNIT_NAME_RE.test(u.name) &&
    (u.fragmentPath === null ||
      (typeof u.fragmentPath === "string" &&
        isAbsolute(u.fragmentPath) &&
        normalize(u.fragmentPath) === u.fragmentPath))
  )
    officeUnit = { name: u.name, fragmentPath: u.fragmentPath };
  else return null;
  return {
    release: v.release,
    commit: v.commit,
    homePath: v.homePath,
    stateRoot: v.stateRoot,
    officeUnit,
  };
}

export type OldOfficeClient = ReturnType<typeof createOldOfficeClient>;

/** The requests to the old office. They keep no state of the move. */
export function createOldOfficeClient(
  deps: Pick<MoveInDeps, "fetch" | "timing" | "limits">,
) {
  const signalFor = (job: AbortSignal | null, ms: number) => {
    const t = AbortSignal.timeout(ms);
    return job ? AbortSignal.any([job, t]) : t;
  };

  /** One JSON request to the old office. */
  const requestJson = async (
    origin: string,
    method: "GET" | "POST",
    path: string,
    opts: { session?: string; body?: unknown; signal?: AbortSignal | null },
  ): Promise<{ status: number; body: unknown }> => {
    const signal = signalFor(opts.signal ?? null, deps.timing.requestMs);
    const headers: Record<string, string> = {};
    if (opts.session) headers.Authorization = `Bearer ${opts.session}`;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    const run = async () => {
      let res: Response;
      try {
        res = await deps.fetch(`${origin}${path}`, {
          method,
          headers,
          ...(opts.body !== undefined
            ? { body: JSON.stringify(opts.body) }
            : {}),
          redirect: "error",
          signal,
        });
      } catch (err) {
        throw unreachable(err);
      }
      const text = await readCapped(res, deps.limits.jsonMaxBytes);
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      return { status: res.status, body };
    };
    return withTimeout(run(), deps.timing.requestMs, `${method} ${path}`);
  };

  /** A sealed stream of the old office, opened and idle-limited. */
  const requestSealed = async (
    s: MoveInPairing,
    method: "GET" | "POST",
    path: string,
    body: unknown,
    ctx: MoveSealContext,
    signal: AbortSignal,
  ): Promise<AsyncGenerator<Uint8Array>> => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${s.session}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    // Aborted when the headers do not come in time; after them the body's
    // idle limit takes over (a time limit would cut a long batch).
    const request = new AbortController();
    const requestSignal = AbortSignal.any([signal, request.signal]);
    const run = async () => {
      try {
        return await deps.fetch(`${s.oldOrigin}${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          redirect: "error",
          signal: requestSignal,
        });
      } catch (err) {
        throw unreachable(err);
      }
    };
    const res = await withTimeout(
      run(),
      deps.timing.requestMs,
      `${method} ${path}`,
      () => request.abort(),
    );
    if (res.status !== 200) {
      const text = await readCapped(res, deps.limits.jsonMaxBytes).catch(
        () => "",
      );
      let b: unknown = null;
      try {
        b = JSON.parse(text);
      } catch {
        b = null;
      }
      throw answerFail(res.status, b);
    }
    if (!res.body)
      throw new MoveInFail("old_office_empty", "The old office sent no body.");
    return openMoveStream(
      Buffer.from(s.key, "base64url"),
      ctx,
      idleLimited(res.body, deps.timing.idleMs, requestSignal),
    );
  };

  /** Polls a job route of the old office until `done` gives a value. */
  const poll = async <T>(
    s: MoveInPairing,
    path: string,
    waitMs: number,
    what: string,
    signal: AbortSignal,
    done: (body: JsonObject) => T | null,
  ): Promise<T> => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const r = await requestJson(s.oldOrigin, "GET", path, {
        session: s.session,
        signal,
      });
      if (r.status !== 200) throw answerFail(r.status, r.body);
      if (!isObject(r.body))
        throw new MoveInFail(
          "old_office_answer",
          "The old office's answer does not parse.",
        );
      if (r.body.state === "failed")
        throw new MoveInFail(
          `${what}_failed`,
          typeof r.body.error === "string"
            ? r.body.error
            : `The old office's ${what} failed.`,
        );
      const v = done(r.body);
      if (v !== null) return v;
      if (Date.now() > deadline)
        throw new MoveInFail(
          `${what}_timeout`,
          `The old office's ${what} took too long.`,
        );
      await sleep(deps.timing.pollMs, signal);
    }
  };

  const startPreflight = async (
    pair: MoveInPairing,
    signal: AbortSignal | null,
  ): Promise<string> => {
    const r = await requestJson(pair.oldOrigin, "POST", "/api/move/preflight", {
      session: pair.session,
      signal,
    });
    if (r.status !== 202 || !isObject(r.body) || typeof r.body.id !== "string")
      throw answerFail(r.status, r.body);
    return r.body.id;
  };

  /** The old office restarts into the MOVE-locked server. */
  const waitForLockedOffice = async (
    pair: MoveInPairing,
    signal: AbortSignal,
  ): Promise<void> => {
    const back = Date.now() + deps.timing.restartWaitMs;
    for (;;) {
      let st: string | null = null;
      try {
        const r = await requestJson(pair.oldOrigin, "GET", "/api/move/status", {
          session: pair.session,
          signal,
        });
        if (
          r.status === 200 &&
          isObject(r.body) &&
          typeof r.body.state === "string"
        )
          st = r.body.state;
        else if (r.status === 401) throw answerFail(r.status, r.body);
      } catch (err) {
        if (err instanceof MoveInFail && err.status === 401) throw err;
        if (signal.aborted) throw err;
        // Down while it restarts.
      }
      if (st === "move") break;
      if (st !== null && st !== "paired")
        throw new MoveInFail(
          "old_office_state",
          `The old office is in the state "${st}", not locked for the move.`,
          false,
        );
      if (Date.now() > back)
        throw new MoveInFail(
          "old_office_not_back",
          "The old office did not come back locked for the move.",
        );
      await sleep(deps.timing.pollMs, signal);
    }
  };

  /** The old office's state after a `done` that did not answer 200: its
   *  state, "gone" (it no longer knows the session), or null (no answer). */
  const oldStateAfterDone = async (
    pair: MoveInPairing,
  ): Promise<string | null> => {
    try {
      const r = await requestJson(pair.oldOrigin, "GET", "/api/move/status", {
        session: pair.session,
      });
      if (r.status === 401) return "gone";
      if (
        r.status === 200 &&
        isObject(r.body) &&
        typeof r.body.state === "string"
      )
        return r.body.state;
      return null;
    } catch {
      return null;
    }
  };

  return {
    requestJson,
    requestSealed,
    poll,
    startPreflight,
    waitForLockedOffice,
    oldStateAfterDone,
  };
}
