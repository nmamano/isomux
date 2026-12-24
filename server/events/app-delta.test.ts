import { describe, expect, it } from "bun:test";
import type { AppListWire } from "../../shared/types.ts";
import { forgetMemberOsUser, recordMemberOsUser } from "../member-os-users.ts";
import { appDeltaFor, type AppViewer } from "./app-delta.ts";

const ownerApp = {
  name: "hello",
  port: 21000,
  userId: "owner",
  username: "Owner",
  hostLabel: "hello",
  hostGen: 1,
  command: "bun run start",
  cwd: "/secret/app",
  dataDir: "/secret/data",
  createdBy: "Builder",
  createdByAgentId: "agent-1",
  createdAt: 1,
  state: "running",
  restartCount: 0,
  canManage: true,
} satisfies AppListWire;

const viewerApp = {
  name: "hello",
  port: 21000,
  userId: "owner",
  username: "Owner",
  createdByAgentId: "agent-1",
  createdAt: 1,
  state: "running",
  restartCount: 0,
  canManage: false,
} satisfies AppListWire;

const viewer = (userId: string, rooms: string[] = []): AppViewer => ({
  userId,
  isOfficeOwner: false,
  hasRoomAccess: (roomId) => rooms.includes(roomId),
});

// As appVisibilityFacts gives them: a dead creator has no room.
const facts = (roomId: string, live = true) => ({
  ownerUserId: "owner",
  createdByAgentId: "agent-1",
  creatorLive: live,
  ...(live ? { creatorRoomId: roomId } : {}),
});

describe("appDeltaFor", () => {
  it("projects a launch-only row for a room viewer", () => {
    expect(
      appDeltaFor(
        {
          kind: "upserted",
          ownerApp,
          viewerApp,
          visibility: facts("room-a"),
        },
        viewer("member", ["room-a"]),
      ),
    ).toEqual({ type: "app_upserted", app: viewerApp });
  });

  it("sends delete on lost access and upsert on gained access", () => {
    const change = {
      kind: "audience_changed" as const,
      name: "hello",
      ownerApp,
      viewerApp,
      before: facts("room-a"),
      after: facts("room-b"),
    };
    expect(appDeltaFor(change, viewer("old", ["room-a"]))).toEqual({
      type: "app_deleted",
      name: "hello",
    });
    expect(appDeltaFor(change, viewer("new", ["room-b"]))).toEqual({
      type: "app_upserted",
      app: viewerApp,
    });
    expect(appDeltaFor(change, viewer("neither"))).toBeNull();
  });

  // The list has the same rule (public-apps.test.ts). MUTANT: the owner of the
  // app gets it too, and learns who shares an OS user.
  it("tells only an office owner what a break-out from the app reaches", () => {
    const upserted = {
      kind: "upserted" as const,
      ownerApp,
      viewerApp,
      visibility: facts("room-a"),
    };
    const moved = {
      kind: "audience_changed" as const,
      name: "hello",
      ownerApp,
      viewerApp,
      before: { ...facts("room-b"), ownerUserId: "before" },
      after: facts("room-a"),
    };
    const officeOwner = { ...viewer("boss"), isOfficeOwner: true };
    recordMemberOsUser("owner", { name: "owner-os", uid: 4242 });
    try {
      expect(appDeltaFor(upserted, officeOwner)).toEqual({
        type: "app_upserted",
        app: { ...ownerApp, osUser: "own" },
      });
      for (const change of [upserted, moved]) {
        expect(appDeltaFor(change, viewer("owner"))).toEqual({
          type: "app_upserted",
          app: ownerApp,
        });
        expect(appDeltaFor(change, viewer("member", ["room-a"]))).toEqual({
          type: "app_upserted",
          app: viewerApp,
        });
      }
    } finally {
      forgetMemberOsUser("owner");
    }
  });

  it("keeps owners visible when the creator dies", () => {
    expect(
      appDeltaFor(
        {
          kind: "audience_changed",
          name: "hello",
          ownerApp,
          viewerApp,
          before: facts("room-a"),
          after: facts("room-a", false),
        },
        viewer("owner"),
      ),
    ).toBeNull();
  });
});
