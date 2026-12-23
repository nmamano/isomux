// An asks file in a temp folder, a recording history and stored entries, for
// the tests of the ask store (server/asks-*.test.ts) and of who an ask is for
// (server/ask-audience.test.ts).

import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { AskClosure, AskEvent } from "../../shared/types.ts";
import type { AskHistory } from "../ask-history.ts";

const dirs: string[] = [];
// Each test file that calls fileIn passes this to its own afterEach.
export function removeAskDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}
export function fileIn(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "isomux-asks-"));
  dirs.push(dir);
  return { dir, path: join(dir, "asks.json") };
}

// An ask history that keeps what the store writes to it, in order.
export function recordingHistory() {
  const events: { askId: string; event: AskEvent }[] = [];
  const closures: { askId: string; closure: AskClosure }[] = [];
  const history = {
    record: (entry, closure) =>
      void closures.push({ askId: entry.id, closure }),
    recordEvent: (_agentId, askId, event) => void events.push({ askId, event }),
    has: () => false,
    recordPage: () => {},
    pageAskId: () => null,
  } as Partial<AskHistory> as AskHistory;
  return { history, events, closures };
}

export const SECRET = {
  requestId: "req-1",
  name: "GH_TOKEN",
  hosts: ["api.github.com"],
  form: { kind: "authorization" as const },
  reason: "To open the pull request.",
};
export const DRAFT = {
  app: "whatsapp",
  routeId: "r1",
  text: "*hi*\nsee you at 5",
};
export const SUDO = { requestId: "req-2", command: "apt update", cwd: "/w" };
export const BASE = {
  id: "abcd1234",
  agentId: "a1",
  prompt: "Go?",
  createdAt: 1,
  updatedAt: 1,
};
