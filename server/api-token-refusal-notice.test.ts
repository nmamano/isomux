// Which refusal tells a token's member, and what the ask holds (task
// f02fee1f): the pure parts. The once-a-day claim is in api-tokens.test.ts,
// the office's wiring in test-support/api-token-refusal-notices.test.ts.
// Copy is never matched: a text is found by the names in it, or compared with
// another text.

import { describe, expect, it } from "bun:test";
import {
  apiTokenPageKey,
  noticeApiTokenRefusal,
  type ApiTokenRefusalNoticeDeps,
} from "./api-token-refusal-notice.ts";
import { fail, type RefusedCall } from "./routes/executor.ts";
import type { Identity } from "./identity/index.ts";
import { API_ROUTES } from "./routes/table.ts";
import { API_TOKEN_PRESETS } from "../shared/api-token-limits.ts";
import type { MemberPack } from "../shared/pack-fit.ts";
import { translatorFor } from "../shared/i18n/translate.ts";

const routeOf = (opId: string) => {
  const route = API_ROUTES.find((r) => r.opId === opId);
  if (!route) throw new Error(`no route ${opId}`);
  return route;
};

const TOKEN: Identity = {
  scope: "api",
  userId: "u-owner",
  role: "member",
  capabilities: [],
  apiTokenId: "t1",
  apiTokenLimits: API_TOKEN_PRESETS.talkToAgents,
};

const refused = (over: Partial<RefusedCall> = {}): RefusedCall => ({
  route: routeOf("agents.sendMessage"),
  identity: TOKEN,
  params: { id: "agent-1" },
  refusal: fail(403, "agent_does_not_fit", "refused"),
  ...over,
});

function rig({ due = true, language = "en" as "en" | "es" } = {}) {
  const claims: string[] = [];
  const paged: { userId: string; key: string; title: string; body: string }[] =
    [];
  const deps: ApiTokenRefusalNoticeDeps = {
    claim: (tokenId) => {
      claims.push(tokenId);
      return due ? { userId: "u-owner", name: "Phone notes" } : null;
    },
    agentName: (agentId) => (agentId === "agent-1" ? "Scribe" : null),
    pageMember: (userId, key, title, body) =>
      paged.push({ userId, key, title, body }),
    translator: (userId) =>
      translatorFor(userId === "u-owner" ? language : "en"),
  };
  return { claims, paged, deps };
}

const askFor = (call: RefusedCall, language?: "en" | "es") => {
  const r = rig({ language });
  noticeApiTokenRefusal(call, r.deps);
  expect(r.paged).toHaveLength(1);
  return r.paged[0];
};

describe("noticeApiTokenRefusal", () => {
  it("opens one ask of the token's member, under the token's key, that names the token and the agent", () => {
    const r = rig();
    noticeApiTokenRefusal(refused(), r.deps);
    expect(r.claims).toEqual(["t1"]);
    expect(r.paged).toHaveLength(1);
    const { userId, key, title, body } = r.paged[0];
    expect({ userId, key }).toEqual({
      userId: "u-owner",
      key: apiTokenPageKey("t1"),
    });
    expect(title).toContain("Phone notes");
    expect(title).toContain("Scribe");
    expect(body).not.toBe("");
  });

  it("opens none when the token told its member already", () => {
    const r = rig({ due: false });
    noticeApiTokenRefusal(refused(), r.deps);
    expect(r.claims).toEqual(["t1"]);
    expect(r.paged).toEqual([]);
  });

  // The claim is the token's one notice of the day: a refusal that is no
  // refused message must not take it.
  it.each([
    ["a stop", { route: routeOf("agents.abort") }],
    ["a queue cancel", { route: routeOf("agents.cancelQueued") }],
    [
      "a message refused for another reason",
      { refusal: fail(403, "forbidden", "refused") },
    ],
    ["a message to no agent", { refusal: fail(404, "agent_not_found") }],
    [
      "an agent's message",
      {
        identity: {
          ...TOKEN,
          scope: "agent",
          agentId: "a2",
          apiTokenId: undefined,
        },
      },
    ],
    [
      "a member's own message",
      { identity: { ...TOKEN, scope: "user", apiTokenId: undefined } },
    ],
  ] as [string, Partial<RefusedCall>][])(
    "claims and opens nothing for %s",
    (_label, over) => {
      const r = rig();
      noticeApiTokenRefusal(refused(over), r.deps);
      expect(r).toMatchObject({ claims: [], paged: [] });
      // The control: the same rig tells about a refused message.
      noticeApiTokenRefusal(refused(), r.deps);
      expect(r.paged).toHaveLength(1);
    },
  );

  it("writes in the member's language", () => {
    const [en, es] = [askFor(refused()), askFor(refused(), "es")];
    expect(es.title).not.toBe(en.title);
    expect(es.body).not.toBe(en.body);
  });

  it("offers a member whose pack caps the new token too another text than the others", () => {
    const withPack = (pack: MemberPack) =>
      askFor(
        refused({
          identity: { ...TOKEN, memberPack: { pack, rooms: ["r1"] } },
        }),
      ).body;
    const { areas } = API_TOKEN_PRESETS.talkToAgents;
    const plain = askFor(refused()).body;
    expect(withPack({ areas, agentCeiling: "office" })).not.toBe(plain);
    // A pack with a write that equals full access caps no token.
    expect(
      withPack({
        areas: { ...areas, files: "write" },
        agentCeiling: "office",
      }),
    ).toBe(plain);
  });
});
