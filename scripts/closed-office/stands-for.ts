// The rules that an item of the test office stands for: a find of it breaks them.
import { SOCKET_OPERATIONS } from "./audit-marks.ts";
import { routeBreak } from "./rules.ts";
import type { Break, Gate, Item, RuleList, RuleSource } from "./types.ts";

export interface Office {
  source: Pick<RuleSource, "routes">;
  rules: RuleList["rules"];
  /** The room that every role reaches. */
  openRoom: string;
}

export interface Standing extends Pick<Item, "roomId"> {
  read: Omit<Gate, "rules">;
  write: Omit<Gate, "rules">;
  /**
   * "text": a canary and marks prove it. "acts": only entries of the audit
   * log do, so it proves no read, and nothing of an outsider, who is no actor.
   */
  proof: "text" | "acts";
  /** The routes that show or change the item, and terminal.open and terminal.join. */
  opIds: readonly string[];
}

/** Throws on a route that the source does not have. */
export function standsFor(
  office: Office,
  item: Standing,
  how: Break,
): string[] {
  const { source, rules, openRoom } = office;
  const onlyActs = item.proof === "acts";
  const guards = new Set<string | null>();
  for (const opId of item.opIds) {
    if (SOCKET_OPERATIONS.includes(opId)) continue;
    const route = source.routes.find((r) => r.opId === opId);
    if (!route) throw new Error(`no route ${opId}`);
    if (routeBreak(route) === how) guards.add(route.guard);
  }
  if (onlyActs && how === "read") return [];
  const { area, userId, officeUserOnly, level = how } = item[how];
  return rules
    .filter((rule) => {
      switch (rule.group) {
        case "outside":
          // Behind each door, everything is closed to an outsider.
          return !onlyActs;
        case "pack-area":
        case "token-area": {
          const [, ofArea, at] = rule.id.split(":");
          // At read, the area still gives a read that needs no more.
          return ofArea === area && (at !== "read" || level === "write");
        }
        case "rooms":
          return item.roomId !== null && item.roomId !== openRoom;
        case "stop":
          return true;
        case "os-user":
          return userId !== null || officeUserOnly === true;
        case "guard":
          return guards.has(rule.id.slice("guard:".length));
        case "terminal":
          return (
            how === "write" &&
            item.opIds.some((opId) => rule.opIds.includes(opId))
          );
        default:
          return false;
      }
    })
    .map((rule) => rule.id);
}
