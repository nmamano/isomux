// The TS rules of the policy core: in slice 1 they decide, the Cedar rules
// run in shadow. Each answer names the policy id of rules/*.cedar that
// decides (core.ts POLICY_IDS): on a deny, the forbid that fires, or null
// when no permit applies.

import { API_TOKEN_AREAS } from "../../shared/api-token-limits.ts";
import {
  POLICY_IDS as ID,
  type CallerFacts,
  type Decision,
  type FitContext,
  type PolicyRequest,
  type RouteFacts,
  type SenderFacts,
  type TargetFacts,
} from "./core.ts";
import { stopRank } from "./facts.ts";

const STANDARD = stopRank("standard");

function allow(rule: string): Decision {
  return { allow: true, rules: [rule] };
}
function deny(rule: string | null): Decision {
  return { allow: false, code: "forbidden", rule };
}

// shared/api-token-limits.ts routeAllowedByLimits: the permit that lets
// `caller` reach `route`, or null.
function routePermit(caller: CallerFacts, route: RouteFacts): string | null {
  if (!caller.limited) return ID.noLimits;
  if (!route.declared) return null;
  if (!caller.hasAreas) return ID.tokenAllAreas;
  if (route.always) return ID.tokenAlways;
  if (route.area === "") return null;
  return caller.lv[route.area] >= route.level ? ID.tokenArea : null;
}

// A replies-only token writes to an agent only as a reply, to an agent that
// wrote to it first (server/routes/executor.ts authorizeRoute). It applies
// only once the area lets the call through: an area refusal comes first.
function repliesOnlyRefuses(
  caller: CallerFacts,
  route: RouteFacts,
  heardFrom: boolean,
): boolean {
  return (
    caller.repliesOnly &&
    route.area === "agents" &&
    route.level === 2 &&
    !(route.reply && heardFrom)
  );
}

// shared/pack-fit.ts fitsInside, plus the cases identityFitsAgent lets
// through: no pack that counts, a write to itself, an unknown agent.
function fitPermit(
  sender: SenderFacts,
  target: TargetFacts,
  context: FitContext,
): string | null {
  if (context.self) return ID.fitSelf;
  if (!sender.counts) return ID.fitNoPack;
  if (!target.known) return ID.fitUnknown;
  if (target.stopRank === 0) return ID.fitChat;
  return packFits(sender, target) ? ID.fitPack : null;
}

function packFits(sender: SenderFacts, target: TargetFacts): boolean {
  if (target.stopRank < 1 || target.stopRank > 3 || !target.hasPack)
    return false;
  if (sender.ceilingRank < target.stopRank) return false;
  if (sender.isAgent && target.hasFolder) return false;
  for (const area of API_TOKEN_AREAS) {
    const level = target.lv[area];
    // The target posts in a room chat as itself, marked limited, so the
    // sender needs only to read it (task 5b055cf3).
    const needed = area === "membersChat" && level > 0 ? 1 : level;
    if (sender.lv[area] < needed) return false;
  }
  if (sender.allRooms) return true;
  return (
    sender.rooms.includes(target.room) &&
    !target.managerAllRooms &&
    target.managerRooms.every((room) => sender.rooms.includes(room))
  );
}

export function tsDecide(req: PolicyRequest): Decision {
  switch (req.action) {
    case "route.call":
    case "route.area": {
      const permit = routePermit(req.principal, req.resource);
      if (!permit) return deny(null);
      if (
        req.action === "route.call" &&
        repliesOnlyRefuses(req.principal, req.resource, req.context.heardFrom)
      )
        return deny(ID.repliesOnly);
      return allow(permit);
    }
    case "agent.fit":
    case "agent.write":
    case "label.text.plain": {
      if (req.action === "label.text.plain" && req.principal.repliesOnlyToken)
        return deny(ID.labelRepliesOnly);
      const permit = fitPermit(req.principal, req.resource, req.context);
      if (permit) return allow(permit);
      if (
        req.action === "agent.write" &&
        req.context.reply &&
        req.context.heardFrom
      )
        return allow(ID.writeReply);
      return deny(null);
    }
    case "agent.place": {
      const { principal, resource } = req;
      if (!principal.hasCeiling) return allow(ID.placeNoCeiling);
      return principal.ceilingRank >= resource.stopRank
        ? allow(ID.placeWithinCeiling)
        : deny(null);
    }
    case "label.agent.plain":
    case "label.agent.sameManager":
    case "label.agent.sameManagerPrivileged": {
      const { principal, resource } = req;
      // A sender with no live token (killed, or gone before its scheduled
      // message fired) carries no marker, as before the policy core.
      if (!principal.live) return labelPlainOnly(req.action);
      if (principal.stopRank < STANDARD) return deny(null);
      if (req.action === "label.agent.plain") return allow(ID.labelPlain);
      const same =
        principal.manager !== "" && principal.manager === resource.manager;
      if (!same) return deny(null);
      if (req.action === "label.agent.sameManager")
        return allow(ID.labelSameManager);
      return principal.privileged
        ? allow(ID.labelSameManagerPrivileged)
        : deny(null);
    }
  }
}

function labelPlainOnly(action: PolicyRequest["action"]): Decision {
  return action === "label.agent.plain" ? allow(ID.labelPlain) : deny(null);
}
