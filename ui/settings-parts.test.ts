// The part lists of Settings (task 1f79f2e3): which parts each viewer gets
// for the office, a member, a room and an agent, in order. A part with nothing
// for the viewer is not listed. One rule for every type (Nil, 2026-12-22, task
// 4cbcebd8: "if sections have the same categories, then they should appear in
// the same order and relative positioning"): General, Instructions and memory,
// Looks, Access, Sign-in, then the parts only that type has. The DOM side
// (each listed part shows its fields) is in
// ui/components/UserSettingsView.drill-in.dom.test.tsx and
// ui/components/UserSettingsView.office-self.dom.test.tsx.

import { describe, expect, it } from "bun:test";
import {
  AGENT_FIELD_PART,
  MEMBER_FIELD_PART,
  OFFICE_FIELD_PART,
  ROOM_FIELD_PART,
  memberParts,
  officeParts,
  roomParts,
  type MemberPart,
} from "./settings-parts.ts";
import { AGENT_SETTINGS_SECTIONS } from "./components/EditAgentDialog.tsx";

describe("memberParts", () => {
  const cases: {
    who: string;
    v: Parameters<typeof memberParts>[0];
    parts: MemberPart[];
  }[] = [
    {
      who: "an owner on a member",
      v: {
        readsPager: true,
        viewerIsOwner: true,
        isMe: false,
        creating: false,
        targetIsOwner: false,
      },
      parts: [
        "general",
        "instructions",
        "looks",
        "access",
        "signIn",
        "rooms",
        "notifications",
        "osUser",
      ],
    },
    {
      // Task 12c796b2: an owner may have their own OS user too.
      who: "an owner on another owner",
      v: {
        readsPager: true,
        viewerIsOwner: true,
        isMe: false,
        creating: false,
        targetIsOwner: true,
      },
      parts: [
        "general",
        "instructions",
        "looks",
        "access",
        "signIn",
        "rooms",
        "notifications",
        "osUser",
      ],
    },
    {
      who: "an owner on themself",
      v: {
        readsPager: true,
        viewerIsOwner: true,
        isMe: true,
        creating: false,
        targetIsOwner: true,
      },
      parts: [
        "general",
        "instructions",
        "looks",
        "access",
        "signIn",
        "rooms",
        "notifications",
        "osUser",
      ],
    },
    {
      who: "an owner creating a member",
      v: {
        readsPager: true,
        viewerIsOwner: true,
        isMe: false,
        creating: true,
        targetIsOwner: false,
      },
      parts: ["general", "instructions", "looks", "access", "rooms"],
    },
    {
      // No rooms table (an owner reaches all) and no pins before the record.
      who: "an owner creating an owner",
      v: {
        readsPager: true,
        viewerIsOwner: true,
        isMe: false,
        creating: true,
        targetIsOwner: true,
      },
      parts: ["general", "instructions", "looks", "access"],
    },
    {
      who: "a member on themself",
      v: {
        readsPager: true,
        viewerIsOwner: false,
        isMe: true,
        creating: false,
        targetIsOwner: false,
      },
      parts: [
        "general",
        "instructions",
        "looks",
        "signIn",
        "rooms",
        "notifications",
      ],
    },
    {
      // Their permission pack has no pager area (task 04db1d0c).
      who: "a member on themself, with no right to the notification settings",
      v: {
        readsPager: false,
        viewerIsOwner: false,
        isMe: true,
        creating: false,
        targetIsOwner: false,
      },
      parts: ["general", "instructions", "looks", "signIn", "rooms"],
    },
  ];
  for (const c of cases)
    it(c.who, () => {
      expect(memberParts(c.v)).toStrictEqual(c.parts);
    });
});

describe("roomParts", () => {
  it("lists Looks only for a room with a look, and Your view only with the viewer's view row", () => {
    expect({
      room: roomParts({ hasView: true, hasLook: true }),
      noView: roomParts({ hasView: false, hasLook: true }),
      lobby: roomParts({ hasView: false, hasLook: false }),
    }).toStrictEqual({
      room: ["general", "instructions", "looks", "view"],
      noView: ["general", "instructions", "looks"],
      lobby: ["general", "instructions"],
    });
  });
});

describe("officeParts", () => {
  it("an owner has the agent switches; a member reads General and Instructions", () => {
    expect({
      owner: officeParts({ viewerIsOwner: true }),
      member: officeParts({ viewerIsOwner: false }),
    }).toStrictEqual({
      owner: ["general", "instructions", "agents"],
      member: ["general", "instructions"],
    });
  });
});

it("every type puts the parts it shares first and in one order, with none of its own between them", () => {
  const SHARED = ["general", "instructions", "looks", "access", "signIn"];
  const lists: Record<string, string[]> = {
    member: memberParts({
      readsPager: true,
      viewerIsOwner: true,
      isMe: false,
      creating: false,
      targetIsOwner: false,
    }),
    room: roomParts({ hasView: true, hasLook: true }),
    agent: [...AGENT_SETTINGS_SECTIONS],
    office: officeParts({ viewerIsOwner: true }),
  };
  for (const [type, parts] of Object.entries(lists)) {
    const shared = SHARED.filter((p) => parts.includes(p));
    expect({ type, lead: parts.slice(0, shared.length) }).toEqual({
      type,
      lead: shared,
    });
  }
});

// The part a refused save opens and the part that shows the dot both read
// these tables.
describe("the field tables", () => {
  it("each type's visual field is on Looks and its name on General; a member's sign-in email is on Sign-in", () => {
    expect({
      names: [
        OFFICE_FIELD_PART.name,
        MEMBER_FIELD_PART.name,
        ROOM_FIELD_PART.name,
        AGENT_FIELD_PART.name,
      ],
      looks: [
        MEMBER_FIELD_PART.avatar,
        ROOM_FIELD_PART.look,
        AGENT_FIELD_PART.outfit,
      ],
      language: MEMBER_FIELD_PART.language,
      email: MEMBER_FIELD_PART.email,
      folders: [ROOM_FIELD_PART.cwd, AGENT_FIELD_PART.cwd],
      agentAccess: [
        AGENT_FIELD_PART.manager,
        AGENT_FIELD_PART.access,
        AGENT_FIELD_PART.privileged,
      ],
    }).toStrictEqual({
      names: ["general", "general", "general", "general"],
      looks: ["looks", "looks", "looks"],
      language: "general",
      email: "signIn",
      folders: ["general", "general"],
      agentAccess: ["access", "access", "access"],
    });
  });

  it("every part a field maps to is a listed part, so its dot and its refused save have a row", () => {
    const listed = {
      member: new Set<string>(
        memberParts({
          readsPager: true,
          viewerIsOwner: true,
          isMe: false,
          creating: false,
          targetIsOwner: false,
        }),
      ),
      room: new Set<string>(roomParts({ hasView: true, hasLook: true })),
      agent: new Set<string>(AGENT_SETTINGS_SECTIONS),
      office: new Set<string>(officeParts({ viewerIsOwner: true })),
    };
    expect({
      member: Object.values(MEMBER_FIELD_PART).filter(
        (p) => !listed.member.has(p),
      ),
      room: Object.values(ROOM_FIELD_PART).filter((p) => !listed.room.has(p)),
      agent: Object.values(AGENT_FIELD_PART).filter(
        (p) => !listed.agent.has(p),
      ),
      office: Object.values(OFFICE_FIELD_PART).filter(
        (p) => !listed.office.has(p),
      ),
    }).toStrictEqual({ member: [], room: [], agent: [], office: [] });
  });
});
