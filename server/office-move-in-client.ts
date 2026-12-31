// The requests of a move into this office to the old office: one failure type
// with what the owner sees, the time and size limits of an answer, and the
// reading of an error answer. office-move-in.ts sends them.

import { errMessage } from "../shared/errors.ts";
import { MoveSealError } from "./office-move-pull.ts";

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
