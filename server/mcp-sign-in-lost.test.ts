// The Inbox card for lost sign-ins to MCP servers (task f4c08421): who gets
// it, what it lists, when it opens again and when it closes. The real ask
// store and office pager; the sign-in states, the members and the agents'
// asks are the test's. A restart is a new instance on the saved records and
// the same ask store. The office around it (the OAuth client, the wire, the
// file) is in test-support/mcp-sign-in-lost.test.ts.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createAskStore, ringsNobody } from "./asks.ts";
import type { OAuthSignInState } from "./mcp-oauth-tokens.ts";
import {
  createMcpSignInLost,
  MCP_SIGN_IN_CARD_KEY,
  MCP_SIGN_IN_OFFICE,
  type McpRegistration,
} from "./mcp-sign-in-lost.ts";
import { officePager } from "./office-managers.ts";

let quiet: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

// A registration as the tests write it: "ana:mail" or "office:wiki".
const registration = (id: string): McpRegistration => {
  const [who, name] = id.split(":");
  return {
    scope:
      who === "office" ? { kind: "office" } : { kind: "user", userId: who },
    name,
  };
};
const idOf = ({ scope, name }: McpRegistration) =>
  `${scope.kind === "office" ? "office" : scope.userId}:${name}`;

type Server =
  // What mcpServerSignIn answers; "unreadable" throws.
  OAuthSignInState | "no-oauth" | "unreadable";

function fixture() {
  const s = {
    users: [
      { id: "olga", role: "owner" },
      { id: "omar", role: "owner" },
      { id: "ana", role: "member" },
      { id: "ben", role: "member" },
    ],
    servers: new Map<string, Server>(),
    marked: new Set<string>(),
    agentAsks: [] as { id: string; userId: string }[],
    saved: "[]",
    failSave: false,
    // The members whose card cannot be saved now.
    failRaise: new Set<string>(),
    asksUnreadable: false,
  };
  // What each member's browser got, in order: the servers of the card at the
  // moment the ask store told it, "closed" at the end.
  const pushed: string[] = [];
  let lost: ReturnType<typeof createMcpSignInLost>;
  const listed = (userId: string) =>
    lost
      .serversOf(userId)
      .map(({ name, scope }) => `${scope}:${name}`)
      .join(" ");
  const store = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
    onChange: ({ kind, entry }) =>
      pushed.push(
        `${entry.memberUserId} ${kind === "removed" ? "closed" : listed(entry.memberUserId!)}`,
      ),
  });
  const pager = officePager(store, MCP_SIGN_IN_OFFICE, { ring: false });
  const start = () =>
    createMcpSignInLost({
      marked: () => [...s.marked].map(registration),
      signIn: (scope, name) => {
        const state = s.servers.get(idOf({ scope, name }));
        if (state === "unreadable") throw new Error("not JSON");
        if (state === undefined) return null;
        return { oauth: state === "no-oauth" ? null : state };
      },
      users: () => s.users,
      signInAsks: () =>
        s.agentAsks.map(({ id, userId }) => ({ ...registration(id), userId })),
      pager: {
        raise: (userId, ...rest) =>
          s.asksUnreadable || s.failRaise.has(userId)
            ? false
            : pager.raise(userId, ...rest),
        close: (userId, key) => {
          if (!s.asksUnreadable) pager.close(userId, key);
        },
        isOpen: (userId, key) => {
          if (s.asksUnreadable) throw new Error("the asks cannot be read");
          return pager.isOpen(userId, key);
        },
      },
      text: (_userId, servers) => [servers.map((x) => x.name).join("+"), ""],
      load: () => JSON.parse(s.saved),
      save: (records) => {
        if (s.failSave) throw new Error("disk full");
        s.saved = JSON.stringify(records);
      },
    });
  lost = start();
  const set = (id: string, state: Server | null, marked = false) => {
    if (state === null) s.servers.delete(id);
    else s.servers.set(id, state);
    if (marked) s.marked.add(id);
    else s.marked.delete(id);
  };
  return {
    s,
    store,
    pushed,
    set,
    check: () => lost.check(),
    // The refresh of each is refused, and the office checks once.
    lose(...ids: string[]) {
      for (const id of ids) set(id, "needed", true);
      lost.check();
    },
    signIn(...ids: string[]) {
      for (const id of ids) set(id, "good");
      lost.check();
    },
    // The marks are in memory only: after the boot no refresh has answered.
    restart() {
      for (const id of s.marked) s.servers.set(id, "unknown");
      s.marked.clear();
      lost = start();
    },
    // The open cards: each member's text, and the servers behind its buttons.
    cards: () =>
      Object.fromEntries(
        store
          .listAll()
          .map((e) => [
            e.memberUserId,
            `${e.prompt} = ${listed(e.memberUserId!)}`,
          ]),
      ),
    raises: (userId: string) =>
      store.listAll().find((e) => e.memberUserId === userId)?.page
        ?.raiseCount ?? 1,
    dismiss(userId: string) {
      const card = store.listAll().find((e) => e.memberUserId === userId)!;
      store.remove(card.id, { outcome: "dismissed", byUserId: userId });
    },
  };
}

describe("the card", () => {
  it("is one quiet card per member, which follows the servers they lose and get back", () => {
    const f = fixture();
    f.lose("ana:mail", "ana:notes");
    expect(f.cards()).toEqual({
      ana: "mail+notes = personal:mail personal:notes",
    });
    const [card] = f.store.listAll();
    expect(ringsNobody(card)).toBe(true);
    expect(card.page!.key).toBe(MCP_SIGN_IN_CARD_KEY);

    f.lose("ana:drive");
    f.signIn("ana:mail");
    expect(f.cards()).toEqual({
      ana: "notes+drive = personal:notes personal:drive",
    });
    // The same card all the time.
    expect(f.store.listAll().map((e) => e.id)).toEqual([card.id]);
    f.signIn("ana:notes", "ana:drive");
    expect(f.cards()).toEqual({});

    // Each push had the servers of that moment behind its buttons: nothing
    // sends the card again.
    expect(f.pushed).toEqual([
      "ana personal:mail personal:notes",
      "ana personal:mail personal:notes personal:drive",
      "ana personal:notes personal:drive",
      "ana closed",
    ]);

    // Lost again after a new sign-in: told again.
    f.lose("ana:mail");
    expect(f.cards()).toEqual({ ana: "mail = personal:mail" });
  });

  it("goes to each owner for an office server, and names a server of the same name apart", () => {
    const f = fixture();
    f.lose("olga:wiki", "office:wiki");
    expect(f.cards()).toEqual({
      olga: "wiki+wiki = personal:wiki office:wiki",
      omar: "wiki = office:wiki",
    });
    // Omar is no owner any more, and Ana was none at the loss.
    f.s.users[1].role = "member";
    f.s.users[2].role = "owner";
    f.check();
    expect(Object.keys(f.cards())).toEqual(["olga"]);
    f.s.users[0].role = "member";
    f.check();
    expect(f.cards()).toEqual({ olga: "wiki = personal:wiki" });
  });

  it("waits for an owner when the office has none", () => {
    const f = fixture();
    const owners = f.s.users.splice(0, 2);
    f.lose("office:wiki");
    expect(f.cards()).toEqual({});
    f.s.users.push(...owners);
    f.check();
    expect(Object.keys(f.cards()).sort()).toEqual(["olga", "omar"]);
  });

  it("says nothing of a server that is not marked: never signed in, not checked yet, or good", () => {
    const f = fixture();
    f.set("ana:fresh", "needed");
    f.set("ana:slow", "unknown");
    f.set("ana:fine", "good");
    f.lose("ana:mail");
    expect(f.cards()).toEqual({ ana: "mail = personal:mail" });
  });
});

describe("a loss is told once", () => {
  it("a check with no change writes nothing, also after a restart", () => {
    const f = fixture();
    f.lose("ana:mail");
    f.check();
    f.restart();
    // Before the first refresh answers, and after it is refused again.
    f.check();
    f.lose("ana:mail");
    expect(f.cards()).toEqual({ ana: "mail = personal:mail" });
    expect(f.raises("ana")).toBe(1);
    expect(f.pushed).toEqual(["ana personal:mail"]);
  });

  it("a dismissed card stays dismissed over a restart, and a new loss lists only itself", () => {
    const f = fixture();
    f.lose("ana:mail", "office:wiki");
    f.dismiss("ana");
    f.dismiss("olga");
    f.check();
    f.restart();
    f.check();
    f.lose("ana:mail", "office:wiki");
    expect(Object.keys(f.cards())).toEqual(["omar"]);

    f.lose("ana:notes", "office:docs");
    expect(f.cards()).toEqual({
      ana: "notes = personal:notes",
      olga: "docs = office:docs",
      omar: "wiki+docs = office:wiki office:docs",
    });
    // The dismissed server comes back: the card of the other one stays.
    f.signIn("ana:mail");
    expect(f.cards().ana).toBe("notes = personal:notes");
    expect(f.raises("ana")).toBe(1);
  });
});

describe("the end of a loss without a new sign-in", () => {
  const ends: [string, (f: ReturnType<typeof fixture>) => void][] = [
    ["removed", (f) => f.set("ana:mail", null)],
    ["without OAuth", (f) => f.set("ana:mail", "no-oauth")],
    ["at another URL", (f) => f.set("ana:mail", "needed")],
  ];
  it.each(ends)("a server that is %s leaves the card", (_, end) => {
    const f = fixture();
    f.lose("ana:mail", "ana:notes");
    end(f);
    f.check();
    expect(f.cards()).toEqual({ ana: "notes = personal:notes" });
    // Its next loss is a new one.
    f.dismiss("ana");
    f.lose("ana:mail");
    expect(f.cards()).toEqual({ ana: "mail = personal:mail" });
  });

  it("a member who left keeps no record", () => {
    const f = fixture();
    f.lose("ana:mail", "ben:mail");
    f.s.users.splice(2, 1);
    f.check();
    expect(JSON.parse(f.s.saved).map(idOf)).toEqual(["ben:mail"]);
  });

  it("a file that cannot be read changes nothing for its servers, and holds up no other", () => {
    const f = fixture();
    f.lose("ana:mail");
    f.set("ana:mail", "unreadable");
    f.lose("ben:notes");
    expect(f.cards()).toEqual({
      ana: "mail = personal:mail",
      ben: "notes = personal:notes",
    });
    f.lose("ana:mail");
    expect(f.raises("ana")).toBe(1);
  });
});

describe("an agent's sign-in ask", () => {
  it("open at the loss: its member gets no card, not even when the ask goes", () => {
    const f = fixture();
    f.s.agentAsks = [
      { id: "ana:mail", userId: "ana" },
      { id: "office:wiki", userId: "olga" },
    ];
    f.lose("ana:mail", "ana:notes", "office:wiki");
    expect(f.cards()).toEqual({
      ana: "notes = personal:notes",
      omar: "wiki = office:wiki",
    });
    f.s.agentAsks = [];
    f.check();
    f.restart();
    f.lose("ana:mail", "ana:notes", "office:wiki");
    expect(f.cards()).toEqual({
      ana: "notes = personal:notes",
      omar: "wiki = office:wiki",
    });
  });

  it("opened later: takes its server off that member's card", () => {
    const f = fixture();
    f.lose("ana:mail", "ana:notes", "office:wiki");
    f.s.agentAsks = [
      { id: "ana:mail", userId: "ana" },
      { id: "office:wiki", userId: "olga" },
    ];
    f.check();
    expect(f.cards()).toEqual({
      ana: "notes = personal:notes",
      omar: "wiki = office:wiki",
    });
    f.s.agentAsks = [];
    f.check();
    expect(f.cards()).toEqual({
      ana: "notes = personal:notes",
      omar: "wiki = office:wiki",
    });
  });

  it("counts only for the same server and the same member", () => {
    const f = fixture();
    f.s.agentAsks = [
      // An owner holds the ask for Ana's server: Ana was not told.
      { id: "ana:mail", userId: "olga" },
      // The office's server of the same name, and Ben's.
      { id: "office:mail", userId: "ana" },
      { id: "ben:mail", userId: "ana" },
      { id: "ana:other", userId: "ana" },
    ];
    f.lose("ana:mail");
    expect(f.cards()).toEqual({ ana: "mail = personal:mail" });
  });
});

describe("when something cannot be read or saved", () => {
  it("a card that was not saved is tried again, and one owner's failure holds up no other", () => {
    const f = fixture();
    f.s.failRaise = new Set(["ana", "omar"]);
    f.lose("ana:mail", "office:wiki");
    expect(f.cards()).toEqual({ olga: "wiki = office:wiki" });
    f.s.failRaise.clear();
    f.check();
    expect(f.cards()).toMatchObject({
      ana: "mail = personal:mail",
      olga: "wiki = office:wiki",
    });
    expect(f.raises("olga")).toBe(1);
  });

  it("a card whose shorter list was not saved gets its text at the next check, once", () => {
    const f = fixture();
    f.lose("ana:mail", "ana:notes");
    f.s.failRaise = new Set(["ana"]);
    f.signIn("ana:mail");
    f.s.failRaise.clear();
    f.check();
    expect(f.cards()).toEqual({ ana: "notes = personal:notes" });
    const raises = f.raises("ana");
    f.check();
    expect(f.raises("ana")).toBe(raises);
  });

  it("asks that cannot be read are not a dismissed card", () => {
    const f = fixture();
    f.lose("ana:mail");
    f.s.asksUnreadable = true;
    f.lose("ana:notes");
    f.s.asksUnreadable = false;
    f.check();
    expect(f.cards()).toEqual({
      ana: "mail+notes = personal:mail personal:notes",
    });
  });

  it("records that cannot be saved bring no second card, and leave none open for good", () => {
    const f = fixture();
    f.s.failSave = true;
    f.lose("ana:mail", "ben:mail");
    f.dismiss("ana");
    f.check();
    expect(Object.keys(f.cards())).toEqual(["ben"]);
    // The next process has no record of Ben's card, and the sign-in is good.
    f.restart();
    f.signIn("ben:mail");
    expect(f.cards()).toEqual({});
  });
});
