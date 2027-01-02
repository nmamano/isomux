// What the connect form of Gmail decides (task 1afcdfba): the kind of key, the
// file from Google, the room and the engine of a new agent, the note that
// outlives the trip to Google, and the last step with each way it can fail.
// The form itself is in GmailSection.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { GMAIL_ROUTES_MAX } from "../../shared/gmail.ts";
import type { GmailMatch, GmailRoute } from "../../shared/gmail.ts";
import type { ProviderAccountWire, RoomWire } from "../../shared/types.ts";
import type { GmailChoice, SaveCalls } from "./gmail-setup.ts";

// sessionStorage, as a browser tab has it. Put back when the file ends: a
// DOM file later in the same process registers its own window over it.
const store = new Map<string, string>();
let full = false;
const host = globalThis as { sessionStorage?: unknown };
const had = Object.getOwnPropertyDescriptor(host, "sessionStorage");
Object.defineProperty(host, "sessionStorage", {
  configurable: true,
  writable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error("QuotaExceededError");
      store.set(key, value);
    },
    removeItem: (key: string) => void store.delete(key),
  },
});
afterAll(() => {
  if (had) Object.defineProperty(host, "sessionStorage", had);
  else delete host.sessionStorage;
});

const {
  KEY_FILE_MAX_BYTES,
  NEW_AGENT_NAMES_MAX,
  clearGmailNote,
  engineForNewAgent,
  freeFrontDesk,
  googleKeyUrl,
  keyTypeFor,
  newestRouteAgent,
  readKeyFile,
  roomForNewAgent,
  routeConflict,
  saveGmailChoice,
  splitSender,
  takeGmailNote,
  writeGmailNote,
} = await import("./gmail-setup.ts");

const HTTPS = "https://office.example.com/api/gmail/callback";
const LOCAL = "http://localhost:4000/api/gmail/callback";
const ID = "111-k.apps.googleusercontent.com";
const SECRET = "GOCSPX-abcdefghijk";

describe("the key", () => {
  it("is a web key where Google can send the browser back to this page, else a Desktop key", () => {
    for (const [redirectUri, page, want] of [
      [HTTPS, "https://office.example.com", "web"],
      [LOCAL, "http://localhost:4000", "web"],
      // localhost is the member's own computer, not the office.
      [LOCAL, "http://name:4000", "desktop"],
      [LOCAL, "http://127.0.0.1:4000", "desktop"],
      [LOCAL, "http://localhost:5000", "desktop"],
      [null, "http://name:4000", "desktop"],
    ] as const)
      expect([redirectUri, page, keyTypeFor(redirectUri, page)]).toEqual([
        redirectUri,
        page,
        want,
      ]);
  });

  it("is made on Google's own page, which gets its kind", () => {
    for (const keyType of ["web", "desktop"] as const) {
      const url = new URL(googleKeyUrl(keyType));
      expect([
        url.origin,
        url.searchParams.get("clientType"),
        url.searchParams.get("isAgent"),
      ]).toEqual(["https://console.cloud.google.com", keyType, "true"]);
    }
  });

  const file = (kind: string, over: Record<string, unknown> = {}) =>
    JSON.stringify({
      [kind]: {
        client_id: ID,
        project_id: "p",
        client_secret: SECRET,
        ...over,
      },
    });
  const web = { keyType: "web", redirectUri: HTTPS } as const;
  const desktop = { keyType: "desktop", redirectUri: null } as const;

  it("is read from Google's file, also from one that lists no return address", () => {
    for (const [text, want] of [
      [file("web", { redirect_uris: ["https://other.example/x", HTTPS] }), web],
      [file("web"), web],
      // A Desktop key names an address that is never ours.
      [file("installed", { redirect_uris: ["http://localhost"] }), desktop],
    ] as const)
      expect(readKeyFile(text, want)).toEqual({
        ok: true,
        key: { clientId: ID, clientSecret: SECRET, keyType: want.keyType },
      });
  });

  it("is refused from a file that cannot connect this office, with the reason", () => {
    for (const [text, want, error] of [
      [file("web", { note: "x".repeat(KEY_FILE_MAX_BYTES) }), web, "too_large"],
      ["", web, "not_a_key"],
      ["{", web, "not_a_key"],
      ["null", web, "not_a_key"],
      ["[]", web, "not_a_key"],
      ['{"web":null}', web, "not_a_key"],
      [file("service_account"), web, "not_a_key"],
      [file("web", { client_secret: undefined }), web, "not_a_key"],
      [file("web", { client_id: 7 }), web, "not_a_key"],
      [file("installed"), web, "wrong_type"],
      [file("web"), desktop, "wrong_type"],
      [
        file("web", { redirect_uris: [`${HTTPS}/`, "https://x.example"] }),
        web,
        "return_address",
      ],
    ] as const)
      expect([text.slice(0, 80), readKeyFile(text, want)]).toEqual([
        text.slice(0, 80),
        { ok: false, error },
      ]);
  });
});

describe("the new agent", () => {
  const room = (id: string, over: Partial<RoomWire> = {}) =>
    ({ id, name: id, ...over }) as RoomWire;

  it("goes to the room that the fewest members can open, the first of those, never the lobby", () => {
    const rooms = [
      room("lobby", { type: "lobby" }),
      room("a"),
      room("b"),
      room("c"),
    ];
    const pick = (readers: Record<string, string[]>, of = rooms) =>
      roomForNewAgent(of, readers);
    expect(pick({ lobby: ["u1"], a: ["u1", "u2"], b: ["u1"], c: ["u1"] })).toBe(
      "b",
    );
    expect(
      pick({ lobby: [], a: ["u1", "u2"], b: ["u2", "u1"], c: ["u1", "u2"] }),
    ).toBe("a");
    // The server did not say who can open a and b.
    expect(pick({ c: ["u1", "u2", "u3"] })).toBe("c");
    expect(pick({ lobby: ["u1"] }, [rooms[0]])).toBeNull();
    expect(pick({}, [])).toBeNull();
  });

  const wire = (
    provider: "claude" | "codex",
    over: Partial<ProviderAccountWire> = {},
  ): ProviderAccountWire => ({
    provider,
    scope: "office",
    accountStatus: "connected",
    loginStatus: "idle",
    canBrowserLogin: true,
    effective: true,
    ...over,
  });
  const out = { accountStatus: "not_connected" } as const;

  it("runs on Claude, else on Codex, where the sign-in in use works", () => {
    const both = [wire("codex"), wire("claude")];
    expect(engineForNewAgent(both, {})).toBe("claude");
    expect(engineForNewAgent([wire("claude", out), wire("codex")], {})).toBe(
      "codex",
    );
    expect(engineForNewAgent(both, { claude: "needs_linux" })).toBe("codex");
    // A key or a cloud is a sign-in too.
    for (const key of [
      { apiKey: true },
      { apiKeySource: "office_secret" },
      { cloud: { provider: "bedrock" } },
    ])
      expect([
        key,
        engineForNewAgent(
          [
            wire("claude", {
              ...out,
              ...(key as Partial<ProviderAccountWire>),
            }),
            wire("codex", out),
          ],
          {},
        ),
      ]).toEqual([key, "claude"]);
    // The office's works, but this member's agents use their own, which ended.
    expect(
      engineForNewAgent(
        [
          wire("claude", { effective: undefined }),
          wire("claude", { ...out, scope: "personal" }),
          wire("codex", out),
        ],
        {},
      ),
    ).toBeNull();
  });

  it("has no engine only when the accounts say so", () => {
    const none = [wire("claude", out), wire("codex", out)];
    expect(engineForNewAgent(none, {})).toBeNull();
    for (const accounts of [
      [],
      [wire("claude", { ...out, effective: undefined }), wire("codex", out)],
      [wire("claude", { accountStatus: "unavailable" }), wire("codex", out)],
    ])
      expect(engineForNewAgent(accounts, {})).toBeUndefined();
  });

  it("sits at the first free front desk of its room, and at none when they are taken", () => {
    const at = (roomId: string, ...desks: number[]) =>
      desks.map((desk) => ({ roomId, desk }));
    expect(freeFrontDesk([], "a")).toBe(0);
    expect(freeFrontDesk([...at("a", 0, 1, 3, 9), ...at("b", 2)], "a")).toBe(2);
    expect(freeFrontDesk(at("a", 0, 1, 2, 3, 4, 5, 6, 7), "a")).toBeNull();
  });
});

describe("a new route", () => {
  const route = (id: string, over: Partial<GmailRoute> = {}): GmailRoute => ({
    id,
    name: id,
    agentId: `agent of ${id}`,
    match: { kind: "sender", value: `${id}.example` },
    createdAt: 1,
    ...over,
  });

  it("starts on the agent of the newest route", () => {
    expect(newestRouteAgent([])).toBeNull();
    expect(
      newestRouteAgent([
        route("a", { createdAt: 5 }),
        route("b", { createdAt: 9 }),
        route("c", { createdAt: 7 }),
      ]),
    ).toBe("agent of b");
  });

  it("is refused when another route takes the same emails, or when there are too many", () => {
    const a = route("a");
    const full = Array.from({ length: GMAIL_ROUTES_MAX }, (_, i) =>
      route(`r${i}`),
    );
    const other: GmailMatch = { kind: "tab", tab: "primary" };
    expect(routeConflict(a.match, [a])).toBe("taken");
    expect(routeConflict(other, [a])).toBeNull();
    expect(routeConflict(other, full)).toBe("full");
    // A change adds none, and a route does not stand in its own way.
    expect(routeConflict(other, full, "r0")).toBeNull();
    expect(routeConflict(full[0].match, full, "r0")).toBeNull();
    expect(routeConflict(full[1].match, full, "r0")).toBe("taken");
  });
});

describe("the note", () => {
  const CHOICE: GmailChoice = {
    emails: "primary_updates",
    agent: { kind: "new", roomId: "r1", engine: "codex" },
    replies: "ask",
  };
  const AGENT: GmailChoice = {
    emails: "chosen",
    agent: { kind: "agent", agentId: "a1" },
    replies: "read",
  };
  beforeEach(() => {
    store.clear();
    full = false;
  });

  it("gives the member the whole choice back, once", () => {
    for (const choice of [
      CHOICE,
      { ...CHOICE, replies: "draft" },
      AGENT,
      { replies: "ask" },
      { replies: "draft" },
    ] as const) {
      writeGmailNote("u1", choice);
      expect(takeGmailNote("u1")).toEqual(choice);
      expect(takeGmailNote("u1")).toBeNull();
    }
  });

  // A tab can leave for Google before an update of the office and come back
  // after it. Nobody asked for the permission to send then.
  it("from before agents could answer reads as read only, and so does a word that is none", () => {
    for (const replies of [undefined, "always"]) {
      writeGmailNote("u1", { ...CHOICE, replies } as unknown as GmailChoice);
      expect([replies, takeGmailNote("u1")]).toEqual([
        replies,
        { ...CHOICE, replies: "read" },
      ]);
    }
  });

  it("from before there were drafts reads as the permission to send, and a mode that is none as no note", () => {
    writeGmailNote("u1", "replies" as unknown as GmailChoice);
    expect(takeGmailNote("u1")).toEqual({ replies: "ask" });
    writeGmailNote("u1", { replies: "read" } as unknown as GmailChoice);
    expect(takeGmailNote("u1")).toBeNull();
  });

  // The tab outlives a sign-out.
  it("is not for another member, who ends it", () => {
    writeGmailNote("u1", CHOICE);
    expect(takeGmailNote("u2")).toBeNull();
    expect(takeGmailNote("u1")).toBeNull();
  });

  it("goes stale after 15 minutes, and stands a clock that stepped back", () => {
    writeGmailNote("u1", CHOICE);
    expect(takeGmailNote("u1", Date.now() + 16 * 60_000)).toBeNull();
    for (const at of [14 * 60_000, -30_000]) {
      writeGmailNote("u1", CHOICE);
      expect([at, takeGmailNote("u1", Date.now() + at)]).toEqual([at, CHOICE]);
    }
  });

  it("is gone after a sign-in that carries no choice", () => {
    writeGmailNote("u1", CHOICE);
    clearGmailNote();
    expect(takeGmailNote("u1")).toBeNull();
  });

  it("is none when a part of it is not a choice", () => {
    writeGmailNote("u1", CHOICE);
    const [[key, good]] = [...store];
    for (const [from, to] of [
      ['"primary_updates"', '"everything"'],
      ['"codex"', '"opencode"'],
      ['"new"', '"old"'],
      ['"r1"', "7"],
      ["{", "["],
    ]) {
      // The replacement is in the note, else this proves nothing.
      expect([from, good.includes(from)]).toEqual([from, true]);
      store.set(key, good.replace(from, to));
      expect([to, takeGmailNote("u1")]).toEqual([to, null]);
    }
  });

  it("is missing, and nothing throws, with no storage", () => {
    full = true;
    writeGmailNote("u1", CHOICE);
    expect(takeGmailNote("u1")).toBeNull();
  });
});

describe("the last step", () => {
  const PRIMARY = {
    name: "Primary",
    match: { kind: "tab", tab: "primary" } as GmailMatch,
  };
  const UPDATES = {
    name: "Updates",
    match: { kind: "tab", tab: "updates" } as GmailMatch,
  };
  const NEW = { kind: "new", roomId: "r1", engine: "claude" } as const;

  // The calls as the office saw them. `taken`: how many names it refuses.
  function office(over: Partial<SaveCalls> = {}, taken = 0) {
    const seen: string[] = [];
    const calls: SaveCalls = {
      makeAgent: async (name, pick) => {
        seen.push(`agent ${name} in ${pick.roomId} on ${pick.engine}`);
        return seen.length <= taken ? "name_taken" : { id: "a9" };
      },
      makeRoute: async (route) => {
        seen.push(`route ${route.name} to ${route.agentId}`);
        return { id: `id of ${route.name}` };
      },
      ...over,
    };
    return { seen, calls };
  }
  const broken = async () => {
    throw new Error("502");
  };

  it("makes the agent, then each route to it", async () => {
    const { seen, calls } = office();
    expect(
      await saveGmailChoice(
        { agent: NEW, routes: [PRIMARY, UPDATES], names: [] },
        calls,
      ),
    ).toEqual({ agentId: "a9", missing: [], routeId: "id of Updates" });
    expect(seen).toEqual([
      "agent Mail in r1 on claude",
      "route Primary to a9",
      "route Updates to a9",
    ]);
  });

  it("makes no agent when the member picked one", async () => {
    const { seen, calls } = office();
    expect(
      await saveGmailChoice(
        {
          agent: { kind: "agent", agentId: "a1" },
          routes: [PRIMARY],
          names: [],
        },
        calls,
      ),
    ).toEqual({ agentId: "a1", missing: [], routeId: "id of Primary" });
    expect(seen).toEqual(["route Primary to a1"]);
  });

  it("takes the next free name, past those the member sees and those the office refuses", async () => {
    const { seen, calls } = office({}, 2);
    const names = ["mail", "Mail 3", "Mailer"];
    const saved = await saveGmailChoice(
      { agent: NEW, routes: [], names },
      calls,
    );
    expect(saved.agentId).toBe("a9");
    expect(seen.map((s) => s.split(" in ")[0])).toEqual([
      "agent Mail 2",
      "agent Mail 4",
      "agent Mail 5",
    ]);
  });

  it("gives up on names after some", async () => {
    const { seen, calls } = office({}, Infinity);
    expect(
      await saveGmailChoice(
        { agent: NEW, routes: [PRIMARY], names: [] },
        calls,
      ),
    ).toEqual({ agentId: null, missing: [PRIMARY] });
    expect(seen.length).toBe(NEW_AGENT_NAMES_MAX);
  });

  // The answer can be lost after the office made the agent.
  it("asks for the agent once when that fails, and makes no route", async () => {
    let asked = 0;
    const { seen, calls } = office({
      makeAgent: () => {
        asked++;
        return broken();
      },
    });
    expect(
      await saveGmailChoice(
        { agent: NEW, routes: [PRIMARY, UPDATES], names: [] },
        calls,
      ),
    ).toEqual({ agentId: null, missing: [PRIMARY, UPDATES] });
    expect([asked, seen]).toEqual([1, []]);
  });

  it("stops at the route that fails, and names it with those after it; the agent is there", async () => {
    for (const [fails, missing] of [
      ["Primary", [PRIMARY, UPDATES]],
      ["Updates", [UPDATES]],
    ] as const) {
      const asked: string[] = [];
      const { calls } = office({
        makeRoute: async ({ name }) => {
          asked.push(name);
          if (name === fails) await broken();
          return { id: name };
        },
      });
      expect(
        await saveGmailChoice(
          { agent: NEW, routes: [PRIMARY, UPDATES], names: [] },
          calls,
        ),
      ).toMatchObject({ agentId: "a9", missing: [...missing] });
      expect([fails, asked.at(-1)]).toEqual([fails, fails]);
    }
  });

  it("stops at a route that Google's permission is missing for, and says that this is why", async () => {
    const { calls } = office({ makeRoute: async () => "no_permission" });
    const saved = await saveGmailChoice(
      { agent: NEW, routes: [PRIMARY, UPDATES], names: [] },
      calls,
    );
    expect(saved).toEqual({
      agentId: "a9",
      missing: [PRIMARY, UPDATES],
      noPermission: true,
    });
  });
});

it("the sender of a log row: the address is the last one in <>, which the name cannot forge", () => {
  expect(splitSender("Ana Shop <ana@shop.example>")).toEqual({
    name: "Ana Shop",
    address: "ana@shop.example",
  });
  expect(splitSender("Bank <help@bank.example> <x@evil.example>")).toEqual({
    name: "Bank <help@bank.example>",
    address: "x@evil.example",
  });
  for (const alone of ["ana@shop.example", "<ana@shop.example>"])
    expect([alone, splitSender(alone).address]).toEqual([
      alone,
      "ana@shop.example",
    ]);
});
