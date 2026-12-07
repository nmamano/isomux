// mayCancelAnyQueued: whether a caller may take back ANY item of an agent's
// queue, not only the ones it sent (queue cancel, server/routes/handlers/
// conversation.ts). It stays a TS handler check until row 8 of
// internal-docs/policy-core-design.md moves (task 00d83732, slice 6), and must
// answer as the queueCancelAny guard did before the switch, frozen in
// server/test-support/guards-frozen.ts.

import { expect, test } from "bun:test";
import { mayCancelAnyQueued, type GuardDeps } from "./guards.ts";
import { type Identity } from "./index.ts";
import { queueCancelAny } from "../test-support/guards-frozen.ts";
import {
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";
import { identityFromSession } from "./session.ts";

const IDENTITIES: [string, Identity][] = [
  ["user owner", identityFromSession({ userId: "u-owner", role: "owner" })],
  ["user member", identityFromSession({ userId: "u-member", role: "member" })],
  ...[false, true].map((privileged): [string, Identity] => [
    `agent privileged=${privileged}`,
    {
      scope: "agent",
      userId: "u-member",
      agentId: "a1",
      role: "member",
      capabilities: agentCapabilities(privileged),
      agentAccess: privileged ? "privileged" : "standard",
    } as Identity,
  ]),
  [
    "cron-run",
    {
      scope: "cron-run",
      userId: "u-member",
      cronjobId: "c1",
      runId: "r1",
      role: "member",
      capabilities: runCapabilities(),
    },
  ],
  [
    "app with no owner agent",
    {
      scope: "app",
      userId: "u-member",
      appName: "app1",
      role: "member",
      capabilities: appCapabilities(null),
    },
  ],
  ...[false, true].map((privileged): [string, Identity] => [
    `app with an owner agent privileged=${privileged}`,
    {
      scope: "app",
      userId: "u-member",
      appName: "app1",
      role: "member",
      ownerAgentId: "a9",
      capabilities: appCapabilities(privileged),
    },
  ]),
  [
    "api member",
    {
      scope: "api",
      userId: "u-member",
      role: "member",
      capabilities: apiCapabilities(),
      apiTokenId: "t1",
      apiTokenName: "token",
    },
  ],
];

// a2 is in a room the caller reaches, a3 in one it does not; a4 is gone.
const AGENT_ROOM: Readonly<Record<string, string>> = { a2: "rA", a3: "rB" };

// Only the lookups the frozen guard makes; any other lookup fails the case.
const DEPS = new Proxy({} as GuardDeps, {
  get(_target, name) {
    if (name === "roomIdForAgent")
      return (agentId: string) => AGENT_ROOM[agentId] ?? null;
    if (name === "hasRoomAccess")
      return (_identity: Identity, roomId: string) => roomId === "rA";
    throw new Error(`unexpected lookup ${String(name)}`);
  },
});

test("mayCancelAnyQueued gives the frozen queueCancelAny answer for every caller and agent, with and without agent:converse", () => {
  const wrong: string[] = [];
  let allowed = 0;
  let denied = 0;
  // Each caller also with agent:converse added: a cron run or an app with no
  // agent holds none, so only that case shows their own refusals.
  for (const [who, identity] of IDENTITIES)
    for (const caller of [
      identity,
      {
        ...identity,
        capabilities: identity.capabilities.filter(
          (cap) => cap !== "agent:converse",
        ),
      },
      {
        ...identity,
        capabilities: [
          ...new Set([...identity.capabilities, "agent:converse" as const]),
        ],
      },
    ])
      for (const agentId of ["a2", "a3", "a4", ""]) {
        const want = queueCancelAny({
          identity: caller,
          params: { id: agentId },
          deps: DEPS,
        }).ok;
        const got = mayCancelAnyQueued(caller, agentId, DEPS);
        if (got) allowed += 1;
        else denied += 1;
        if (got !== want)
          wrong.push(
            `want ${want}: ${who} caps=${caller.capabilities.length} ${agentId}`,
          );
      }
  // Enabling condition: both answers occur.
  expect(allowed).toBeGreaterThan(0);
  expect(denied).toBeGreaterThan(0);
  expect(wrong).toEqual([]);
});
