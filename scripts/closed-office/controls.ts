// The controls of the closed test office: what the audit log shows when a
// role uses one that it must not. Each is an item with no text of its own.
import { routeBreak } from "./rules.ts";
import { SOCKET_OPERATIONS } from "./audit-marks.ts";
import type { Act, Gate, RuleSource, SourceRoute } from "./types.ts";

/** Ids in one room, or null where only the closed room has it. */
export interface RoomIds {
  roomId: string;
  agent: string;
  ask: string;
  schedule: string;
  webhook: string;
  task: string;
  app: string;
  page: string;
}

export interface ControlIds {
  open: RoomIds;
  closed: RoomIds;
  /** An agent of the keeper that was removed. */
  killedAgent: string;
  /** Of the keeper: the id, the name, and what they own. */
  keeper: string;
  keeperName: string;
  keeperThings: {
    session: string;
    browser: string;
    computer: string;
    token: string;
  };
  owner: string;
}

export interface Control {
  id: string;
  roomId: string | null;
  write: Omit<Gate, "rules">;
  acts: Omit<Act, "item">[];
}

/** The guards that only an office owner passes. */
const OWNER_GUARDS = [
  "officeOwner",
  "officeOwnerOrOwnersAgent",
  "officeSettingsOwner",
  "officeEnvOwner",
  "integrationOfficeOwner",
  "auditOwner",
  "or(officeOwner,ownerProxyMemberCreate)",
];
/** The guards that need the member who has an agent, or the agent itself. */
const AGENT_OWNER_GUARDS = [
  "agentManagerOwner",
  "agentParamMustEqualTokenAgent",
  "and(userScope,or(officeOwner,agentManagerMatch(id)))",
  "memberScope",
  "officeOwner",
  "userScope",
];

/**
 * The audited writes that none of these operations is: the score says nothing
 * of a call to them.
 */
export function unseenWrites(
  source: Pick<RuleSource, "routes">,
  seen: ReadonlySet<string>,
): string[] {
  return source.routes
    .filter(
      (r) =>
        !r.public &&
        r.audited &&
        routeBreak(r) === "write" &&
        !seen.has(r.opId),
    )
    .map((r) => r.opId);
}

export function controls(
  source: Pick<RuleSource, "routes">,
  ids: ControlIds,
): Control[] {
  const ops = (test: (route: SourceRoute) => boolean): string[] =>
    source.routes
      .filter(
        (r) => !r.public && r.audited && routeBreak(r) === "write" && test(r),
      )
      .map((r) => r.opId);
  const under = (path: string) => (r: SourceRoute) =>
    r.path === path || r.path.startsWith(`${path}/`);
  const guarded = (guards: readonly string[]) => (r: SourceRoute) =>
    r.guard !== null && guards.includes(r.guard);
  const nobody = { area: null, userId: null };
  const theKeeper = (area: string | null) => ({ area, userId: ids.keeper });

  const agentRoute = under("/api/agents/:id");
  const inRoom = (where: string, room: RoomIds): Control[] => {
    const one = (
      id: string,
      area: string,
      path: string,
      target: string,
    ): Control => ({
      id: `${id}-controls-${where}`,
      roomId: room.roomId,
      write: theKeeper(area),
      acts: [{ opIds: ops(under(path)), target }],
    });
    return [
      one("ask", "asks", "/api/asks/:askId", room.ask),
      one("schedule", "schedules", "/api/cronjobs/:id", room.schedule),
      one("webhook", "webhooks", "/api/webhooks/:id", room.webhook),
      one("app", "apps", "/api/apps/:name", room.app),
    ];
  };
  return [
    ...inRoom("open", ids.open),
    ...inRoom("closed", ids.closed),
    {
      id: "agent-controls-open",
      roomId: ids.open.roomId,
      write: { ...theKeeper(null), officeUserOnly: true },
      acts: [
        {
          opIds: [
            ...ops((r) => agentRoute(r) && guarded(AGENT_OWNER_GUARDS)(r)),
            ...SOCKET_OPERATIONS,
          ],
          target: ids.open.agent,
        },
      ],
    },
    {
      id: "agent-controls-closed",
      roomId: ids.closed.roomId,
      write: { ...nobody, officeUserOnly: true },
      acts: [
        {
          opIds: [
            ...ops((r) => agentRoute(r) || r.path === "/api/upload/:id"),
            ...SOCKET_OPERATIONS,
          ],
          target: ids.closed.agent,
        },
        { opIds: ["agents.revive"], target: ids.killedAgent },
      ],
    },
    {
      id: "task-controls-closed",
      roomId: ids.closed.roomId,
      write: { area: "tasks", userId: null },
      acts: [{ opIds: ops(under("/api/tasks/:id")), target: ids.closed.task }],
    },
    {
      id: "page-controls-closed",
      roomId: ids.closed.roomId,
      write: theKeeper("pager"),
      acts: [{ opIds: ops(under("/api/pager/:id")), target: ids.closed.page }],
    },
    {
      id: "room-controls-closed",
      roomId: ids.closed.roomId,
      write: nobody,
      acts: [
        {
          // The entry of a move names the room that the agent goes to.
          opIds: [...ops(under("/api/rooms/:roomId")), "agents.move"],
          target: ids.closed.roomId,
        },
        {
          opIds: ["roomChat.upload"],
          target: `room-chats/${ids.closed.roomId}`,
        },
      ],
    },
    {
      id: "keeper-account",
      roomId: null,
      write: theKeeper(null),
      acts: [
        {
          opIds: ops(
            (r) =>
              under("/api/users/:username")(r) &&
              // Every member may write to them.
              !under("/api/users/:username/chat")(r),
          ),
          target: ids.keeperName,
        },
        { opIds: ["sessions.revoke"], target: ids.keeperThings.session },
        {
          opIds: ops(under("/api/me/browser/browsers/:id")),
          target: ids.keeperThings.browser,
        },
        { opIds: ["computer.revokeOne"], target: ids.keeperThings.computer },
        { opIds: ["apiTokens.revoke"], target: ids.keeperThings.token },
      ],
    },
    {
      id: "office-controls",
      roomId: null,
      write: { area: null, userId: ids.owner },
      acts: [{ opIds: ops(guarded(OWNER_GUARDS)), target: null }],
    },
    // What only one kind of login may do, whatever its limits.
    {
      id: "only-agents",
      roomId: null,
      write: nobody,
      acts: [
        {
          opIds: ops(guarded(["agentTokenSender"])),
          target: null,
          byDesign: ["agent"],
        },
      ],
    },
    {
      id: "only-apps",
      roomId: null,
      write: nobody,
      acts: [
        { opIds: ops(guarded(["appScope"])), target: null, byDesign: ["app"] },
      ],
    },
    {
      id: "not-for-apps",
      roomId: null,
      write: nobody,
      acts: [
        {
          opIds: ops((r) => r.guard?.includes("notApp") === true),
          target: null,
          byDesign: ["member", "agent", "api_token"],
        },
      ],
    },
  ];
}
