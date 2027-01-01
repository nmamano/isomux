// Why the office's newest start failed, from its unit's journal
// (`journalctl -u <unit> -o json`). It takes only what Bun itself reported as
// fatal in the office's own process, so a line that the office logged, or a
// child that crashed, is never shown as the cause.

export interface StartError {
  // When that start ended, epoch ms.
  at: number;
  // "error: Unexpected end of file"
  error: string;
  // "/path/file.ts:185:2", when Bun named a place.
  where: string | null;
}

export type StartReport =
  // The newest start failed. `cause` null: no clear error in its lines.
  | { kind: "failed"; at: number; cause: StartError | null }
  // The newest start still runs. `before`: the start before it, when that one
  // failed with a clear error; it is not the cause of the present state.
  | { kind: "running"; before: StartError | null }
  // The newest start was stopped cleanly.
  | { kind: "stopped" }
  // The lines hold no start.
  | { kind: "none" };

// systemd's message ids (systemd.journal-fields(7), sd-messages.h).
const STARTED = "39f53479d3a045ac8e11786248231fbf";
// "Main process exited": systemd writes it only for a failure.
const EXITED = "98e322203f7a4ed290d09fe03c09fe15";
// What follows a clean end: "Stopped", or the restart that Restart=always
// schedules.
const ENDED = new Set([
  "9d1aaa27d60140bd96365438aad20286",
  "5eb03494b6584870a536b337290809b3",
]);

const MAX_ERROR = 500;

// One start of the unit.
interface Start {
  started: boolean;
  // What its processes wrote, from the "Started" line on when there is one.
  output: { pid: string; text: string }[];
  failedAt: number | null;
  ended: boolean;
}

type Entry = Record<string, unknown>;

function parse(line: string): Entry | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Entry)
      : null;
  } catch {
    return null;
  }
}

// journalctl gives a line with control characters as a list of bytes.
function messageText(message: unknown): string {
  const text = Array.isArray(message)
    ? Buffer.from(message as number[]).toString("utf8")
    : typeof message === "string"
      ? message
      : "";
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
      .replaceAll("\t", "  ")
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/g, "")
      .trimEnd()
  );
}

function readStarts(journal: string): Start[] {
  const starts = new Map<string, Start>();
  for (const line of journal.split("\n")) {
    const entry = parse(line);
    if (!entry) continue;
    // systemd names the start in a field of its own message.
    const own = entry.INVOCATION_ID ?? entry.USER_INVOCATION_ID;
    const id = own ?? entry._SYSTEMD_INVOCATION_ID;
    if (typeof id !== "string") continue;
    let start = starts.get(id);
    if (!start) {
      start = { started: false, output: [], failedAt: null, ended: false };
      starts.set(id, start);
    }
    if (own === undefined) {
      start.output.push({
        pid: String(entry._PID),
        text: messageText(entry.MESSAGE),
      });
    } else if (entry.MESSAGE_ID === STARTED) {
      // Before it, only the unit's preparing commands wrote.
      start.started = true;
      start.output = [];
    } else if (entry.MESSAGE_ID === EXITED) {
      start.ended = true;
      if (entry.EXIT_CODE !== "exited" || entry.EXIT_STATUS !== "0")
        start.failedAt = Math.floor(Number(entry.__REALTIME_TIMESTAMP) / 1000);
    } else if (ENDED.has(String(entry.MESSAGE_ID))) {
      start.ended = true;
    }
  }
  return [...starts.values()];
}

// Bun ends the report of a fatal error with its version. Above that: the code
// with a caret under it (not always), the error, and where it was thrown. An
// error that the office caught and logged looks the same, but for the version.
const BUN_VERSION = /^Bun v\d+\.\d+\.\d+\S* \(.+\)$/;
const CARET = /^\s*\^$/;
const ERROR = /^(error|[A-Za-z_$][\w$.]*(Error|Exception)|E[A-Z0-9]+)\b.*: /;
// The first line of the report of a thrown value that has no message.
const NO_MESSAGE = "error";
const AT = /^\s+at /;
const PLACE = /^\s+at (?:.*\()?(\/[^()]*:\d+:\d+)\)?$/;

function causeOf(start: Start): StartError | null {
  if (start.failedAt === null) return null;
  const [first] = start.output;
  if (!first) return null;
  // The office's own process writes first. Without the "Started" line its
  // first lines can be missing, so then only one process may have written.
  if (!start.started && start.output.some((o) => o.pid !== first.pid))
    return null;
  const lines = start.output
    .filter((o) => o.pid === first.pid)
    .map((o) => o.text);
  const end = lines.findLastIndex((l) => BUN_VERSION.test(l));
  if (end < 0) return null;
  const report = lines.slice(0, end);
  const caret = report.findLastIndex((l) => CARET.test(l));
  const framed = caret >= 0 && report[caret + 1]?.trim() ? caret + 1 : -1;
  const last = report.findLastIndex((l) => ERROR.test(l));
  // A later error line with no "at" line before it is more of the message.
  const at =
    framed >= 0 &&
    (last <= framed || !report.slice(framed, last).some((l) => AT.test(l)))
      ? framed
      : last;
  if (at < 0 || report.includes(NO_MESSAGE, at)) return null;
  const place = report.slice(at + 1).find((l) => PLACE.test(l));
  return {
    at: start.failedAt,
    error: report[at].trim().slice(0, MAX_ERROR),
    where: place ? PLACE.exec(place)![1] : null,
  };
}

export function newestStart(journal: string): StartReport {
  const starts = readStarts(journal);
  const newest = starts.at(-1);
  if (!newest) return { kind: "none" };
  if (newest.failedAt !== null)
    return { kind: "failed", at: newest.failedAt, cause: causeOf(newest) };
  if (newest.ended) return { kind: "stopped" };
  const before = starts.at(-2);
  return { kind: "running", before: before ? causeOf(before) : null };
}
