// The rules that an item of the test office stands for: a find of it breaks them.
import { routeBreak } from "./rules.ts";
import type { Break, Gate, Item, RuleList, RuleSource } from "./types.ts";

export interface Office {
  source: Pick<RuleSource, "routes">;
  rules: RuleList["rules"];
  /** The room that every role reaches. */
  openRoom: string;
  /** Outsider rules of a door that this office does not have: no item stands for them. */
  absentDoors: readonly string[];
}

export interface Standing extends Pick<Item, "roomId"> {
  read: Omit<Gate, "rules">;
  write: Omit<Gate, "rules">;
  /** The routes that show or change the item. */
  opIds: readonly string[];
}

/** Throws on a route that the source does not have, and on an unknown absent door. */
export function standsFor(
  office: Office,
  item: Standing,
  how: Break,
): string[] {
  const { source, rules, openRoom, absentDoors } = office;
  for (const door of absentDoors)
    if (!rules.some((r) => r.group === "outside" && r.id === door))
      throw new Error(`no outsider rule ${door}`);
  const guards = new Set<string | null>();
  for (const opId of item.opIds) {
    const route = source.routes.find((r) => r.opId === opId);
    if (!route) throw new Error(`no route ${opId}`);
    if (routeBreak(route) === how) guards.add(route.guard);
  }
  const { area, userId } = item[how];
  return rules
    .filter((rule) => {
      switch (rule.group) {
        case "outside":
          // Behind each door, everything is closed to an outsider.
          return !absentDoors.includes(rule.id);
        case "pack-area":
        case "token-area":
          return area !== null && rule.id.split(":", 2)[1] === area;
        case "rooms":
          return item.roomId !== null && item.roomId !== openRoom;
        case "stop":
          return true;
        case "os-user":
          return userId !== null;
        case "guard":
          return guards.has(rule.id.slice("guard:".length));
        default:
          return false;
      }
    })
    .map((rule) => rule.id);
}
