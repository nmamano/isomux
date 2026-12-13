import { afterEach, expect, it } from "bun:test";
import { assignLobbySpot, pickLobbySpot } from "./lobby-presence.ts";
import {
  _testClearPresence,
  getPresence,
  isPresenceStale,
  listAllPresence,
  moveLobbyPresence,
  notePresenceActivity,
  PRESENCE_STALE_MS,
  refreshPresenceForUser,
  removePresence,
  setPresence,
  sweepStalePresence,
  type PresenceState,
} from "./presence.ts";
import { LOBBY_ROOM_ID, LOBBY_SPOT_IDS } from "../shared/types.ts";

const lobbySpotIds: readonly string[] = LOBBY_SPOT_IDS;
const row = (connectionId: string, lobbySpotId: string | null) => ({
  connectionId,
  lobbySpotId,
});
afterEach(_testClearPresence);

it("a click changes only the caller and refuses taken, unknown, and absent callers", () => {
  const before = [row("a", "one"), row("b", "two")];
  const next = pickLobbySpot(before, ["one", "two", "three"], "a", "three");
  expect(next[0]).toEqual(row("a", "three"));
  expect(next[1]).toBe(before[1]);
  for (const [caller, spot] of [
    ["a", "two"],
    ["a", "bad"],
    ["missing", "three"],
  ]) {
    expect(
      pickLobbySpot(before, ["one", "two", "three"], caller, spot),
    ).toEqual(before);
  }
});

it("presence retains lobby seats on repeats and grant changes, and reports a move as visible", () => {
  const p = {
    connectionId: "a",
    userId: "u",
    username: "Morgan",
    device: null,
    avatarColor: "#123456",
    avatarVariant: "classic" as const,
    currentRoomId: LOBBY_ROOM_ID,
    focusedAgentId: null,
    viewMode: "office" as const,
    page: null,
    lastSeenAt: 0,
  };
  expect(setPresence(p)).toBe(true);
  const first = getPresence("a")!;
  expect(lobbySpotIds).toContain(first.lobbySpotId!);
  expect(setPresence({ ...p, lastSeenAt: 50 })).toBe(false);
  expect(getPresence("a")!.lobbySpotId).toBe(first.lobbySpotId);
  expect(
    refreshPresenceForUser(
      "u",
      { name: "Morgan", avatarColor: "#123456", avatarVariant: "classic" },
      new Set(),
    ),
  ).toBe(false);
  expect(getPresence("a")!.currentRoomId).toBe(LOBBY_ROOM_ID);
  const free = LOBBY_SPOT_IDS.find((id) => id !== first.lobbySpotId)!;
  expect(moveLobbyPresence("a", free)).toBe(true);
  expect(getPresence("a")!.lobbySpotId).not.toBe(first.lobbySpotId);
  setPresence({ ...p, connectionId: "ordinary", currentRoomId: "closed-room" });
  refreshPresenceForUser(
    "u",
    { name: "Morgan", avatarColor: "#123456", avatarVariant: "classic" },
    new Set(),
  );
  expect(getPresence("ordinary")!.currentRoomId).toBeNull();
  expect(
    listAllPresence().find((p) => p.connectionId === "a")!.currentRoomId,
  ).toBe(LOBBY_ROOM_ID);
});

it("assigns ten different seats on entry, queues overflow, and clears seats on exit", () => {
  for (let i = 0; i < 18; i++) {
    setPresence({
      connectionId: String(i),
      userId: "u",
      username: "Morgan",
      device: null,
      avatarColor: "#123456",
      avatarVariant: "classic",
      currentRoomId: LOBBY_ROOM_ID,
      focusedAgentId: null,
      viewMode: "office",
      page: null,
      lastSeenAt: 0,
    });
  }
  const seated = listAllPresence().filter((p) => p.lobbySpotId !== null);
  expect(new Set(seated.map((p) => p.lobbySpotId)).size).toBe(10);
  expect(getPresence("10")!.lobbySpotId).toBeNull();
  expect(getPresence("11")!.lobbySpotId).toBeNull();
  const released = getPresence("0")!.lobbySpotId;
  setPresence({ ...getPresence("0")!, currentRoomId: null });
  expect(getPresence("0")!.lobbySpotId).toBeUndefined();
  expect(getPresence("10")!.lobbySpotId).toBeNull();
  expect(moveLobbyPresence("10", released!)).toBe(true);
  expect(getPresence("10")!.lobbySpotId).toBe(released);
  expect(getPresence("11")!.lobbySpotId).toBeNull();
});

it("assigns a random free entry seat without moving existing or overflow rows", () => {
  const before = [row("seated", "one"), row("waiting", null)];
  const choices = [0, 0.99].map(
    (random) =>
      assignLobbySpot(before, ["one", "two", "three"], "new", () => random)
        .lobbySpotId,
  );
  expect(choices).toEqual(["two", "three"]);
  expect(assignLobbySpot(before, ["one"], "new", () => 0)).toEqual(
    row("new", null),
  );
  expect(before).toEqual([row("seated", "one"), row("waiting", null)]);
});

// A page that stopped sending while its socket stays open (task f8129cd7):
// the sweep takes its ghost off the wire, and its next frame brings it back.
const entry = (
  connectionId: string,
  currentRoomId: string | null,
  lastSeenAt: number,
  extra: Partial<PresenceState> = {},
): PresenceState => ({
  connectionId,
  userId: "u",
  username: "Morgan",
  device: null,
  avatarColor: "#123456",
  avatarVariant: "classic",
  currentRoomId,
  focusedAgentId: null,
  viewMode: currentRoomId === null ? "away" : "office",
  page: null,
  lastSeenAt,
  ...extra,
});

it("a ghost goes stale only past PRESENCE_STALE_MS of silence, and a frame brings it back once", () => {
  const t = 1_000_000;
  setPresence(entry("a", "r1", t));
  const steps: [string, boolean, boolean][] = [];
  const step = (label: string, result: boolean) =>
    steps.push([label, result, isPresenceStale("a")]);
  step("sweep at the limit", sweepStalePresence(t + PRESENCE_STALE_MS));
  step("sweep past the limit", sweepStalePresence(t + PRESENCE_STALE_MS + 1));
  step("sweep again", sweepStalePresence(t + PRESENCE_STALE_MS + 2));
  const back = t + PRESENCE_STALE_MS + 5;
  step("first frame", notePresenceActivity("a", back));
  step("second frame", notePresenceActivity("a", back + 1));
  // The frame moved the clock the next sweep counts from.
  step(
    "sweep at the limit from the frame",
    sweepStalePresence(back + 1 + PRESENCE_STALE_MS),
  );
  step(
    "sweep past the limit from the frame",
    sweepStalePresence(back + 2 + PRESENCE_STALE_MS),
  );
  // [label, return value, stale after]
  expect(steps).toEqual([
    ["sweep at the limit", false, false],
    ["sweep past the limit", true, true],
    ["sweep again", false, true],
    ["first frame", true, false],
    ["second frame", false, false],
    ["sweep at the limit from the frame", false, false],
    ["sweep past the limit from the frame", true, true],
  ]);
  // A frame from a connection with no entry changes nothing.
  expect(notePresenceActivity("unknown", back)).toBe(false);
});

it("an off-scene entry asks for no broadcast when it goes stale or comes back", () => {
  const t = 1_000_000;
  setPresence(entry("off", null, t));
  const late = t + PRESENCE_STALE_MS + 1;
  expect(sweepStalePresence(late)).toBe(false);
  expect(notePresenceActivity("off", late)).toBe(false);
  // With an on-scene ghost going stale in the same sweep, it does.
  setPresence(entry("off2", null, t));
  setPresence(entry("on", "r1", t));
  expect(sweepStalePresence(late)).toBe(true);
  expect(isPresenceStale("on")).toBe(true);
});

it("a lobby move of another ghost keeps the stale mark, and a close or tab takeover drops it", () => {
  const t = 1_000_000;
  setPresence(entry("a", LOBBY_ROOM_ID, t, { tabId: "tab-a" }));
  setPresence(entry("b", LOBBY_ROOM_ID, t + PRESENCE_STALE_MS));
  setPresence(entry("c", "r1", t));
  expect(sweepStalePresence(t + PRESENCE_STALE_MS + 1)).toBe(true);
  expect([isPresenceStale("a"), isPresenceStale("b")]).toEqual([true, false]);
  // b's move rewrites every lobby row through setPresence, a's included.
  const taken = new Set(listAllPresence().map((p) => p.lobbySpotId));
  const free = LOBBY_SPOT_IDS.find((id) => !taken.has(id))!;
  expect(moveLobbyPresence("b", free)).toBe(true);
  expect(getPresence("b")!.lobbySpotId).toBe(free);
  expect(isPresenceStale("a")).toBe(true);
  // A reload of a's tab on a new connection replaces a, and a's mark with it.
  setPresence(
    entry("a2", LOBBY_ROOM_ID, t + 2 * PRESENCE_STALE_MS, { tabId: "tab-a" }),
  );
  expect(getPresence("a")).toBeUndefined();
  expect(isPresenceStale("a")).toBe(false);
  // A close drops the mark.
  expect(isPresenceStale("c")).toBe(true);
  expect(removePresence("c")).toBe(true);
  expect(isPresenceStale("c")).toBe(false);
});
