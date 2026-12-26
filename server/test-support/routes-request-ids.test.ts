// Every id and name that a request can carry has a row that says what it
// names, for each route of the table. The walk of those rows through a real
// office is in routes-request-ids-*.test.ts, on request-id-walk.ts:
//
//   - route-request-fields.ts reads the fields of each route: the path, the
//     query names of the row, the body type.
//   - request-id-rows.ts says what each field names and gives each route a
//     request that succeeds.
//   - request-id-world.ts is the office: Bob makes the requests, Carol has an
//     item of each kind.
//
// A new route with a field that has no row turns this file red.

import { beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_ROUTES, PUBLIC_ROUTES } from "../routes/table.ts";
import {
  FIELDS,
  OWNER_ONLY,
  PATH_FIELDS,
  PUBLIC_WITH_ID,
  REQUESTS,
} from "./request-id-rows.ts";
import { State, classKey, classOf } from "./request-id-walk.ts";
import {
  readRouteFields,
  type RequestField,
  type RouteFields,
} from "./route-request-fields.ts";

let rows: RouteFields[];
beforeAll(() => {
  rows = readRouteFields().filter(({ route }) => route.auth.kind !== "public");
}, 120_000);

const place = (field: RequestField) => (field.in === "path" ? "path" : "other");
const text = (row: RouteFields) =>
  row.fields.filter((f) => f.type !== "closed");

describe("the fields of a request", () => {
  it("the fields that a row checks as the name of a file are fields of its request", () => {
    const checked = rows.flatMap((row) =>
      Object.entries(row.route.safeIds ?? {}).map(([name, field]) => ({
        at: `${row.route.opId} ${field.in} ${name}`,
        there: row.fields.some((f) => f.in === field.in && f.name === name),
      })),
    );
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.filter((one) => !one.there)).toEqual([]);
  });

  it("each has a row that says what it names", () => {
    const missing = rows.flatMap((row) =>
      text(row).flatMap((field) => {
        try {
          classOf(row.route, field);
          return [];
        } catch (error) {
          return [String(error)];
        }
      }),
    );
    expect(missing).toEqual([]);
  });

  it("a field with the name of an id is an item, or its row says why not", () => {
    const silent = rows.flatMap((row) =>
      text(row)
        .filter((field) => /(^id|Id|Ids|^ids|Prefix)(\[\])?$/.test(field.name))
        .filter((field) => {
          const found = classOf(row.route, field);
          return "plain" in found && found.plain === true;
        })
        .map((field) => `${row.route.opId} ${field.name}`),
    );
    expect(silent).toEqual([]);
  });

  it("no row is without a field, and no route name in the rows is without a route", () => {
    const used = new Set(
      rows.flatMap((row) =>
        text(row).map(
          (field) => `${place(field)} ${classKey(row.route, field)}`,
        ),
      ),
    );
    const opIds = new Set(ALL_ROUTES.map((route) => route.opId));
    expect({
      path: Object.keys(PATH_FIELDS).filter((key) => !used.has(`path ${key}`)),
      other: Object.keys(FIELDS).filter((key) => !used.has(`other ${key}`)),
      routes: [...Object.keys(REQUESTS), ...OWNER_ONLY].filter(
        (opId) => !opIds.has(opId),
      ),
    }).toEqual({ path: [], other: [], routes: [] });
  });
});

it("each test file that a row names is there", () => {
  const named = [
    ...[...Object.values(PATH_FIELDS), ...Object.values(FIELDS)].map((row) =>
      "path" in row ? row.path : "test" in row ? row.test : undefined,
    ),
    ...Object.values(REQUESTS).flatMap((row) =>
      [row, ...(row.bodies ?? []), ...(row.queries ?? [])].flatMap((one) =>
        "provenBy" in one ? Object.values(one.provenBy ?? {}) : [],
      ),
    ),
    ...Object.values(PUBLIC_WITH_ID),
  ].filter((file) => file !== undefined);
  expect(named.length).toBeGreaterThan(0);
  expect(
    named.filter((file) => !existsSync(join(import.meta.dir, file))),
  ).toEqual([]);
});

it("the public routes that take an id are the ones with a test of their own", () => {
  const withId = PUBLIC_ROUTES.filter((route) => route.path.includes("/:"));
  expect(withId.map((route) => route.opId).sort()).toEqual(
    Object.keys(PUBLIC_WITH_ID).sort(),
  );
});

// The kernel stamps files with a clock of some milliseconds, so a folder that
// changes right after it was read keeps its time stamp. A refused request that
// makes a file is that fast.
it("the walk sees a file that comes, moves or goes right after it read the folder", () => {
  const root = mkdtempSync(join(tmpdir(), "isomux-walk-state-"));
  try {
    const state = new State({ "": root }, [], "bob");
    const names = () => [...state.files().keys()].sort();
    const missed: string[] = [];
    for (let round = 0; round < 100; round++) {
      const dir = `d${round}`;
      mkdirSync(join(root, dir));
      writeFileSync(join(root, dir, "a"), "a");
      const steps: [string, () => void, string[]][] = [
        ["the first", () => {}, ["a"]],
        ["comes", () => writeFileSync(join(root, dir, "b"), "b"), ["a", "b"]],
        [
          "moves",
          () => renameSync(join(root, dir, "b"), join(root, dir, "c")),
          ["a", "c"],
        ],
        ["goes", () => rmSync(join(root, dir, "c")), ["a"]],
      ];
      for (const [step, change, want] of steps) {
        change();
        const got = names().join();
        if (got !== want.map((name) => `${dir}/${name}`).join())
          missed.push(`${dir} ${step}: ${got}`);
      }
      rmSync(join(root, dir), { recursive: true });
    }
    expect(missed).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
