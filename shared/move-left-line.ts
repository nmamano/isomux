// The warning line of a conversation that a file move between the office and
// a member's own OS user left where it was. The root command prints it, and
// the OS user page reads the agent and the side back from that output for a
// sentence of its own. No imports: the member runner's bundle takes it.

export type MoveLeftSide = "office" | "member";

export interface MoveLeftLine {
  // null: a killed agent's, or one the office cannot name.
  agent: string | null;
  // Whose folder it is still in.
  side: MoveLeftSide;
  reason: string;
  path?: string;
}

export const MOVE_LEFT_PLACE: Record<MoveLeftSide, string> = {
  office: "the office's files",
  member: "the member's home",
};

export function moveLeftLine(line: MoveLeftLine): string {
  const { agent, side, reason, path } = line;
  return `${agent === null ? "A conversation" : `A conversation of ${agent}`} did not move: ${reason}. It is still in ${MOVE_LEFT_PLACE[side]}${path ? `: ${path}` : "."}`;
}

// The agent's part ends at the last " did not move: ", so a name that holds
// one comes back whole.
const LINE = new RegExp(
  `^A conversation(?: of (.*))? did not move: .*?\\. It is still in (?:(${MOVE_LEFT_PLACE.office})|${MOVE_LEFT_PLACE.member})(?:\\.$|: )`,
);

// Null: another warning.
export function parseMoveLeftLine(
  line: string,
): Pick<MoveLeftLine, "agent" | "side"> | null {
  const match = LINE.exec(line);
  if (!match) return null;
  return { agent: match[1] ?? null, side: match[2] ? "office" : "member" };
}
