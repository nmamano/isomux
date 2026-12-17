import {
  loadSessionsMap,
  listAllAgentIdsOnDisk,
  loadAgentHistory,
} from "./persistence.ts";
import { listCronjobs, readCronjobLifetimeUsage } from "./cronjob-manager.ts";
import {
  addBucket,
  emptyBucket,
  sessionUsageTotal,
  type UsageBucket,
} from "./session-usage.ts";
import {
  listAllCronjobIdsOnDisk,
  loadCronjobHistory,
} from "./cronjob-persistence.ts";
import {
  addSplit,
  emptySplit,
  splitWire,
  sumSplits,
  type PersistedSplit,
} from "./usage-split-ledger.ts";
import {
  TURN_STARTER_ORDER,
  usageSplitShares,
} from "../shared/usage-split-shares.ts";
import type { ManagedAgent } from "./internal-types.ts";
import type { RoomWire, UserRecord } from "../shared/types.ts";
import { LOBBY_ROOM, LOBBY_ROOM_ID } from "../shared/types.ts";
import type {
  UsageReportWire,
  CronjobUsageWire,
  TurnStarter,
  UsageSplitWire,
} from "../shared/contract-shapes.ts";

export function formatTokenCount(n: number): string {
  if (n === 0) return "-";
  // 999_500 rounds to "1000k" under naive thresholds; promote to M.
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return n.toLocaleString();
}

// Hide the (N% hit) suffix above 80% since typical usage hovers 92-100% and the
// clutter drowns out the signal. Showing only low hit rates turns absence into
// the default and presence into a cache-thrash canary.
const CACHE_HIT_WARN_THRESHOLD = 80;

function formatInCell(b: UsageBucket): string {
  if (b.totalIn === 0) return "-";
  const cacheable = b.cacheRead + b.cacheCreation;
  if (cacheable === 0) return formatTokenCount(b.totalIn);
  const pct = Math.round((b.cacheRead / cacheable) * 100);
  if (pct >= CACHE_HIT_WARN_THRESHOLD) return formatTokenCount(b.totalIn);
  return `${formatTokenCount(b.totalIn)} (${pct}% hit)`;
}

function formatUsd(n: number): string {
  if (n === 0) return "-";
  if (n >= 100) return `$${n.toFixed(0)}`;
  return `$${n.toFixed(2)}`;
}

// Read an agent's per-session usage off disk and aggregate into:
//   - session: the total of `currentSessionId` (the active conversation)
//   - lifetime: the sum of every session's total (the rule: session-usage.ts)
//   - split: the lifetime usage split (server/usage-split.ts), when any
//     session has one
// Exported for usage characterization (fork-usage.test.ts), so the totals are
// asserted directly rather than through the formatting-coupled
// renderUsageReport string. Production callers stay internal.
export function readAgentUsage(
  agentId: string,
  currentSessionId: string | null,
): { session: UsageBucket; lifetime: UsageBucket; split?: PersistedSplit } {
  const map = loadSessionsMap(agentId);
  const lifetime = emptyBucket();
  for (const entry of Object.values(map)) {
    addBucket(lifetime, sessionUsageTotal(entry));
  }
  const sessEntry = currentSessionId ? map[currentSessionId] : undefined;
  const session = sessEntry ? sessionUsageTotal(sessEntry) : emptyBucket();
  const split = sumSplits(Object.values(map));
  return { session, lifetime, ...(split ? { split } : {}) };
}

// Who the report is rendered for. Spend is room-scoped data, so the report
// follows the same ACCESS gate as every other read surface (roomAllowedForSession
// / visibleRoomProjection): owners see the whole office by rule, members see
// only the rooms they can access. Cron jobs carry no room, so a member could not
// attribute them to a visible room - they are owner-only, and so is their spend.
export type UsageAudience =
  | { kind: "owner" }
  // noLobby: a room-limited API token, which reaches only its rooms.
  | { kind: "member"; roomIds: ReadonlySet<string>; noLobby?: boolean };

// Resolve the invoking user to an audience. Mirrors canAccess() in index.ts:
// owners access every room by RULE (their `allowedRooms` is empty post-migration
// and must NOT be read), members access exactly their grants. Fails closed on an
// unresolved user - slash commands only arrive on the authenticated user path,
// so this is a defensive branch, not a real caller.
export function usageAudienceForUser(
  user: UserRecord | undefined,
): UsageAudience {
  if (user?.role === "owner") return { kind: "owner" };
  return { kind: "member", roomIds: new Set(user?.allowedRooms ?? []) };
}

// A room-limited API token (tokenRooms): its rooms its member can access, no
// lobby and no owner view. Any other caller: usageAudienceForUser.
export function usageAudienceForToken(
  user: UserRecord | undefined,
  rooms: ReadonlySet<string> | null,
): UsageAudience {
  const base = usageAudienceForUser(user);
  if (rooms === null) return base;
  const reach =
    base.kind === "owner"
      ? [...rooms]
      : [...rooms].filter((roomId) => base.roomIds.has(roomId));
  return { kind: "member", roomIds: new Set(reach), noLobby: true };
}

export function buildUsageReportData(
  agents: Map<string, ManagedAgent>,
  rooms: RoomWire[],
  audience: UsageAudience,
): UsageReportWire {
  const isOwner = audience.kind === "owner";
  const canSeeRoom = (roomId: string): boolean =>
    (!(audience.kind === "member" && audience.noLobby) &&
      rooms.some((r) => r.id === roomId && r.type === "lobby")) ||
    audience.kind === "owner" ||
    audience.roomIds.has(roomId);
  const reportRooms = rooms;
  const visibleRooms = isOwner
    ? reportRooms
    : reportRooms.filter((r) => canSeeRoom(r.id));
  const roomByIdMap = new Map(visibleRooms.map((r) => [r.id, r] as const));
  const agentRows = [...agents.values()]
    .filter((a) => canSeeRoom(a.info.roomId))
    .map((a) => {
      const usage = readAgentUsage(a.info.id, a.sessionManager.sessionId);
      return {
        id: a.info.id,
        name: a.info.name,
        roomId: a.info.roomId,
        // The receptionist stands in the lobby, which is no room.
        roomName:
          roomByIdMap.get(a.info.roomId)?.name ??
          (a.info.roomId === LOBBY_ROOM_ID ? LOBBY_ROOM.name : "?"),
        session: usage.session,
        lifetime: usage.lifetime,
        ...(usage.split ? { split: splitWire(usage.split) } : {}),
      };
    });
  agentRows.sort((a, b) => b.lifetime.costUSD - a.lifetime.costUSD);

  // Per-room totals + grand total. Each agent (live or killed) contributes to
  // the room it was last in - resolved via agent-history.json, which persists
  // each live agent's room on every persistAll. Rooms that have since been
  // deleted still appear, labeled "(deleted)", so prior spend isn't lost.
  // Buckets are keyed by stable roomId; current-room names override historical
  // names so renames are reflected immediately.
  const liveAgentIds = new Set([...agents.values()].map((a) => a.info.id));
  const history = loadAgentHistory();
  type RoomBucket = {
    id: string;
    name: string;
    deleted: boolean;
    sess: UsageBucket;
    life: UsageBucket;
  };
  const roomBuckets = new Map<string, RoomBucket>();
  const getBucket = (
    id: string,
    name: string,
    deleted: boolean,
  ): RoomBucket => {
    let b = roomBuckets.get(id);
    if (!b) {
      b = { id, name, deleted, sess: emptyBucket(), life: emptyBucket() };
      roomBuckets.set(id, b);
    }
    return b;
  };
  // Seed with all current rooms so they show even when empty.
  for (const r of visibleRooms) getBucket(r.id, r.name, false);

  // The total's split: the same agents, killed ones and schedules as the
  // lifetime total.
  let totalSplit: PersistedSplit | undefined;
  const addToTotalSplit = (split: PersistedSplit | undefined) => {
    if (!split) return;
    totalSplit ??= emptySplit();
    addSplit(totalSplit, split);
  };
  for (const a of agents.values()) {
    const room = roomByIdMap.get(a.info.roomId);
    if (!room) continue;
    const usage = readAgentUsage(a.info.id, a.sessionManager.sessionId);
    const b = getBucket(room.id, room.name, false);
    addBucket(b.sess, usage.session);
    addBucket(b.life, usage.lifetime);
    addToTotalSplit(usage.split);
  }
  for (const id of listAllAgentIdsOnDisk()) {
    if (liveAgentIds.has(id)) continue;
    const h = history[id];
    // Killed agents without a history entry predate this feature; drop into a
    // synthetic bucket so their spend is still counted toward the grand total.
    const roomId = h?.lastRoomId ?? "__unknown__";
    const currentRoom = visibleRooms.find((r) => r.id === roomId);
    // A member can only be shown spend they can attribute to a room they
    // access, so deleted and unknown rooms (no live room behind them) stay
    // owner-only - as does the non-visible-room spend the filter drops.
    if (!isOwner && !currentRoom) continue;
    const name = currentRoom?.name ?? h?.lastRoomName ?? "(unknown room)";
    const deleted = !currentRoom;
    const usage = readAgentUsage(id, null);
    const b = getBucket(roomId, name, deleted);
    addBucket(b.life, usage.lifetime);
    addToTotalSplit(usage.split);
  }

  const total = { sess: emptyBucket(), life: emptyBucket() };
  for (const b of roomBuckets.values()) {
    addBucket(total.sess, b.sess);
    addBucket(total.life, b.life);
  }

  const sortedBuckets = [...roomBuckets.values()].sort(
    (a, b) => b.life.costUSD - a.life.costUSD,
  );
  const cronjobs = isOwner
    ? buildCronjobRows(total.life, addToTotalSplit)
    : undefined;
  return {
    scoped: !isOwner,
    agents: agentRows,
    rooms: sortedBuckets.map((r) => ({
      id: r.id,
      name: r.name,
      deleted: r.deleted,
      session: r.sess,
      lifetime: r.life,
    })),
    ...(cronjobs ? { cronjobs } : {}),
    total: {
      session: total.sess,
      lifetime: total.life,
      ...(totalSplit ? { split: splitWire(totalSplit) } : {}),
    },
  };
}

// Owner-only rows plus their roll-up into the report's lifetime total, and
// their usage splits into the total's (`addToSplit`).
function buildCronjobRows(
  totalLife: UsageBucket,
  addToSplit: (split: PersistedSplit | undefined) => void,
): CronjobUsageWire[] {
  const liveCronjobs = listCronjobs();
  const liveCronjobIds = new Set(liveCronjobs.map((c) => c.id));
  const cronjobHistory = loadCronjobHistory();
  const cronjobBuckets: CronjobUsageWire[] = [];
  for (const job of liveCronjobs) {
    const u = readCronjobLifetimeUsage(job.id);
    addToSplit(u.split);
    cronjobBuckets.push({
      id: job.id,
      name: job.name,
      deleted: false,
      lifetime: {
        totalIn: u.totalIn,
        cacheRead: u.cacheRead,
        cacheCreation: u.cacheCreation,
        totalOut: u.totalOut,
        costUSD: u.costUSD,
      },
    });
  }
  for (const id of listAllCronjobIdsOnDisk()) {
    if (liveCronjobIds.has(id)) continue;
    const u = readCronjobLifetimeUsage(id);
    addToSplit(u.split);
    if (u.costUSD === 0 && u.totalIn === 0 && u.totalOut === 0) continue;
    cronjobBuckets.push({
      id,
      name: cronjobHistory[id]?.lastName ?? "(unknown schedule)",
      deleted: true,
      lifetime: {
        totalIn: u.totalIn,
        cacheRead: u.cacheRead,
        cacheCreation: u.cacheCreation,
        totalOut: u.totalOut,
        costUSD: u.costUSD,
      },
    });
  }

  // Roll cronjob spend into the office total so the bottom line is honest.
  const cronjobLifeTotal = emptyBucket();
  for (const b of cronjobBuckets) addBucket(cronjobLifeTotal, b.lifetime);
  addBucket(totalLife, cronjobLifeTotal);
  cronjobBuckets.sort((a, b) => b.lifetime.costUSD - a.lifetime.costUSD);
  return cronjobBuckets;
}

export function renderUsageReport(
  agents: Map<string, ManagedAgent>,
  rooms: RoomWire[],
  audience: UsageAudience,
): string {
  const data = buildUsageReportData(agents, rooms, audience);
  const lines = [
    `_Subscription plan limits aren't shown here. Open the embedded terminal and run \`claude\` + \`/usage\` or \`codex\` + \`/status\`._`,
  ];
  if (data.scoped) {
    lines.push(
      "",
      `_Scoped to the rooms you can access; schedule spend isn't included._`,
    );
  }
  const total = data.total;
  lines.push(
    "",
    data.scoped ? `## Total` : `## Office total`,
    "",
    `| | In (sess) | Out (sess) | $ (sess) | In (life) | Out (life) | $ (life) |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
    `| **Total** | ${formatInCell(total.session)} | ${formatTokenCount(total.session.totalOut)} | ${formatUsd(total.session.costUSD)} | ${formatInCell(total.lifetime)} | ${formatTokenCount(total.lifetime.totalOut)} | ${formatUsd(total.lifetime.costUSD)} |`,
  );
  lines.push(
    "",
    `## Per-room usage`,
    "",
    `_Agents contribute to the room they were last in (killed agents included)._`,
    "",
    `| Room | In (sess) | Out (sess) | $ (sess) | In (life) | Out (life) | $ (life) |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
  );
  for (const r of data.rooms) {
    const label = r.deleted ? `${r.name} _(deleted)_` : r.name;
    lines.push(
      `| ${label} | ${formatInCell(r.session)} | ${formatTokenCount(r.session.totalOut)} | ${formatUsd(r.session.costUSD)} | ${formatInCell(r.lifetime)} | ${formatTokenCount(r.lifetime.totalOut)} | ${formatUsd(r.lifetime.costUSD)} |`,
    );
  }
  if (data.cronjobs && data.cronjobs.length > 0) {
    lines.push(
      "",
      `## Per-schedule usage`,
      "",
      `| Schedule | In (life) | Out (life) | $ (life) |`,
      `| --- | ---: | ---: | ---: |`,
    );
    for (const r of data.cronjobs) {
      const label = r.deleted ? `${r.name} _(deleted)_` : r.name;
      lines.push(
        `| ${label} | ${formatInCell(r.lifetime)} | ${formatTokenCount(r.lifetime.totalOut)} | ${formatUsd(r.lifetime.costUSD)} |`,
      );
    }
  }
  lines.push(
    "",
    `## Agent usage`,
    "",
    `| Agent | Room | In (sess) | Out (sess) | $ (sess) | In (life) | Out (life) | $ (life) |`,
    `| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
  );
  for (const r of data.agents) {
    lines.push(
      `| ${r.name} | ${r.roomName} | ${formatInCell(r.session)} | ${formatTokenCount(r.session.totalOut)} | ${formatUsd(r.session.costUSD)} | ${formatInCell(r.lifetime)} | ${formatTokenCount(r.lifetime.totalOut)} | ${formatUsd(r.lifetime.costUSD)} |`,
    );
  }
  lines.push(...renderSplitTables(data));
  return lines.join("\n");
}

const STARTER_HEADERS: Record<TurnStarter, string> = {
  member: "Member",
  agent: "Agent",
  schedule: "Schedule",
  outside: "Outside",
  office: "Office",
};

function percent(n: number | null): string {
  return n === null ? "-" : `${n}%`;
}

// The lifetime usage split (server/usage-split.ts): a row per agent with one,
// and the total.
function renderSplitTables(data: UsageReportWire): string[] {
  const rows: { label: string; split: UsageSplitWire }[] = [];
  for (const r of data.agents)
    if (r.split)
      rows.push({ label: `${r.name} | ${r.roomName}`, split: r.split });
  if (data.total.split)
    rows.push({ label: "**Total** |", split: data.total.split });
  if (rows.length === 0) return [];
  const lines = [
    "",
    `## Office calls (lifetime)`,
    "",
    `_Calls each agent made to this office, and an estimate of the share of its tokens they took. Messages are the calls that message other agents._`,
    "",
    `| Agent | Room | Calls | Messages | Office in | Office out | Messages in | Messages out |`,
    `| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
  ];
  for (const { label, split } of rows) {
    const p = usageSplitShares(split);
    lines.push(
      `| ${label} | ${split.officeCalls} | ${split.agentMessageCalls} | ${percent(p.officeIn)} | ${percent(p.officeOut)} | ${percent(p.messagesIn)} | ${percent(p.messagesOut)} |`,
    );
  }
  lines.push(
    "",
    `## Who started the turns (lifetime)`,
    "",
    `_The share of each agent's tokens, by who started the turn. Outside: an app, a webhook or a messaging app. Office: a resume after a usage limit or a restart, a handoff, a notice._`,
    "",
    `| Agent | Room | ${TURN_STARTER_ORDER.map((s) => STARTER_HEADERS[s]).join(" | ")} |`,
    `| --- | --- | ${TURN_STARTER_ORDER.map(() => "---:").join(" | ")} |`,
  );
  for (const { label, split } of rows) {
    const p = usageSplitShares(split);
    lines.push(
      `| ${label} | ${TURN_STARTER_ORDER.map((s) => percent(p.startedBy[s])).join(" | ")} |`,
    );
  }
  return lines;
}
