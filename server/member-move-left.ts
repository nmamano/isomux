// What a file move between the office and a member's own OS user left where
// it was (member-move.ts, member-move-out.ts), for the owner: the warnings
// of the root command and of the OS user page, and the chat line of a
// manager change. The runner bundle takes the reason codes from here, so it
// imports only the line's own text.

import { MOVE_LEFT_PLACE, moveLeftLine } from "../shared/move-left-line.ts";

// Why a file did not move. The runner sends these codes; the office takes
// any other text as "other".
export const MOVE_LEFT_REASONS = [
  // It has a name (a hard link) that is not one of the office's own.
  "links",
  "size",
  // On another file system than the folder it is in.
  "other_fs",
  // A link, or something else that is not a regular file, is in its place.
  "not_file",
  "unreadable",
  // It changed while the files moved.
  "changed",
  // Its place on the other side is outside the member's home.
  "outside_home",
  // Only engine-sessions has it, and it could not be put back.
  "store_only",
  "other",
] as const;
export type MoveLeftReason = (typeof MOVE_LEFT_REASONS)[number];

export type MoveLeft =
  | {
      kind: "conversation";
      // null: a killed agent's, or one the office cannot name.
      agent: string | null;
      reason: MoveLeftReason;
      // Where it still is, when the office knows it.
      path?: string;
    }
  // Conversations over what the runner's answer holds.
  | { kind: "more_conversations"; count: number }
  // Other regular files.
  | { kind: "files"; count: number };

export type UnnamedSession = {
  kind: "conversation";
  agent: string;
  reason: "other";
  path: string;
};

// The conversations of an agent whose id is no file name
// (persistence.ts readSessionsMapOf): no path is made of such an id, so
// `list`, the file that names them, stands for theirs.
export function unnamedSessions(
  agent: string,
  dropped: readonly string[],
  list: string,
): UnnamedSession[] {
  return dropped.map(() => ({
    kind: "conversation",
    agent,
    reason: "other",
    path: list,
  }));
}

// The most lines of conversations in one answer; the rest is a count.
export const MOVE_LEFT_LINES_MAX = 20;

// The conversation that an entry of a moved tree is, by its path: a Claude
// transcript, a Codex rollout, an OpenCode database. `folder`: the entry is
// no regular file, so it may also stand for a folder of transcripts (a link
// at projects/ or projects/<folder>). Null: none.
export function conversationAt(
  path: string,
  folder: boolean,
): { session?: string } | null {
  const file =
    /(?:^|\/)projects\/[^/]+\/([^/]+)\.jsonl$/.exec(path) ??
    /(?:^|\/)rollout-[^/]*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/.exec(
      path,
    );
  if (file) return { session: file[1] };
  if (/(?:^|\/)opencode[^/]*\.db$/.test(path)) return {};
  return folder && /(?:^|\/)projects(?:\/[^/]+)?$/.test(path) ? {} : null;
}

const REASON_TEXT: Record<MoveLeftReason, string> = {
  links: "another hard link to its file exists",
  size: "its file is too large",
  other_fs: "its file is on another file system",
  not_file: "its path is a link or not a regular file",
  unreadable: "its file cannot be read",
  changed: "its file changed during the move",
  outside_home: "its new place is outside the member's home",
  store_only: "Isomux could not restore its file",
  other: "its file could not be moved",
};

export function moveLeftReason(reason: MoveLeftReason): string {
  return REASON_TEXT[reason];
}

// Member text in a line for a root terminal: no control characters.
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ");
}

// The warning lines, one per conversation, then the counts. `side`: whose
// folder they are still in.
export function moveLeftWarnings(
  left: readonly MoveLeft[],
  side: "office" | "member",
): string[] {
  const where = MOVE_LEFT_PLACE[side];
  const lines: string[] = [];
  let more = 0;
  let files = 0;
  for (const one of left) {
    if (one.kind === "files") files += one.count;
    else if (one.kind === "more_conversations") more += one.count;
    else if (lines.length === MOVE_LEFT_LINES_MAX) more++;
    else
      lines.push(
        clean(
          moveLeftLine({
            agent: one.agent,
            side,
            reason: REASON_TEXT[one.reason],
            path: one.path,
          }),
        ),
      );
  }
  if (more > 0)
    lines.push(
      `${more} more conversation${more === 1 ? "" : "s"} did not move and ${more === 1 ? "is" : "are"} still in ${where}.`,
    );
  if (files > 0)
    lines.push(
      `${files} other file${files === 1 ? "" : "s"} did not move and ${files === 1 ? "is" : "are"} still in ${where}.`,
    );
  return lines;
}

export function conversationsLeft(left: readonly MoveLeft[]): boolean {
  return left.some((one) => one.kind !== "files");
}
