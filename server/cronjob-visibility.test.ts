import { describe, expect, it } from "bun:test";
import {
  cronjobManageFor,
  cronjobViewerForIdentity,
  cronjobVisibleTo,
  projectCronjob,
  type CronjobViewer,
  type CronjobVisibilityFacts,
} from "./cronjob-visibility.ts";
import { type Capability, type Identity } from "./identity/index.ts";
import type { Cronjob } from "../shared/types.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
} from "./policy/capabilities.ts";

const ROOM = "a1a1a1a1";
const OTHER_ROOM = "b2b2b2b2";

function viewer(over: Partial<CronjobViewer> = {}): CronjobViewer {
  return {
    userId: "u-viewer",
    isOfficeOwner: false,
    canRead: true,
    canManage: true,
    hasRoomAccess: () => false,
    ...over,
  };
}

const inRoom = (roomId: string) => (id: string) => id === roomId;

const facts = (
  over: Partial<CronjobVisibilityFacts> = {},
): CronjobVisibilityFacts => ({
  makerUserId: "u-maker",
  liveRoomId: ROOM,
  ...over,
});

const JOB: Cronjob = {
  id: "c0ffee00",
  name: "Nightly",
  schedule: { type: "interval", minutes: 60 },
  prompt: "secret instructions",
  cwd: "/home/maker/private",
  agentType: "claude",
  modelFamily: "opus",
  effort: "high",
  permissionMode: "bypassPermissions",
  enabled: true,
  createdBy: "Maker",
  userId: "u-maker",
  username: "Maker",
  roomId: ROOM,
  createdAt: 1,
  lastFireAt: 2,
  nextFireAt: 3,
};

describe("cronjob visibility: SEE", () => {
  it("the maker sees their job with no room, a closed room, or a room they cannot access", () => {
    const maker = viewer({ userId: "u-maker" });
    expect(cronjobVisibleTo(facts({ liveRoomId: null }), maker)).toBe(true);
    expect(cronjobVisibleTo(facts({ liveRoomId: OTHER_ROOM }), maker)).toBe(
      true,
    );
  });

  it("an office owner sees every job, roomless ones included", () => {
    expect(
      cronjobVisibleTo(
        facts({ liveRoomId: null, makerUserId: "u-other" }),
        viewer({ isOfficeOwner: true }),
      ),
    ).toBe(true);
  });

  it("a member sees a job only while it sits in a live room they can access", () => {
    const member = viewer({ hasRoomAccess: inRoom(ROOM) });
    expect(cronjobVisibleTo(facts(), member)).toBe(true);
    expect(cronjobVisibleTo(facts({ liveRoomId: OTHER_ROOM }), member)).toBe(
      false,
    );
    // No room, or a closed room (the caller passes liveRoomId null for it).
    expect(cronjobVisibleTo(facts({ liveRoomId: null }), member)).toBe(false);
  });

  it("a null maker never matches a viewer, not even one with a null userId", () => {
    const unowned = facts({ makerUserId: null, liveRoomId: null });
    expect(cronjobVisibleTo(unowned, viewer({ userId: null }))).toBe(false);
    expect(cronjobManageFor(unowned, viewer({ userId: null }))).toBe(false);
  });

  it("a viewer that does not read cronjobs sees nothing, even in the job's room and as its maker", () => {
    const nonReader = viewer({
      userId: "u-maker",
      canRead: false,
      hasRoomAccess: inRoom(ROOM),
    });
    expect(cronjobVisibleTo(facts(), nonReader)).toBe(false);
    expect(cronjobManageFor(facts(), nonReader)).toBe(false);
  });
});

describe("cronjob visibility: MANAGE", () => {
  it("the maker and office owners may manage", () => {
    expect(cronjobManageFor(facts(), viewer({ userId: "u-maker" }))).toBe(true);
    expect(cronjobManageFor(facts(), viewer({ isOfficeOwner: true }))).toBe(
      true,
    );
  });

  it("read authority alone never reports manage authority", () => {
    const reader = viewer({ userId: "u-maker", canManage: false });
    expect(cronjobVisibleTo(facts(), reader)).toBe(true);
    expect(cronjobManageFor(facts(), reader)).toBe(false);
    expect(projectCronjob(JOB, facts(), reader)).toMatchObject({
      canManage: false,
    });
  });
});

describe("cronjob visibility: projection", () => {
  // Room access never grants manage authority.
  it("a room member gets the whole record without manage authority", () => {
    const member = viewer({ hasRoomAccess: inRoom(ROOM) });
    expect(projectCronjob(JOB, facts(), member)).toEqual({
      ...JOB,
      canManage: false,
    });
  });

  it("the maker gets the whole record with manage authority", () => {
    expect(projectCronjob(JOB, facts(), viewer({ userId: "u-maker" }))).toEqual(
      { ...JOB, canManage: true },
    );
  });

  it("a viewer who may not see the job gets nothing", () => {
    expect(projectCronjob(JOB, facts(), viewer())).toBeNull();
  });
});

describe("cronjob visibility: identities", () => {
  const identity = (
    scope: Identity["scope"],
    capabilities: readonly Capability[],
    role: Identity["role"] = "member",
  ): Identity => ({ scope, userId: "u-maker", role, capabilities });

  it("a user, a privileged agent and an API token of the maker see and manage", () => {
    for (const id of [
      identity("user", userCapabilities()),
      identity("agent", agentCapabilities(true)),
      identity("api", apiCapabilities()),
    ]) {
      const v = cronjobViewerForIdentity(id, () => false);
      expect(cronjobVisibleTo(facts(), v)).toBe(true);
      expect(cronjobManageFor(facts(), v)).toBe(true);
    }
  });

  it("a narrow agent and a cron run of the maker get nothing", () => {
    for (const id of [
      identity("agent", agentCapabilities(false)),
      identity("cron-run", runCapabilities()),
    ]) {
      const v = cronjobViewerForIdentity(id, () => true);
      expect(cronjobVisibleTo(facts(), v)).toBe(false);
    }
  });

  it("an agent or API token whose user is an office owner is not an office owner for cronjobs", () => {
    for (const id of [
      identity("agent", agentCapabilities(true), "owner"),
      identity("api", apiCapabilities(), "owner"),
    ]) {
      const v = cronjobViewerForIdentity(
        { ...id, userId: "u-other" },
        () => false,
      );
      expect(v.isOfficeOwner).toBe(false);
      expect(cronjobVisibleTo(facts(), v)).toBe(false);
    }
  });

  it("a user-scope owner is an office owner", () => {
    const v = cronjobViewerForIdentity(
      { ...identity("user", userCapabilities(), "owner"), userId: "u-other" },
      () => false,
    );
    expect(cronjobVisibleTo(facts(), v)).toBe(true);
  });

  // Task 0305b6b6: as the guard (cronjobOwnerOrOfficeOwner), so the list
  // never offers a room-limited agent a job every change to it refuses.
  it("a room-limited ordinary agent sees and manages the job it made only in a room it reaches", () => {
    const own: Identity = {
      ...identity("agent", agentCapabilities(false)),
      agentId: "a-maker",
    };
    const limited: Identity = {
      ...own,
      apiTokenLimits: { areas: {}, rooms: [ROOM] },
    };
    const answer = (who: Identity, liveRoomId: string | null) => {
      const v = cronjobViewerForIdentity(who, inRoom(ROOM));
      const f = facts({ makerAgentId: "a-maker", liveRoomId });
      return [cronjobVisibleTo(f, v), cronjobManageFor(f, v)];
    };
    expect([
      ["limited, room reached", answer(limited, ROOM)],
      ["limited, room not reached", answer(limited, OTHER_ROOM)],
      ["limited, no live room", answer(limited, null)],
      // Enabling: without the room limit the same job is its own.
      ["not limited, room not reached", answer(own, OTHER_ROOM)],
      ["not limited, no live room", answer(own, null)],
    ]).toEqual([
      ["limited, room reached", [true, true]],
      ["limited, room not reached", [false, false]],
      ["limited, no live room", [false, false]],
      ["not limited, room not reached", [true, true]],
      ["not limited, no live room", [true, true]],
    ]);
  });

  it("an API token that only reads cronjobs sees the job without manage authority", () => {
    const v = cronjobViewerForIdentity(
      identity("api", ["cron:read"]),
      () => false,
    );
    expect(cronjobVisibleTo(facts(), v)).toBe(true);
    expect(cronjobManageFor(facts(), v)).toBe(false);
  });
});
