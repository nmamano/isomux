// A torn transcript line must cost only its cut part. A short write (a full
// disk) can cut an entry, or leave out its newline so the next append follows
// on the same line. The agent transcript reader and the scheduled-run reader
// used to return no entries at all for such a file, so a restore showed an
// empty chat. The file stays as it is: the reader never rewrites it.

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { appendFileSync, readFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import {
  appendLog,
  appendPreSessionLog,
  loadLog,
  loadPreSessionLog,
} from "./persistence.ts";
import { preSessionLogPath } from "./transcript-files.ts";
import { appendRunLog, loadRunLog } from "./cronjob-persistence.ts";
import type { LogEntry } from "../shared/types.ts";

const AGENT = "agent-torn-line";
const entry = (id: string, extra: Partial<LogEntry> = {}): LogEntry => ({
  id,
  agentId: AGENT,
  timestamp: 1_800_000_000_000,
  kind: "text",
  content: `content of ${id}`,
  ...extra,
});
// The first bytes of an entry: the write the full disk cut short.
const cut = (id: string) => JSON.stringify(entry(id)).slice(0, 30);

const warn = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => warn.mockClear());
afterAll(() => warn.mockRestore());

describe("loadLog with a torn line", () => {
  it("keeps every whole entry in order, leaves the file as it is, and logs the file but no content", () => {
    const sid = "ses-torn-transcript";
    const file = join(STATE_ROOT, "logs", AGENT, `${sid}.jsonl`);
    appendLog(AGENT, sid, entry("a"));
    appendFileSync(file, cut("b")); // the cut write: no newline
    appendLog(AGENT, sid, entry("c")); // lands on the cut line
    appendLog(AGENT, sid, entry("d"));
    const before = readFileSync(file, "utf8");
    // The premise: one line holds the cut part and a whole entry.
    expect(before.split("\n").filter(Boolean)).toHaveLength(3);

    expect(loadLog(AGENT, sid).map((e) => e.id)).toEqual(["a", "c", "d"]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls[0].map(String).join(" ");
    expect(logged).toContain(sid);
    expect(logged).not.toContain("content of");
  });

  it("upgrades the images of a recovered entry to attachments", () => {
    const sid = "ses-torn-images";
    const file = join(STATE_ROOT, "logs", AGENT, `${sid}.jsonl`);
    appendLog(AGENT, sid, entry("a"));
    // Two whole entries with no newline between them; the second is an old
    // entry that names its images.
    const old = { ...entry("b"), images: ["shot.png"] };
    appendFileSync(
      file,
      JSON.stringify(entry("x")) + JSON.stringify(old) + "\n",
    );

    const loaded = loadLog(AGENT, sid);
    expect(loaded.map((e) => e.id)).toEqual(["a", "x", "b"]);
    const b = loaded[2] as LogEntry & { images?: string[] };
    expect(b.images).toBeUndefined();
    expect(b.attachments?.map((a) => a.filename)).toEqual(["shot.png"]);
  });

  it("keeps a value only with a string id, and a value from a torn line only with a string kind too", () => {
    const sid = "ses-torn-shape";
    const file = join(STATE_ROOT, "logs", AGENT, `${sid}.jsonl`);
    appendLog(AGENT, sid, entry("a"));
    // Whole lines: no entry, no id, and an old entry with an id and no kind.
    appendFileSync(file, "null\n" + JSON.stringify({ kind: "text" }) + "\n");
    appendFileSync(
      file,
      JSON.stringify({ id: "no-kind", content: "x" }) + "\n",
    );
    // The cut fell right after a nested object, so the nested object reads as
    // a whole value. It has an id but no kind.
    const outer = JSON.stringify({
      id: "outer",
      input: { id: "nested" },
      kind: "tool_call",
    });
    const head = outer.slice(0, outer.indexOf('"nested"}') + 9);
    expect(head.endsWith('{"id":"nested"}')).toBe(true);
    appendFileSync(file, head);
    appendLog(AGENT, sid, entry("b"));

    expect(loadLog(AGENT, sid).map((e) => e.id)).toEqual(["a", "no-kind", "b"]);
  });
});

describe("loadRunLog with a torn line", () => {
  it("keeps every whole entry in order", () => {
    const [job, run, sid] = ["job-torn", "run-torn", "ses-torn-run"];
    const file = join(STATE_ROOT, "cronjobs", job, run, `${sid}.jsonl`);
    appendRunLog(job, run, sid, entry("a"));
    appendFileSync(file, cut("b"));
    appendRunLog(job, run, sid, entry("c"));
    appendFileSync(file, JSON.stringify(entry("d"))); // a lost newline
    appendRunLog(job, run, sid, entry("e"));
    expect(readFileSync(file, "utf8").split("\n").filter(Boolean)).toHaveLength(
      3,
    );

    expect(loadRunLog(job, run, sid).map((e) => e.id)).toEqual([
      "a",
      "c",
      "d",
      "e",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("loadPreSessionLog with a torn line", () => {
  it("keeps every whole entry in order", () => {
    const agent = "agent-torn-pre-session";
    const file = preSessionLogPath(join(STATE_ROOT, "logs", agent));
    appendPreSessionLog(agent, entry("a"));
    appendFileSync(file, cut("b"));
    appendPreSessionLog(agent, entry("c"));
    appendFileSync(file, JSON.stringify(entry("d"))); // a lost newline
    appendPreSessionLog(agent, entry("e"));

    expect(loadPreSessionLog(agent).map((e) => e.id)).toEqual([
      "a",
      "c",
      "d",
      "e",
    ]);
  });
});
