// What a cut of rights, a new manager, a pause by company sign-in or the end by
// hand leaves of each way into the office: server/access-ends.ts, tried by
// access-ends-rig.ts. The other events: access-ends.test.ts.

import { expect, it } from "bun:test";
import { companyStanding } from "../company-sign-in/accounts.ts";
import {
  BY_CLOCK,
  accessEndsHooks,
  byOwner,
  companySession,
  members,
  promote,
  signInAhead,
  spawnFor,
  theTableIsTrue,
  type Office,
  type Trigger,
} from "./access-ends-rig.ts";
import { asAnna, ok } from "./access-makers.ts";
import { idOf, later, turnAfter } from "./company-sign-in-fixture.ts";
import { moveCode } from "./office-move-calls.ts";

accessEndsHooks();

// Each member but Morgan, in the order of their names.
async function each(o: Office, change: (name: string) => Promise<unknown>) {
  for (const { name } of members()) await change(name);
}
const access = (o: Office, name: string, body: object) =>
  byOwner(o, "PUT", `/api/users/${name}/access`, body);
const bothRooms = (o: Office) => ({ allowedRooms: [o.roomA, o.roomB] });
// Each round has an agent of its own: an event can leave the one before with
// less than it had.
const freshAgent = async (o: Office) =>
  void (o.agent = await spawnFor(o.srv, `Helper ${++o.members}`, o.anna));
const roundsWith = (ready: (o: Office) => Promise<void>) =>
  BY_CLOCK.map((round) => ({ ...round, ready }));

// The members with a company account.
const COMPANY = ["Anna", "Carla"];
const standings = () => COMPANY.map((name) => companyStanding(idOf(name)));
const DAY = 24 * 60;
const movesTheClock: (things: Parameters<Trigger["fire"]>[2]) => boolean = (
  things,
) => things.some(({ maker }) => maker.clock);

const TRIGGERS: Trigger[] = [
  {
    name: "an owner becomes a member without the room, and an owner again",
    event: "role-cut",
    undone: true,
    moveBy: moveCode,
    admit: promote,
    rounds: roundsWith(async (o) => {
      await freshAgent(o);
      const path = `/api/agents/${o.agent.id}/privileged`;
      await ok(asAnna(o, "PUT", path, { privileged: true }));
    }),
    fire: async (o, tryNow) => {
      await each(o, (name) =>
        byOwner(o, "PATCH", `/api/users/${name}`, {
          role: "member",
          allowedRooms: [o.roomB],
        }),
      );
      await tryNow("cut");
      await each(o, (name) => promote(o, name));
    },
  },
  {
    name: "a member loses a room, and gets it back",
    event: "rooms-cut",
    undone: true,
    moveBy: moveCode,
    anna: "member",
    admit: (o, name) => access(o, name, bothRooms(o)),
    rounds: roundsWith(freshAgent),
    fire: async (o, tryNow) => {
      await each(o, (name) => access(o, name, { allowedRooms: [o.roomB] }));
      await tryNow("cut");
      await each(o, (name) => access(o, name, bothRooms(o)));
    },
  },
  {
    name: "a member gets a small pack, and loses it again",
    event: "pack-cut",
    undone: true,
    moveBy: moveCode,
    anna: "member",
    admit: (o, name) => access(o, name, bothRooms(o)),
    rounds: roundsWith(freshAgent),
    fire: async (o, tryNow) => {
      const pack = { areas: { office: "read" }, agentCeiling: "chat" };
      await each(o, (name) => access(o, name, { ...bothRooms(o), pack }));
      await tryNow("cut");
      await each(o, (name) => access(o, name, { ...bothRooms(o), pack: null }));
      // The old one only chats from now on.
      await freshAgent(o);
    },
  },
  {
    name: "an agent gets a new manager, and the old one again",
    event: "new-manager",
    undone: true,
    moveBy: moveCode,
    rounds: roundsWith(freshAgent),
    fire: async (o, tryNow) => {
      const path = `/api/agents/${o.agent.id}/manager`;
      await byOwner(o, "PUT", path, { userId: idOf("Morgan") });
      await tryNow("cut");
      await byOwner(o, "PUT", path, { userId: o.anna });
    },
  },
  {
    name: "an agent is killed, and revived",
    event: "agent-killed",
    undone: true,
    moveBy: moveCode,
    rounds: roundsWith(freshAgent),
    fire: async (o, tryNow) => {
      const path = `/api/agents/${o.agent.id}`;
      await byOwner(o, "DELETE", path);
      await tryNow("cut");
      await byOwner(o, "POST", `${path}/revive`, { roomId: o.roomA });
    },
  },
  {
    name: "a hold by company sign-in, and its end",
    event: "company-hold",
    undone: true,
    moveBy: moveCode,
    company: true,
    lasts: DAY,
    rounds: [
      {
        // The codes live for some minutes, so the provider is down already when
        // they are made. Carla needs it up to sign in.
        has: (maker, kind) => !maker.clock && kind !== "company-account",
        ready: async (o) => {
          await signInAhead(o);
          o.p.faults = { down: "all" };
          await turnAfter(DAY - 2);
        },
      },
      {
        has: (maker, kind) => !!maker.clock || kind === "company-account",
        ready: signInAhead,
      },
    ],
    fire: async (o, tryNow, things) => {
      o.p.faults = { down: "all" };
      await turnAfter(movesTheClock(things) ? DAY + 1 : 3);
      expect(standings()).toEqual(["hold", "hold"]);
      await tryNow("cut");
      o.p.faults = {};
      await turnAfter(1.1);
      expect(standings()).toEqual(["open", "open"]);
    },
  },
  {
    name: "a refusal by the provider, and a new sign-in",
    event: "company-refused",
    undone: true,
    moveBy: moveCode,
    company: true,
    rounds: roundsWith(async () => {
      // The members are due for a check soon after the makers.
      await turnAfter(16);
      later(14);
    }),
    fire: async (o, tryNow, things) => {
      for (const name of COMPANY) o.p.endRefreshTokensOf(name.toLowerCase());
      await turnAfter(movesTheClock(things) ? 16 : 2);
      expect(standings()).toEqual(["refused", "refused"]);
      await tryNow("cut");
      later(1);
      o.sessions.Anna = await companySession(o, "Anna");
      await companySession(o, "Carla");
      expect(standings()).toEqual(["open", "open"]);
    },
  },
  {
    name: "each thing ends by its own button",
    event: "ended-by-hand",
    undone: false,
    moveBy: moveCode,
    rounds: roundsWith(freshAgent),
    fire: async (o, _tryNow, things) => {
      // The agent goes last: others need it for their own button.
      const own = things.filter(({ isBeyond }) => !isBeyond);
      for (const last of [false, true])
        for (const { kind, name, it } of own) {
          if ((kind === "agent-token") !== last) continue;
          if (!it.end) throw new Error(`${name} has no button here`);
          await it.end();
        }
      await freshAgent(o);
    },
  },
];

it.each(TRIGGERS.map((t) => [t.name, t] as const))(
  "%s",
  (_name, trigger) => theTableIsTrue(trigger),
  60_000,
);
