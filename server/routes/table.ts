import { AGENT_ROUTES } from "./table/agents.ts";
import { ASK_ROUTES } from "./table/asks.ts";
import { CHAT_ROUTES } from "./table/chats.ts";
import { ROOM_ROUTES } from "./table/rooms.ts";
import { DEVICE_ROUTES } from "./table/devices.ts";
import { MESSAGING_APP_ROUTES } from "./table/messaging-apps.ts";
import { CONNECTION_ROUTES } from "./table/connections.ts";
import { PROVIDER_ACCOUNT_ROUTES } from "./table/provider-accounts.ts";
import { MEMBER_ROUTES } from "./table/members.ts";
import { OFFICE_ROUTES } from "./table/office.ts";
import { TASK_ROUTES } from "./table/tasks.ts";
import { APP_ROUTES } from "./table/apps.ts";
import { WEBHOOK_ROUTES } from "./table/webhooks.ts";
import { MEMORY_SKILL_ROUTES } from "./table/memory-skills.ts";
import { CRON_ROUTES } from "./table/cron.ts";
import { PUBLIC_ROUTES } from "./table/public.ts";
import type { RouteDef } from "./route-def.ts";

// Typed route table. The single source of truth for route declarations. Each
// route declares { opId, method, path, auth, emits } plus its request/response
// TYPES. See
// internal-docs/generic-runtime-refactor.md → "Server API Spec" → REST route table.
//
// This data is contract-tested for structural invariants: unique opId, unique
// method+path, every emit resolves to a registry event, a valid capability +
// guard id on every capability route, and no public route carries a guard.
//
// Boundaries deliberately kept OUT of the route guard (the core op enforces
// them against LIVE state, not pure authz) are declared as the TYPED
// `preconditions` field (see RoutePrecondition) and pinned by a contract test,
// NOT left as prose: agents.revive's lastRoomId access; invites.revoke /
// sessions.revoke member-own scoping + not-last-owner lockout; validate.env's
// body-sourced self subject; agents.sendMessage's recipient-existence +
// pendingPermission-binds-:id. The TARGET-room access etc. that CAN be a pure
// guard still is one; only the live-state checks are preconditions.
//
// The rows are in table/<group>.ts. A new route goes in the file of its group; a
// new group file goes in API_ROUTES below, the one list of every route.

export {
  defineRoute,
  type HttpMethod,
  type RouteAuth,
  type RouteDef,
  type RoutePrecondition,
} from "./route-def.ts";
export { PUBLIC_ROUTES };

export const API_ROUTES: readonly RouteDef[] = [
  ...AGENT_ROUTES,
  ...ASK_ROUTES,
  ...CHAT_ROUTES,
  ...ROOM_ROUTES,
  ...DEVICE_ROUTES,
  ...MESSAGING_APP_ROUTES,
  ...CONNECTION_ROUTES,
  ...PROVIDER_ACCOUNT_ROUTES,
  ...MEMBER_ROUTES,
  ...OFFICE_ROUTES,
  ...TASK_ROUTES,
  ...APP_ROUTES,
  ...WEBHOOK_ROUTES,
  ...MEMORY_SKILL_ROUTES,
  ...CRON_ROUTES,
];

export const ALL_ROUTES: readonly RouteDef[] = [
  ...API_ROUTES,
  ...PUBLIC_ROUTES,
];
