// The TZ an agent process gets (task 2f7ee072): timeZoneForUserId picks the
// zone, and buildEnvForUserId puts it into every spawn env. Order: the
// member's TZ variable, the member's browser zone, the office TZ variable,
// the zone of the oldest office owner whose browser reported one, else none
// (the server's own TZ stays). Each layer below has a zone only it supplies.

import { afterEach, describe, expect, it } from "bun:test";
import { dirname } from "path";
import {
  buildEnvForUserId,
  environmentSourceRevisionForUserId,
  timeZoneForUserId,
} from "./env-loader.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  noteUserTimeZone,
  restoreUserRecord,
} from "./users.ts";
import {
  managedOfficeEnvPath,
  managedUserEnvPath,
  writeManagedOfficeEnv,
  writeManagedUserEnv,
} from "./user-env.ts";
import { removeStateDir } from "./test-support/temp-state.ts";
import type { UserRecord } from "../shared/types.ts";

const MEMBER_VARIABLE = "Asia/Tokyo";
const MEMBER_BROWSER = "America/Los_Angeles";
const OFFICE_VARIABLE = "Europe/Paris";
const OWNER_BROWSER = "Australia/Sydney";
const YOUNGER_OWNER_BROWSER = "America/Sao_Paulo";
const SERVER_ZONE = "Asia/Kolkata";

const made: string[] = [];
afterEach(() => {
  for (const id of made.splice(0)) deleteUserById(id);
  removeStateDir(dirname(managedOfficeEnvPath()));
  removeStateDir(dirname(managedUserEnvPath("any")));
});

// A user with an exact createdAt and browser zone, through the store's own
// restore path (the zone field is the one the browser report writes).
function user(
  name: string,
  role: "owner" | "member",
  createdAt: number,
  timeZone?: string,
): UserRecord {
  const claimed = claimUser(name, { role });
  deleteUserById(claimed.id);
  const record: UserRecord = {
    ...claimed,
    createdAt,
    ...(timeZone ? { timeZone } : {}),
  };
  const restored = restoreUserRecord(record);
  if (!restored.ok) throw new Error(`restore ${name}: ${restored.error}`);
  made.push(record.id);
  expect(getUserById(record.id)?.timeZone).toBe(timeZone);
  return record;
}

// Runs with the server's own TZ set, as the test preload and a real boot do.
function withServerZone(run: () => void): void {
  const saved = process.env.TZ;
  process.env.TZ = SERVER_ZONE;
  try {
    run();
  } finally {
    process.env.TZ = saved;
  }
}

// The zone both functions give for `userId`: they must agree.
function zoneFor(userId: string | null): string | null {
  const zone = timeZoneForUserId(userId);
  const env = buildEnvForUserId(userId);
  expect(env?.TZ ?? process.env.TZ).toBe(zone ?? SERVER_ZONE);
  return zone;
}

describe("timeZoneForUserId and the spawn env", () => {
  it("takes each layer in order, from the member's variable down to the oldest owner's browser", () => {
    withServerZone(() => {
      // The oldest owner never reported a zone; the next one did, and a
      // younger one too.
      user("Tz Oldest Owner", "owner", 1_000);
      user("Tz Owner", "owner", 2_000, OWNER_BROWSER);
      user("Tz Younger Owner", "owner", 3_000, YOUNGER_OWNER_BROWSER);
      const member = user("Tz Member", "member", 4_000, MEMBER_BROWSER);
      const silent = user("Tz Silent Member", "member", 5_000);
      writeManagedOfficeEnv({ TZ: OFFICE_VARIABLE });
      writeManagedUserEnv(member.id, { TZ: MEMBER_VARIABLE });

      expect(zoneFor(member.id)).toBe(MEMBER_VARIABLE);

      writeManagedUserEnv(member.id, {});
      expect(zoneFor(member.id)).toBe(MEMBER_BROWSER);
      // A member who never reported a zone gets the office variable.
      expect(zoneFor(silent.id)).toBe(OFFICE_VARIABLE);
      // So does an unowned context.
      expect(zoneFor(null)).toBe(OFFICE_VARIABLE);

      writeManagedOfficeEnv({});
      expect(zoneFor(member.id)).toBe(MEMBER_BROWSER);
      // The oldest owner WITH a zone, not the oldest owner and not the newest.
      expect(zoneFor(silent.id)).toBe(OWNER_BROWSER);
      expect(zoneFor(null)).toBe(OWNER_BROWSER);
    });
  });

  it("leaves the server's own TZ when no layer knows a zone", () => {
    withServerZone(() => {
      user("Tz Lone Owner", "owner", 1_000);
      const member = user("Tz Lone Member", "member", 2_000);
      expect(zoneFor(member.id)).toBeNull();
      expect(zoneFor(null)).toBeNull();
    });
  });

  it("does not take a member's browser zone for an owner fallback", () => {
    withServerZone(() => {
      user("Tz Zoneless Owner", "owner", 1_000);
      // Only a member reported a zone: another member does not get it.
      user("Tz Zoned Member", "member", 500, MEMBER_BROWSER);
      const other = user("Tz Other Member", "member", 2_000);
      expect(zoneFor(other.id)).toBeNull();
    });
  });

  it("gives an env with TZ when a zone is known and no variable is managed", () => {
    withServerZone(() => {
      const member = user("Tz Bare Member", "member", 1_000, MEMBER_BROWSER);
      const env = buildEnvForUserId(member.id);
      expect(env).toBeDefined();
      expect(env!.TZ).toBe(MEMBER_BROWSER);
      // The rest of the server's env is still there.
      expect(env!.PATH).toBe(process.env.PATH);
    });
  });
});

// OpenCode runs one server per member profile and gives it a new launch env
// only when this revision changes (backends/opencode/supervisor.ts
// updateLaunchEnvironment); its own date line comes from that server's TZ.
// A zone the env did not have at the server's start must change the revision.
describe("the environment revision follows the zone", () => {
  it("changes when the member's zone changes, and when an unzoned member's owner zone changes", () => {
    withServerZone(() => {
      const owner = user("Tz Rev Owner", "owner", 1_000);
      const member = user("Tz Rev Member", "member", 2_000, MEMBER_BROWSER);
      const silent = user("Tz Rev Silent", "member", 3_000);
      const before = environmentSourceRevisionForUserId(member.id);
      expect(environmentSourceRevisionForUserId(member.id)).toBe(before);
      expect(noteUserTimeZone(member.id, "America/New_York")).not.toBeNull();
      const after = environmentSourceRevisionForUserId(member.id);
      expect(after).not.toBe(before);
      // Back to the first zone: the first revision again.
      expect(noteUserTimeZone(member.id, MEMBER_BROWSER)).not.toBeNull();
      expect(environmentSourceRevisionForUserId(member.id)).toBe(before);

      const silentBefore = environmentSourceRevisionForUserId(silent.id);
      expect(noteUserTimeZone(owner.id, OWNER_BROWSER)).not.toBeNull();
      expect(timeZoneForUserId(silent.id)).toBe(OWNER_BROWSER);
      expect(environmentSourceRevisionForUserId(silent.id)).not.toBe(
        silentBefore,
      );
    });
  });
});
