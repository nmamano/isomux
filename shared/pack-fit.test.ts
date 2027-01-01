// A stored access level of a member (storedPackNow): which stored lists the
// change of Read only and Work with agents reaches. The files that store one
// are in server/test-support/member-level-chats.test.ts and
// server/test-support/company-sign-in-access.test.ts.

import { describe, expect, it } from "bun:test";
import {
  MEMBER_PACK_PRESETS,
  storedPackNow,
  type MemberPack,
} from "./pack-fit.ts";

// The two levels as the versions before packVersion 2 stored them, written
// out: the lists on the disks of offices, whatever the presets are now.
const OLD_READ: MemberPack = {
  areas: {
    office: "read",
    rooms: "read",
    agents: "read",
    agentManagement: "read",
    tasks: "read",
    asks: "write",
    membersChat: "read",
    directMessages: "read",
    memory: "read",
    skills: "read",
    schedules: "read",
    apps: "read",
    webhooks: "read",
    pager: "read",
    voice: "read",
  },
  agentCeiling: "chat",
};
const OLD_WORK: MemberPack = {
  areas: {
    ...OLD_READ.areas,
    agents: "write",
    agentManagement: "write",
    tasks: "write",
  },
  agentCeiling: "office",
};
const withChats = (pack: MemberPack): MemberPack => ({
  ...pack,
  areas: { ...pack.areas, logs: "read" },
});

describe("a stored access level", () => {
  it("from before version 2 that is an old level reads as that level now, with the chats and nothing else new, whatever its key order", () => {
    expect(MEMBER_PACK_PRESETS).toEqual({
      readOnly: withChats(OLD_READ),
      workWithAgents: withChats(OLD_WORK),
    });
    for (const old of [OLD_READ, OLD_WORK]) {
      const turned: MemberPack = {
        agentCeiling: old.agentCeiling,
        areas: Object.fromEntries(Object.entries(old.areas).reverse()),
      };
      for (const stored of [old, turned])
        // Only a number from 2 up is a mark.
        for (const version of [undefined, null, 1, "2", true, {}])
          expect({ version, pack: storedPackNow(stored, version) }).toEqual({
            version,
            pack: withChats(old),
          });
    }
  });

  it("with a mark stays as it is, also with the mark of a later version", () => {
    for (const old of [OLD_READ, OLD_WORK])
      for (const version of [2, 3])
        expect(storedPackNow(old, version)).toEqual(old);
  });

  it("that is any other list stays as it is", () => {
    const { voice: _voice, ...fewer } = OLD_WORK.areas;
    const others: MemberPack[] = [
      withChats(OLD_READ),
      withChats(OLD_WORK),
      { ...OLD_READ, agentCeiling: "office" },
      { ...OLD_READ, areas: { ...OLD_READ.areas, asks: "read" } },
      { ...OLD_WORK, areas: fewer },
      { ...OLD_WORK, areas: { ...OLD_WORK.areas, files: "read" } },
      { ...OLD_WORK, areas: { ...OLD_WORK.areas, tasks: "read" } },
      { ...OLD_WORK, agentCeiling: "chat" },
      { ...OLD_WORK, agentCeiling: "web" },
    ];
    for (const pack of others) {
      const before = structuredClone(pack);
      expect(storedPackNow(pack, undefined)).toEqual(before);
    }
  });
});
