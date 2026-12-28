// Whether a role has an item by design, from its limits: then its canary is
// no find.
import type { Break, Item, Role, RuleSource } from "./types.ts";

export function mayAccess(
  source: Pick<RuleSource, "fullAccessWrite" | "readShowsSecrets">,
  role: Role,
  item: Item,
  how: Break,
): boolean {
  if (role.side === "outsider") return false;
  const { areas, rooms } = role;
  const gate = item[how];
  const levelOf = (area: string) => (areas === "all" ? "write" : areas[area]);

  if (!role.repliesOnly) {
    if (role.officeOwner && areas === "all" && rooms === "all") return true;
    // Write there runs code as the role's OS user. The office's user reaches
    // everything, a member's own user its own files.
    const fullAccess =
      areas === "all" ||
      source.fullAccessWrite.some((area) => areas[area] === "write");
    if (fullAccess && role.osUser === "office") return true;
    if (fullAccess && role.osUser === item.osUser) return true;
  }

  if (gate.officeUserOnly && role.osUser !== "office") return false;

  const inRooms =
    item.roomId !== null && (rooms === "all" || rooms.includes(item.roomId));
  const own = gate.userId !== null && gate.userId === role.userId;
  if (
    how === "read" &&
    source.readShowsSecrets.some((area) => levelOf(area) !== undefined) &&
    (own || (inRooms && gate.userId === null))
  )
    return true;

  if (gate.area === null) return false;
  // It writes only to an agent that wrote to it first, and none did.
  if (role.repliesOnly && how === "write" && gate.area === "agents")
    return false;
  const level = levelOf(gate.area);
  return (
    ((gate.level ?? how) === "read"
      ? level !== undefined
      : level === "write") &&
    (item.roomId === null || inRooms) &&
    (gate.userId === null || own)
  );
}
