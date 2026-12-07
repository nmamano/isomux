// The conformance block of Authority.tla against the code it copies. A
// capability, stop, area or pack preset that changes in TypeScript fails
// here until the spec decides about it. The guards themselves are not
// compared: formal/authority/README.md says how they are kept honest.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ACCESS_STOPS, grantAt } from "../../shared/agent-access.ts";
import {
  API_TOKEN_AREAS,
  FULL_ACCESS_WRITE_AREAS,
  REPLIES_ONLY_READ_AREAS,
} from "../../shared/api-token-limits.ts";
import {
  MEMBER_CEILING_STOPS,
  MEMBER_PACK_PRESETS,
} from "../../shared/pack-fit.ts";
import { ALL_ROUTES } from "../../server/routes/table.ts";
import {
  parseConformanceBlock,
  str,
  stringMap,
  stringSet,
  strings,
  type TlaValue,
} from "../tla-literal.ts";
import {
  userCapabilities,
  apiCapabilities,
  agentCapabilities,
  runCapabilities,
  appCapabilities,
} from "../../server/policy/capabilities.ts";

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();

const spec = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "Authority.tla"), "utf8"),
);
const def = (name: string): TlaValue => {
  const v = spec.get(name);
  if (!v)
    throw new Error(`Authority.tla has no ${name} in its conformance block`);
  return v;
};

// Each definition of the block and the check that compares it. A definition
// the block gains without a check here fails the first case.
const CAP_SETS: Record<string, readonly string[]> = {
  USER_CAPS: userCapabilities(),
  AGENT_CAPS: agentCapabilities(false),
  PRIVILEGED_CAPS: agentCapabilities(true),
  RUN_CAPS: runCapabilities(),
  APP_CAPS: appCapabilities(null),
  API_CAPS: apiCapabilities(),
};

// The never list has no list of its own in the code (slice 23 of task
// 00d83732: rules/capability.cedar). What the code shows of it is the
// composition: for each owner flag, an app's set is its owner agent's set
// without the list, plus the app's own set; and the app's own set holds none
// of it. A name on the list that no agent holds (secret:show) changes no set;
// the capability.hold properties cover it.
function neverListMismatches(never: readonly string[]): string[] {
  const own = appCapabilities(null);
  const wrong = own
    .filter((c) => never.includes(c))
    .map((c) => `the app's own set holds ${c}`);
  for (const privileged of [false, true]) {
    const want = [
      ...new Set([
        ...agentCapabilities(privileged).filter((c) => !never.includes(c)),
        ...own,
      ]),
    ].sort();
    const got = [...appCapabilities(privileged)].sort();
    if (JSON.stringify(got) !== JSON.stringify(want))
      wrong.push(
        `owner privileged=${privileged}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`,
      );
  }
  return wrong;
}
const CHECKED = [
  "AGENT_ACCESS_STOPS",
  "MEMBER_CEILING_STOPS",
  "API_TOKEN_AREAS",
  "FULL_ACCESS_WRITE_AREAS",
  "REPLIES_ONLY_READ_AREAS",
  "OFFICE_GRANT_AREAS",
  "PACK_READ_ONLY_AREAS",
  "PACK_READ_ONLY_CEILING",
  "PACK_WORK_AREAS",
  "PACK_WORK_CEILING",
  ...Object.keys(CAP_SETS),
  "APP_NEVER_INHERITED",
  "CAP_CLASS",
];

describe("Authority.tla conformance block", () => {
  it("holds exactly the definitions this test compares", () => {
    expect(sorted(spec.keys())).toEqual(sorted(CHECKED));
  });

  it("has the access stops in the code's order", () => {
    expect(strings(def("AGENT_ACCESS_STOPS"), "AGENT_ACCESS_STOPS")).toEqual([
      ...AGENT_ACCESS_STOPS,
    ]);
    expect(def("AGENT_ACCESS_STOPS").kind).toBe("seq");
  });

  it("has the member ceilings, token areas, full-access write areas and replies-only read areas", () => {
    expect(
      stringSet(def("MEMBER_CEILING_STOPS"), "MEMBER_CEILING_STOPS"),
    ).toEqual(sorted(MEMBER_CEILING_STOPS));
    expect(stringSet(def("API_TOKEN_AREAS"), "API_TOKEN_AREAS")).toEqual(
      sorted(API_TOKEN_AREAS),
    );
    expect(
      stringSet(def("FULL_ACCESS_WRITE_AREAS"), "FULL_ACCESS_WRITE_AREAS"),
    ).toEqual(sorted(FULL_ACCESS_WRITE_AREAS));
    expect(
      stringSet(def("REPLIES_ONLY_READ_AREAS"), "REPLIES_ONLY_READ_AREAS"),
    ).toEqual(sorted(REPLIES_ONLY_READ_AREAS));
  });

  it("has the one fixed office grant of every stop that has a grant", () => {
    const office = stringMap(def("OFFICE_GRANT_AREAS"), "OFFICE_GRANT_AREAS");
    const granted = AGENT_ACCESS_STOPS.filter((stop) => grantAt(stop).pack);
    // The spec's single grant stands for each stop below Standard but chat.
    expect(granted).toEqual(["office", "folder", "web"]);
    for (const stop of granted)
      expect({ stop, areas: grantAt(stop).pack?.areas ?? null }).toEqual({
        stop,
        areas: office,
      });
    expect(grantAt("office").pack?.rooms).toBeUndefined();
  });

  it("has the member pack presets, areas and ceilings", () => {
    expect(Object.keys(MEMBER_PACK_PRESETS).sort()).toEqual([
      "readOnly",
      "workWithAgents",
    ]);
    expect(
      stringMap(def("PACK_READ_ONLY_AREAS"), "PACK_READ_ONLY_AREAS"),
    ).toEqual({ ...MEMBER_PACK_PRESETS.readOnly.areas } as Record<
      string,
      string
    >);
    expect(str(def("PACK_READ_ONLY_CEILING"), "PACK_READ_ONLY_CEILING")).toBe(
      MEMBER_PACK_PRESETS.readOnly.agentCeiling,
    );
    expect(stringMap(def("PACK_WORK_AREAS"), "PACK_WORK_AREAS")).toEqual({
      ...MEMBER_PACK_PRESETS.workWithAgents.areas,
    } as Record<string, string>);
    expect(str(def("PACK_WORK_CEILING"), "PACK_WORK_CEILING")).toBe(
      MEMBER_PACK_PRESETS.workWithAgents.agentCeiling,
    );
  });

  for (const [name, set] of Object.entries(CAP_SETS))
    it(`has the capability set ${name}`, () => {
      expect({ name, caps: stringSet(def(name), name) }).toEqual({
        name,
        caps: sorted(set),
      });
    });

  it("has the never list an app's set is built with", () => {
    expect(
      neverListMismatches(stringSet(def("APP_NEVER_INHERITED"), "NEVER")),
    ).toEqual([]);
  });

  it("gives every capability in a set or a route exactly one class, and no other key", () => {
    const routeCaps = ALL_ROUTES.flatMap((route) =>
      route.auth.kind === "capability"
        ? ([] as string[]).concat(route.auth.requiredCapability)
        : [],
    );
    // The route table does name capabilities: an empty list would make the
    // route half of this check vacuous.
    expect(routeCaps.length).toBeGreaterThan(0);
    const known = sorted([
      ...Object.values(CAP_SETS).flat(),
      ...stringSet(def("APP_NEVER_INHERITED"), "NEVER"),
      ...routeCaps,
    ]);
    const classes = stringMap(def("CAP_CLASS"), "CAP_CLASS");
    expect(sorted(Object.keys(classes))).toEqual(known);
    for (const [capability, cls] of Object.entries(classes))
      expect({ capability, cls: /^[A-Za-z]+$/.test(cls) }).toEqual({
        capability,
        cls: true,
      });
  });
});
