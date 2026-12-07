// Who revokes a sign-in link or a session, and who changes a member's role
// or access, as the TS decided before the switch to Cedar (task 00d83732
// slice 22): the inviteOwnerOrSelf and sessionOwnerOrSelf preconditions of
// server/isomux-office.ts and the role and access checks of users.update in
// server/office-users-routes.ts, on main 29d92c61. The bodies are verbatim;
// the route context and the lookups come in as arguments. The oracle of
// server/policy/members.test.ts. Do not change it to make a test pass.

import type { Identity } from "../identity/index.ts";

type Fail = { status: 403; code: "forbidden" };
const fail = (status: 403, code: "forbidden"): Fail => ({ status, code });

interface FrozenUser {
  id: string;
  role: "owner" | "member";
}

// inviteOwnerOrSelf: null to go on, else the 403.
export function frozenInviteOwnerOrSelf(
  ctx: {
    identity: Pick<Identity, "userId">;
    params: { tokenPrefix: string };
  },
  getUserById: (id: string) => FrozenUser | undefined,
  listOwnerInvitesForUserId: (id: string) => { tokenPrefix: string }[],
): Fail | null {
  const u = ctx.identity.userId ? getUserById(ctx.identity.userId) : undefined;
  if (!u) return fail(403, "forbidden");
  if (u.role === "owner") return null;
  // Their expired links an owner could still extend too (task 8852553c).
  const owns = listOwnerInvitesForUserId(u.id).some(
    (i) => i.tokenPrefix === ctx.params.tokenPrefix,
  );
  return owns ? null : fail(403, "forbidden");
}

// sessionOwnerOrSelf: null to go on, else the 403.
export function frozenSessionOwnerOrSelf(
  ctx: {
    identity: Pick<Identity, "userId">;
    params: { sessionPrefix: string };
  },
  getUserById: (id: string) => FrozenUser | undefined,
  listActiveSessionsForUserId: (id: string) => { sessionPrefix: string }[],
): Fail | null {
  const u = ctx.identity.userId ? getUserById(ctx.identity.userId) : undefined;
  if (!u) return fail(403, "forbidden");
  if (u.role === "owner") return null;
  const owns = listActiveSessionsForUserId(u.id).some(
    (s) => s.sessionPrefix === ctx.params.sessionPrefix,
  );
  return owns ? null : fail(403, "forbidden");
}

// users.update's two who-may checks, in their order: "role" or "access" for
// the refusal that answers, or null to go on.
export function frozenUpdateRefusal(
  changes: { role?: unknown; pack?: unknown; allowedRooms?: unknown },
  identity: Pick<Identity, "scope" | "userId">,
  getUserById: (id: string) => FrozenUser | undefined,
): "role" | "access" | null {
  // Only a human owner: an agent's userId is its manager's.
  if (
    changes.role !== undefined &&
    (identity.scope !== "user" ||
      getUserById(identity.userId ?? "")?.role !== "owner")
  ) {
    return "role";
  }
  // A member's pack and room grants, in the same write as the role
  // (task 2c57281c): a human owner only, as for the role.
  const accessChange =
    changes.pack !== undefined || changes.allowedRooms !== undefined;
  if (
    accessChange &&
    (identity.scope !== "user" ||
      getUserById(identity.userId ?? "")?.role !== "owner")
  ) {
    return "access";
  }
  return null;
}
