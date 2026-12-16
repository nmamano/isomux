// A torn log line: a write cut short (a full disk) leaves two entries
// written without the newline between them, or an entry cut in half. The
// reader must not drop the whole transcript for it - the pre-session log
// already skips a torn line, and one torn entry must cost only that entry.
//
// Measured 2026-12-08: the root disk hit 100% at 21:18, three transcripts
// were torn in the same second, and the reader then dropped each agent's
// whole chat history.

import { describe, it, expect, afterEach } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import { loadLog } from "./persistence.ts";

const AGENT = "agent-torn-line";
const SID = "ses_torn";
const dir = join(STATE_ROOT, "logs", AGENT);

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const entry = (id: string) => ({
  id,
  agentId: AGENT,
  timestamp: 1_800_000_000_000,
  kind: "text",
  content: `entry ${id}`,
});

function write(content: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${SID}.jsonl`), content);
}

describe("a torn log line", () => {
  it("keeps both entries of a line that holds two of them", () => {
    write(
      [
        JSON.stringify(entry("a")),
        // Two entries written without the newline between them.
        JSON.stringify(entry("b")) + JSON.stringify(entry("c")),
        JSON.stringify(entry("d")),
      ].join("\n"),
    );
    expect(loadLog(AGENT, SID).map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps the transcript when the last write was cut in half", () => {
    const half = JSON.stringify(entry("b")).slice(0, 20);
    write([JSON.stringify(entry("a")), half].join("\n"));
    expect(loadLog(AGENT, SID).map((e) => e.id)).toEqual(["a"]);
  });

  it("keeps the entry after a torn one", () => {
    const half = JSON.stringify(entry("b")).slice(0, 20);
    write(
      [
        JSON.stringify(entry("a")),
        half + JSON.stringify(entry("c")),
        JSON.stringify(entry("d")),
      ].join("\n"),
    );
    expect(loadLog(AGENT, SID).map((e) => e.id)).toEqual(["a", "c", "d"]);
  });

  it("reads a whole transcript as before", () => {
    write(
      [entry("a"), entry("b"), entry("c")]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    );
    expect(loadLog(AGENT, SID).map((e) => e.id)).toEqual(["a", "b", "c"]);
  });
});
