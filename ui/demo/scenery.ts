// What moves in the scene: the members' ghosts and the envelopes.
import type { AgentInfo, PresenceInfo } from "../../shared/types.ts";
import { ordinaryRooms } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { demoAgentIdOf, state, users } from "./state.ts";

// Demo presence: a few members are online, each as a ghost that walks
// the agents in the rooms that member reaches, each on its own device and
// pace, advertising a different focusedAgentId / currentRoomId on each step.
// Clients render a ghost SE of whichever desk it is "looking at"; a ghost on
// an agent in a room the viewer isn't on simply doesn't render (matches
// real-presence behavior) until the viewer switches rooms or the ghost moves
// on. The lobby receptionist and the rooms a member does not reach are not
// stops. Re-emitting the entire presence_list on each step is what the real
// server does too - the shape is identical, just constructed inline here.
// Few on purpose: a crowd makes the room tabs busy. At most two of them share a
// room (Marco and Omar both reach Dev), so no tab shows more than two.
export const DEMO_GHOSTS: readonly {
  member: string;
  // null: a device with no label, which shows the name alone.
  device: string | null;
  everyMs: number;
}[] = [
  { member: "Marco", device: "iPhone", everyMs: 12_000 },
  { member: "Omar", device: null, everyMs: 21_000 },
  { member: "Nadia", device: "Desktop", everyMs: 15_000 },
  { member: "Victor", device: "iPad", everyMs: 27_000 },
];
// Each ghost's step, by lowercase member name. Ghosts start apart, so they do
// not all stand at the first desk of a shared room.
const ghostStep = new Map<string, number>();
let ghostTimers: ReturnType<typeof setInterval>[] = [];
let demoStill = false;

// Read live on each step, so agents spawned or moved since, and room access
// an owner changed since, are included.
function ghostStops(key: string): AgentInfo[] {
  const { rooms, agents } = state.getState();
  const reach = users.get(key)?.allowedRooms ?? [];
  return ordinaryRooms(rooms)
    .filter((room) => reach.includes(room.id))
    .flatMap((room) => agents.filter((a) => a.roomId === room.id));
}

export function emitGhostPresence() {
  const entries: PresenceInfo[] = [];
  DEMO_GHOSTS.forEach(({ member, device }, i) => {
    const key = member.toLowerCase();
    const user = users.get(key);
    const stops = ghostStops(key);
    if (!user || stops.length === 0) return;
    const agent = stops[(ghostStep.get(key) ?? i * 3) % stops.length];
    entries.push({
      connectionId: `demo-${key}-ghost`,
      userId: user.id,
      username: user.name,
      device,
      avatarColor: user.avatarColor,
      avatarVariant: user.avatarVariant,
      currentRoomId: agent.roomId,
      focusedAgentId: agent.id,
      viewMode: "log",
    });
  });
  if (entries.length === 0) return;
  // The shim mirrors the real wire shape: one entry per ghost, and the viewer
  // is not counted.
  shimEmit({
    type: "presence_list",
    entries,
    totalOnlineUsers: entries.length,
    onlineUserIds: entries.map((e) => e.userId),
  });
}

export function startGhostCycle() {
  if (ghostTimers.length > 0) return;
  // Initial emission so the ghosts appear at once rather than a step later.
  emitGhostPresence();
  if (demoStill) return;
  ghostTimers = DEMO_GHOSTS.map(({ member, everyMs }, i) => {
    const key = member.toLowerCase();
    return setInterval(() => {
      if (ghostStops(key).length === 0) return;
      ghostStep.set(key, (ghostStep.get(key) ?? i * 3) + 1);
      emitGhostPresence();
    }, everyMs);
  });
}

// Envelopes between agents of one room (task 57e942cd's agent_message_flight),
// by room: each room sends one of its pairs in turn, on its own pace. Only
// the envelope flies: no chat gains an entry, so the demo can send forever
// while every chat keeps its seeded length (the store keeps the last few
// flights only). Front desks fly in the room, back seats in the back room.
const DEMO_FLIGHTS: readonly (readonly [from: string, to: string])[][] = [
  [
    ["Dev Worker 1", "QA Tester"],
    ["Dev Curator", "Dev PM"],
    ["Dev PM", "Dev Worker 2"],
    ["QA Tester", "Dev Worker 1"],
    ["Dev Reviewer 1", "Dev Reviewer 2"],
    ["Release", "Dev PM"],
    ["Designer", "Dev Worker 2"],
  ],
  [
    ["Growth PM", "Content Writer"],
    ["Analytics", "Growth PM"],
    ["Content Writer", "SEO"],
    ["Growth PM", "Social Media"],
    ["Social Media", "Ads"],
  ],
  [
    ["Security Auditor", "Lean Expert"],
    ["Dependency Watch", "Security Auditor"],
    ["Lean Expert", "Security Auditor"],
    ["Pen Tester", "Security Auditor"],
  ],
  [
    ["Community", "Support"],
    ["Support", "Refunds"],
    ["Help Center", "Community"],
    ["Refunds", "Support"],
  ],
  [
    ["Researcher 3", "Researcher 11"],
    ["Researcher 21", "Researcher 7"],
    ["Researcher 13", "Researcher 1"],
    ["Researcher 25", "Researcher 9"],
    ["Researcher 29", "Researcher 17"],
  ],
  [
    ["Finances", "Assistant"],
    ["Assistant", "Trips"],
    ["Home Assistant", "Assistant"],
    ["Health Navigator", "Assistant"],
  ],
  [
    ["Mom's Recipes", "Family Calendar"],
    ["Family Calendar", "Photo Album"],
    ["Study Buddy", "Family Calendar"],
  ],
  [["Bird ID", "Hiking Maps"]],
];
let flightTimers: ReturnType<typeof setInterval>[] = [];

// The pairs whose two agents are both in the office (the embed seeds only the
// first room).
function demoFlightPairs(room: number): [string, string][] {
  return (DEMO_FLIGHTS[room] ?? [])
    .map(([from, to]): [string, string] => [
      demoAgentIdOf(from),
      demoAgentIdOf(to),
    ])
    .filter(([from, to]) => state.getAgent(from) && state.getAgent(to));
}

export function startFlightCycle() {
  if (demoStill || flightTimers.length > 0) return;
  flightTimers = DEMO_FLIGHTS.map((_, room) => {
    let step = room;
    return setInterval(
      () => {
        const pairs = demoFlightPairs(room);
        if (pairs.length === 0) return;
        const [fromAgentId, toAgentId] = pairs[step++ % pairs.length];
        shimEmit({ type: "agent_message_flight", fromAgentId, toAgentId });
      },
      7000 + room * 900,
    );
  });
}

// The loading check (scripts/loading-check.mjs) keeps the demo still: with
// still set, each ghost stays at its stop and no timer moves it.
export function setDemoStill(still: boolean): void {
  demoStill = still;
  if (still) {
    for (const timer of [...ghostTimers, ...flightTimers]) clearInterval(timer);
    ghostTimers = [];
    flightTimers = [];
  }
}
