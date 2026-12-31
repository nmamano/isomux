// The values of a company-access step (task 2f2a947a) over the ones of now: the
// server saves them, and the card shows them (server/step-asks-sign-in.ts,
// ui/log-view/ask-action-office-sign-in.tsx).

import type { CompanyAccessSet } from "./action-steps.ts";
import type { CompanyAccessWire } from "./contract-shapes.ts";
import { samePack } from "./pack-fit.ts";

export type CompanyAccessValues = Omit<CompanyAccessWire, "version" | "chosen">;

const changed = (
  now: readonly string[],
  add: readonly string[] = [],
  remove: readonly string[] = [],
) => [...new Set([...now, ...add])].filter((x) => !remove.includes(x));

// Null: a group is to go while everyone may come in. The groups that would be
// left are nothing the office knows.
export function mergedCompanyAccess(
  set: CompanyAccessSet,
  now: CompanyAccessValues,
): CompanyAccessValues | null {
  const { allowedGroups } = now;
  if (allowedGroups === null && set.removeGroups) return null;
  const { rooms, addRooms, removeRooms, pack } = set.newMembers ?? {};
  return {
    allowedGroups:
      set.allowedGroups !== undefined
        ? set.allowedGroups
        : allowedGroups &&
          changed(allowedGroups, set.addGroups, set.removeGroups),
    ownersGroup:
      set.ownersGroup === undefined ? now.ownersGroup : set.ownersGroup,
    autoMembers: set.autoMembers ?? now.autoMembers,
    newMembers: {
      rooms: rooms ?? changed(now.newMembers.rooms, addRooms, removeRooms),
      pack: pack === undefined ? now.newMembers.pack : pack,
    },
  };
}

const sameSet = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === null || b === null
    ? a === b
    : new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));

export const sameCompanyAccess = (
  a: CompanyAccessValues,
  b: CompanyAccessValues,
): boolean =>
  sameSet(a.allowedGroups, b.allowedGroups) &&
  a.ownersGroup === b.ownersGroup &&
  a.autoMembers === b.autoMembers &&
  sameSet(a.newMembers.rooms, b.newMembers.rooms) &&
  samePack(a.newMembers.pack, b.newMembers.pack);
