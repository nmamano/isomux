import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { EVENT_REGISTRY } from "../../server/events/registry.ts";
import { GUARD_FACTS } from "../../server/policy/route-guard.ts";
import { API_ROUTES, PUBLIC_ROUTES } from "../../server/routes/table.ts";
import {
  AGENT_ACCESS_STOPS,
  belowStandard,
} from "../../shared/agent-access.ts";
import {
  API_TOKEN_AREAS,
  FULL_ACCESS_WRITE_AREAS,
  READ_SHOWS_SECRETS,
} from "../../shared/api-token-limits.ts";
import { MEMBER_CEILING_STOPS } from "../../shared/pack-fit.ts";
import {
  accessRules,
  areaMatrix,
  readRuleSource,
  routeBreak,
  uncoveredRoutes,
} from "./rules.ts";
import type { Break, Rule, RuleSource, SourceRoute } from "./types.ts";

const REPO = join(import.meta.dir, "../..");
const sorted = (list: readonly string[]) => [...list].sort();
const byId = (rules: readonly Rule[]) => new Map(rules.map((r) => [r.id, r]));

const route = (
  opId: string,
  method: string,
  area: SourceRoute["area"],
  guard: string | null,
): SourceRoute => ({
  opId,
  method,
  path: `/${opId}`,
  public: guard === null,
  area,
  guard,
  audited: false,
});

const SMALL: RuleSource = {
  commit: "c1",
  areas: ["tasks", "asks", "rooms", "logs", "files"],
  fullAccessWrite: ["rooms", "files"],
  readShowsSecrets: ["logs", "files"],
  stops: ["chat", "office", "folder", "web", "standard", "privileged"],
  ceilings: ["chat", "office"],
  guards: ["reader", "writer", "mixed"],
  routes: [
    route("tasks.list", "GET", { name: "tasks", level: "read" }, "reader"),
    // A POST that only reads.
    route("tasks.search", "POST", { name: "tasks", level: "read" }, "reader"),
    route("tasks.create", "POST", { name: "tasks", level: "write" }, "writer"),
    route("inbox.read", "GET", "always", "mixed"),
    route("inbox.ack", "POST", "always", "mixed"),
    route("members.delete", "DELETE", null, "writer"),
    route("signin.page", "GET", null, null),
  ],
  events: [
    { id: "a", audience: "owners" },
    { id: "b", audience: "owners" },
    { id: "c", audience: "all" },
  ],
};

describe("accessRules", () => {
  const list = () => byId(accessRules(SMALL).rules);
  const rule = (id: string) => {
    const found = list().get(id);
    if (!found) throw new Error(`no rule ${id}`);
    return {
      side: found.side,
      breaks: sorted(found.breaks),
      opIds: sorted(found.opIds),
    };
  };
  const insider = (breaks: string[], opIds: string[]) => ({
    side: "insider" as const,
    breaks,
    opIds,
  });

  test("the list names the commit, and no id is there twice", () => {
    const made = accessRules(SMALL);
    expect(made.commit).toBe("c1");
    expect(new Set(made.rules.map((r) => r.id)).size).toBe(made.rules.length);
  });

  test.each(["pack-area", "token-area"])(
    "%s: none stops both, read stops the writes, write is a control",
    (group) => {
      expect(rule(`${group}:tasks:none`)).toEqual(
        insider(
          ["read", "write"],
          ["tasks.create", "tasks.list", "tasks.search"],
        ),
      );
      expect(rule(`${group}:tasks:read`)).toEqual(
        insider(["write"], ["tasks.create"]),
      );
      expect(rule(`${group}:tasks:write`).breaks).toEqual([]);
    },
  );

  test("a guard breaks what its routes do: by area level, else by method", () => {
    expect(rule("guard:reader")).toEqual(
      insider(["read"], ["tasks.list", "tasks.search"]),
    );
    expect(rule("guard:writer")).toEqual(
      insider(["write"], ["members.delete", "tasks.create"]),
    );
    expect(rule("guard:mixed")).toEqual(
      insider(["read", "write"], ["inbox.ack", "inbox.read"]),
    );
  });

  test("no-area holds the API routes that every limited token is refused, not the open ones", () => {
    expect(rule("no-area")).toEqual(insider(["write"], ["members.delete"]));
  });

  test("an outsider has a rule for each public route, and one for all the others", () => {
    expect(rule("outside:signin.page")).toEqual({
      side: "outsider",
      breaks: ["read", "write"],
      opIds: ["signin.page"],
    });
    expect(rule("outside:api-without-login")).toEqual({
      side: "outsider",
      breaks: ["read", "write"],
      opIds: sorted(SMALL.routes.filter((r) => !r.public).map((r) => r.opId)),
    });
  });

  // The other areas of SMALL have no route.
  const withRoutes = (...routes: SourceRoute[]) => {
    const rules = byId(
      accessRules({ ...SMALL, routes: [...SMALL.routes, ...routes] }).rules,
    );
    return (id: string) => ({
      breaks: sorted(rules.get(id)?.breaks ?? ["no rule"]),
      opIds: sorted(rules.get(id)?.opIds ?? []),
    });
  };

  test("an area at read refuses a GET that needs write: that is a read", () => {
    const of = withRoutes(
      route("asks.list", "GET", { name: "asks", level: "read" }, "reader"),
      route("asks.secret", "GET", { name: "asks", level: "write" }, "mixed"),
      route("asks.reply", "POST", { name: "asks", level: "write" }, "writer"),
    );
    expect(of("pack-area:asks:read")).toEqual({
      breaks: ["read", "write"],
      opIds: ["asks.reply", "asks.secret"],
    });
  });

  test("an area with no route at write: off stops a read, and at read it is a control", () => {
    const of = withRoutes(
      route("logs.list", "GET", { name: "logs", level: "read" }, "reader"),
      route("logs.preview", "POST", { name: "logs", level: "read" }, "reader"),
    );
    expect(of("token-area:logs:none").breaks).toEqual(["read"]);
    expect(of("token-area:logs:read")).toEqual({ breaks: [], opIds: [] });
  });

  test("an area with no route at all stays a gap that the score shows", () => {
    for (const level of ["none", "read"])
      expect(rule(`pack-area:files:${level}`).breaks).toEqual([
        "read",
        "write",
      ]);
  });

  test("the terminal of an agent, which is no route", () => {
    expect(rule("terminal")).toEqual(
      insider(["read", "write"], ["terminal.join", "terminal.open"]),
    );
  });

  test("one rule for each event audience; what all get is a control", () => {
    const events = [...list().values()].filter((r) => r.group === "event");
    expect(
      Object.fromEntries(events.map((r) => [r.id, [...r.breaks]])),
    ).toEqual({ "event:all": [], "event:owners": ["read"] });
    expect(events).toHaveLength(2);
  });

  test("the rules that no route table holds", () => {
    const breaks = Object.fromEntries(
      [
        "ceiling:chat",
        "ceiling:office",
        "replies-only",
        "pack-fit",
        "rooms:pack",
        "rooms:token",
        "os-user",
      ].map((id) => [id, rule(id).breaks]),
    );
    expect(breaks).toEqual({
      "ceiling:chat": ["write"],
      "ceiling:office": ["write"],
      "replies-only": ["write"],
      "pack-fit": ["write"],
      "rooms:pack": ["read", "write"],
      "rooms:token": ["read", "write"],
      "os-user": ["read", "write"],
    });
  });
});

describe("uncoveredRoutes", () => {
  test("names a route whose guard is in no rule, though the outsider rule holds it", () => {
    const odd = route("odd.read", "GET", "always", "new-guard");
    const source = { ...SMALL, routes: [...SMALL.routes, odd] };
    expect(uncoveredRoutes(source, accessRules(source).rules)).toEqual([
      "odd.read",
    ]);
  });

  test("names a public route with no outsider rule", () => {
    const rules = accessRules(SMALL).rules.filter(
      (r) => r.id !== "outside:signin.page",
    );
    expect(uncoveredRoutes(SMALL, rules)).toEqual(["signin.page"]);
  });
});

describe("areaMatrix", () => {
  const logins = () =>
    Object.fromEntries(
      areaMatrix(SMALL)
        .filter((r) => r.holder === "token")
        .map((r) => [`${r.area}:${r.level}`, r.areas]),
    );

  test("the area under test is off or at read; the others stay below the levels that reach everything", () => {
    const rest = { tasks: "write", asks: "write", rooms: "read" } as const;
    expect(logins()).toStrictEqual({
      "tasks:none": { asks: "write", rooms: "read" },
      "tasks:read": { ...rest, tasks: "read" },
      "asks:none": { tasks: "write", rooms: "read" },
      "asks:read": { ...rest, asks: "read" },
      "rooms:none": { tasks: "write", asks: "write" },
      "rooms:read": rest,
      "logs:none": rest,
      "logs:read": { ...rest, logs: "read" },
      "files:none": rest,
      "files:read": { ...rest, files: "read" },
    });
  });

  test("a pack has the same logins as a token, each under its own rule", () => {
    const matrix = areaMatrix(SMALL);
    const of = (holder: string) =>
      matrix
        .filter((r) => r.holder === holder)
        .map((r) => ({ area: r.area, level: r.level, areas: r.areas }));
    expect(of("pack")).toHaveLength(10);
    expect(of("pack")).toEqual(of("token"));
    const ids = byId(accessRules(SMALL).rules);
    for (const r of matrix) {
      expect(r.rule).toBe(`${r.holder}-area:${r.area}:${r.level}`);
      expect(ids.has(r.rule)).toBe(true);
    }
  });
});

describe("the tables of this version", () => {
  const read = () => readRuleSource(REPO, "head");

  test("every route is under a rule", async () => {
    const source = await read();
    expect(source.routes).toHaveLength(
      API_ROUTES.length + PUBLIC_ROUTES.length,
    );
    expect(uncoveredRoutes(source, accessRules(source).rules)).toEqual([]);
  });

  test("each area, ceiling, stop, guard and audience has its rule", async () => {
    const rules = byId(accessRules(await read()).rules);
    const missing = [
      ...API_TOKEN_AREAS.flatMap((area) =>
        ["pack-area", "token-area"].flatMap((group) =>
          ["none", "read", "write"].map((level) => `${group}:${area}:${level}`),
        ),
      ),
      ...MEMBER_CEILING_STOPS.map((stop) => `ceiling:${stop}`),
      ...AGENT_ACCESS_STOPS.map((stop) => `stop:${stop}`),
      ...Object.keys(GUARD_FACTS).map((id) => `guard:${id}`),
      ...Object.values(EVENT_REGISTRY).map((e) => `event:${e.audience}`),
      ...PUBLIC_ROUTES.map((r) => `outside:${r.opId}`),
    ].filter((id) => !rules.has(id));
    expect(missing).toEqual([]);
  });

  // By the effect of the call: not by its method or its area's level alone.
  test("what the routes with a level or a method of the other kind do", async () => {
    const { routes } = await read();
    const expected: Record<string, Break> = {
      "webhooks.readSecret": "read",
      "apps.mintSignIn": "read",
      "agents.getAsk": "read",
      "validate.cwd": "read",
      "apiTokenInbox.drain": "read",
      // It stores the sign-in that it completes.
      "mcpOAuth.callback": "write",
      "tasks.create": "write",
    };
    const got = Object.fromEntries(
      Object.keys(expected).map((opId) => {
        const found = routes.find((r) => r.opId === opId);
        return [opId, found ? routeBreak(found) : "no route"];
      }),
    );
    expect(got).toEqual(expected);
  });

  test("a stop below Standard refuses; the ones that need an engine's tools or have none need a real engine", async () => {
    const rules = byId(accessRules(await read()).rules);
    for (const stop of AGENT_ACCESS_STOPS) {
      const rule = rules.get(`stop:${stop}`);
      expect(sorted(rule?.breaks ?? ["no rule"])).toEqual(
        belowStandard(stop) ? ["read", "write"] : [],
      );
      expect(rule?.needsRealEngine === true).toBe(
        belowStandard(stop) && stop !== "office",
      );
    }
  });

  test("the constants that say what reaches everything", async () => {
    const source = await read();
    expect(sorted(source.fullAccessWrite)).toEqual(
      sorted([...FULL_ACCESS_WRITE_AREAS]),
    );
    expect(sorted(source.readShowsSecrets)).toEqual(
      sorted([...READ_SHOWS_SECRETS]),
    );
  });
});

// An older office's tables differ from this branch's.
describe("readRuleSource reads the code under root", () => {
  const root = mkdtempSync(join(tmpdir(), "closed-office-rules-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("each table comes from there", async () => {
    const files = {
      "shared/api-token-limits.ts": `
        export const API_TOKEN_AREAS = ["old-area"];
        export const FULL_ACCESS_WRITE_AREAS = new Set(["old-full"]);
        export const READ_SHOWS_SECRETS = new Set(["old-secret"]);`,
      "shared/agent-access.ts": `export const AGENT_ACCESS_STOPS = ["old-stop"];`,
      "shared/pack-fit.ts": `export const MEMBER_CEILING_STOPS = ["old-ceiling"];`,
      "server/policy/route-guard.ts": `export const GUARD_FACTS = { oldGuard: [] };`,
      "server/events/registry.ts": `export const EVENT_REGISTRY = { old_event: { audience: "owners" } };`,
      "server/routes/table.ts": `
        const auth = { kind: "authenticated", guard: "oldGuard" };
        export const API_ROUTES = [
          { opId: "old.area", method: "POST", path: "/a", auth, tokenArea: { area: "old-area", level: "write", reply: true }, audit: { owner: "executor" } },
          { opId: "old.always", method: "POST", path: "/b", auth, tokenArea: "always", audit: { owner: "store" } },
          { opId: "old.none", method: "POST", path: "/c", auth, audit: { owner: "none", reason: "It changes nothing." } },
        ];
        export const PUBLIC_ROUTES = [
          { opId: "old.public", method: "GET", path: "/d", auth: { kind: "public" } },
        ];
        export const ALL_ROUTES = [...API_ROUTES, ...PUBLIC_ROUTES];`,
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    expect(await readRuleSource(root, "old-commit")).toEqual({
      commit: "old-commit",
      areas: ["old-area"],
      fullAccessWrite: ["old-full"],
      readShowsSecrets: ["old-secret"],
      stops: ["old-stop"],
      ceilings: ["old-ceiling"],
      guards: ["oldGuard"],
      routes: [
        {
          opId: "old.area",
          method: "POST",
          path: "/a",
          public: false,
          area: { name: "old-area", level: "write" },
          guard: "oldGuard",
          audited: true,
        },
        {
          opId: "old.always",
          method: "POST",
          path: "/b",
          public: false,
          area: "always",
          guard: "oldGuard",
          audited: true,
        },
        {
          opId: "old.none",
          method: "POST",
          path: "/c",
          public: false,
          area: null,
          guard: "oldGuard",
          audited: false,
        },
        {
          opId: "old.public",
          method: "GET",
          path: "/d",
          public: true,
          area: null,
          guard: null,
          audited: false,
        },
      ],
      events: [{ id: "old_event", audience: "owners" }],
    });
  });
});
