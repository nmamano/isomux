// noteUserTimeZone (task 2f7ee072): the store keeps the last valid zone a
// member's browser reported, on disk, and reports only a change.

import { afterEach, describe, expect, it } from "bun:test";
import {
  _testResetUsers,
  claimUser,
  deleteUserById,
  getUserById,
  noteUserTimeZone,
} from "./users.ts";

const made: string[] = [];
afterEach(() => {
  for (const id of made.splice(0)) deleteUserById(id);
});

function member(name: string): string {
  const id = claimUser(name).id;
  made.push(id);
  expect(getUserById(id)?.timeZone).toBeUndefined();
  return id;
}

describe("noteUserTimeZone", () => {
  it("stores a valid zone and returns the new record; the zone survives a reload", () => {
    const id = member("Zone Noter");
    const record = noteUserTimeZone(id, "America/Los_Angeles");
    expect(record?.id).toBe(id);
    expect(record?.timeZone).toBe("America/Los_Angeles");
    _testResetUsers();
    expect(getUserById(id)?.timeZone).toBe("America/Los_Angeles");
  });

  it("returns null and keeps the record when the zone is the stored one", () => {
    const id = member("Zone Repeater");
    expect(noteUserTimeZone(id, "Europe/Berlin")).not.toBeNull();
    expect(noteUserTimeZone(id, "Europe/Berlin")).toBeNull();
    expect(noteUserTimeZone(id, " Europe/Berlin ")).toBeNull();
    expect(getUserById(id)?.timeZone).toBe("Europe/Berlin");
  });

  it("moves to a new zone when the member travels", () => {
    const id = member("Zone Traveller");
    noteUserTimeZone(id, "America/Los_Angeles");
    expect(noteUserTimeZone(id, "America/New_York")?.timeZone).toBe(
      "America/New_York",
    );
    expect(getUserById(id)?.timeZone).toBe("America/New_York");
  });

  it("ignores an invalid or unknown zone, and keeps the last valid one", () => {
    const id = member("Zone Keeper");
    noteUserTimeZone(id, "America/Los_Angeles");
    for (const bad of ["Etc/Unknown", "Mars/Base", "", undefined, null, 7]) {
      expect(noteUserTimeZone(id, bad)).toBeNull();
      expect(getUserById(id)?.timeZone).toBe("America/Los_Angeles");
    }
  });

  it("returns null for a user that does not exist", () => {
    expect(noteUserTimeZone("nobody00", "America/Los_Angeles")).toBeNull();
  });
});
