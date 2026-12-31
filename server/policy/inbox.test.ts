// token.write and token.list (task 4e85b97d): what the grid of every stop and
// fact in formal/api-tokens/conformance-relay.test.ts does not reach, namely
// the list's stops, the facts no office holds, and a failed policy core.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { AGENT_ACCESS_STOPS } from "../../shared/agent-access.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import { decide, POLICY_FACTS_INVALID, type PolicyRequest } from "./core.ts";
import {
  mayListTokenInboxes,
  mayWriteToToken,
  tokenWriteRequest,
} from "./inbox.ts";
import { takePolicyEvents } from "./policy-events.ts";

beforeAll(() => loadCedarPolicies());
afterEach(() => {
  restoreShippedCedarPolicies();
  takePolicyEvents();
});

// The most a token can give: a reply, in a room of the token.
const open = (access: (typeof AGENT_ACCESS_STOPS)[number] = "office") =>
  tokenWriteRequest(access, {
    live: true,
    sameManager: true,
    memberRoomAccess: true,
    wroteToAgent: true,
    rooms: ["r1"],
    agentRoomId: "r1",
  });

describe("an agent and the inboxes of its manager's API tokens", () => {
  test("only an agent at Office, Folder or Web lists the tokens", () => {
    expect(AGENT_ACCESS_STOPS.filter(mayListTokenInboxes)).toEqual([
      "office",
      "folder",
      "web",
    ]);
  });

  test("facts no office holds are a failure of the loader, not an answer", () => {
    const rows: [string, PolicyRequest][] = [
      [
        "a room of a token with no room limit",
        { ...open(), resource: { ...open().resource, roomLimited: false } },
      ],
      ["a write above every stop", { ...open(), principal: { stopRank: 6 } }],
      ["a write below every stop", { ...open(), principal: { stopRank: -1 } }],
      [
        "a list above every stop",
        {
          action: "token.list",
          principal: { stopRank: 6 },
          resource: {},
          context: {},
        },
      ],
    ];
    // The enabling control: the request that each row spoils is allowed.
    expect(decide(open()).allow).toBe(true);
    for (const [name, request] of rows)
      expect({ name, ...decide(request) }).toMatchObject({
        name,
        allow: false,
        code: POLICY_FACTS_INVALID,
      });
  });

  test("with no policy loaded, nobody writes and nobody lists", () => {
    const answers = () => [
      mayWriteToToken(open()),
      mayWriteToToken(open("standard")),
      mayListTokenInboxes("office"),
    ];
    expect(answers()).toEqual([true, true, true]);
    unloadCedarPoliciesForTest();
    expect(answers()).toEqual([false, false, false]);
  });
});
