// Disk faults of one API token call, on the real files of the token store
// (server/api-tokens.ts): the save of api-tokens.json and the append to the
// token's log. Used by the store's tests and by the table of
// formal/api-tokens/TokenLog.tla.

import { spyOn } from "bun:test";
import * as fs from "fs";
import { join } from "path";
import { API_TOKEN_LOG_DIR } from "../api-tokens.ts";
import { STATE_ROOT } from "../config.ts";
import {
  assertTestStatePath,
  blockAtomicFileReplacement,
  removeStateDir,
} from "./temp-state.ts";

export const TOKEN_LOG_FAULTS = [
  "none",
  "save",
  "append",
  // A full disk: the append and the save both fail.
  "full",
  "unreadable",
] as const;
export type TokenLogFault = (typeof TOKEN_LOG_FAULTS)[number];

const STORE = join(STATE_ROOT, "api-tokens.json");
const logOf = (tokenId: string) => join(API_TOKEN_LOG_DIR, `${tokenId}.jsonl`);

export interface FaultedCall<T> {
  value: T | null;
  // What the call rejected with, or null.
  error: unknown;
  // The console.error lines of the call.
  reports: unknown[][];
}

// Puts a folder where the log is, so every read of it fails. Returns the undo.
export function makeLogUnreadable(tokenId: string): () => void {
  const path = logOf(tokenId);
  const aside = `${path}.aside`;
  assertTestStatePath(path);
  const had = fs.existsSync(path);
  if (had) fs.renameSync(path, aside);
  fs.mkdirSync(path, { recursive: true });
  return () => {
    removeStateDir(path);
    if (had) fs.renameSync(aside, path);
  };
}

// Runs one call while `fault` holds, then ends the fault. api-tokens.json is
// then as the fault left it: a failed save leaves the bytes from before the
// call, so a reload after it is a restart from a stale store.
export async function withTokenLogFault<T>(
  tokenId: string,
  fault: TokenLogFault,
  run: () => Promise<T>,
): Promise<FaultedCall<T>> {
  const undo: (() => void)[] = [];
  const errors = spyOn(console, "error").mockImplementation(() => undefined);
  undo.push(() => errors.mockRestore());
  try {
    if (fault === "save" || fault === "full") {
      const before = fs.readFileSync(STORE);
      blockAtomicFileReplacement(STORE);
      undo.push(() => {
        removeStateDir(STORE);
        fs.writeFileSync(STORE, before, { mode: 0o600 });
      });
    }
    if (fault === "append" || fault === "full") {
      // A short write, as a disk that fills up gives.
      const append = fs.appendFileSync;
      const spy = spyOn(fs, "appendFileSync").mockImplementation(
        (path, data, options) => {
          if (path !== logOf(tokenId)) return append(path, data, options);
          const line = String(data);
          append(path, line.slice(0, line.length / 2), options);
          throw Object.assign(new Error("ENOSPC: no space left on device"), {
            code: "ENOSPC",
          });
        },
      );
      undo.push(() => spy.mockRestore());
    }
    if (fault === "unreadable") undo.push(makeLogUnreadable(tokenId));
    let value: T | null = null;
    let error: unknown = null;
    try {
      value = await run();
    } catch (err) {
      error = err;
    }
    return { value, error, reports: [...errors.mock.calls] };
  } finally {
    for (const step of undo.reverse()) step();
  }
}
