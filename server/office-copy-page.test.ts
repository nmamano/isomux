// The page "Finish the copy", server side (task 63490736): who sees which row,
// and what is written to copy-setup.json. This office's side is a fake here;
// the real one: test-support/office-copy-page.test.ts.

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CopyOwner } from "../shared/office-copy.ts";
import { createCopyPage } from "./office-copy-page.ts";
import {
  COPY_SETUP_FILE,
  type CopyFolder,
  type CopySetupFile,
} from "./office-copy-pause.ts";
import type { CopyLive } from "./office-copy-rows.ts";
import { readCopySetup } from "./office-copy-setup.ts";

const morgan = { userId: "u-morgan", owner: true };
const anna = { userId: "u-anna", owner: false };
const carol = { userId: "u-carol", owner: false };
const user = (userId: string): CopyOwner => ({ kind: "user", userId });
const V = {
  office: "variable:office:OFFICE_VAR",
  morgan: "variable:u-morgan:VAR",
  anna: "variable:u-anna:VAR",
  annas2nd: "variable:u-anna:VAR2",
  carol: "variable:u-carol:VAR",
};

let root = "";
let has: { owner: CopyOwner; names: string[] }[] = [];
let folders: CopyFolder[] = [];
let lives = 0;
let folderReads = 0;
let wait: number[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "office-copy-page-"));
  has = [];
  folders = [];
  lives = folderReads = 0;
  wait = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const path = () => join(root, COPY_SETUP_FILE);
const file = () => JSON.parse(readFileSync(path(), "utf8")) as CopySetupFile;
const start = (over: Partial<CopySetupFile> = {}) =>
  writeFileSync(
    path(),
    JSON.stringify({
      version: 1,
      copiedAt: 1,
      setup: {
        ...readCopySetup({}),
        variables: [
          { owner: { kind: "office" }, names: ["OFFICE_VAR"] },
          { owner: user("u-morgan"), names: ["VAR"] },
          { owner: user("u-anna"), names: ["VAR", "VAR2"] },
          { owner: user("u-carol"), names: ["VAR"] },
        ],
        cut: ["secrets"],
        madeBy: "u-carol",
      },
      paused: {
        schedules: [],
        apps: [],
        webhooks: [],
        setAside: [
          { file: "apps/apps.json", aside: "apps/apps.json.corrupt-1" },
        ],
      },
      closed: [],
      ...over,
    } satisfies CopySetupFile),
    { mode: 0o600 },
  );
const page = () =>
  createCopyPage({
    stateRoot: root,
    live: async () => {
      lives++;
      const names = { ...readCopySetup({}), variables: has };
      await Bun.sleep(wait.shift() ?? 0);
      return {
        names,
        emptySecrets: [],
        signedIn: [],
        companySignInOn: false,
        schedules: [],
        apps: [],
        webhooks: [],
        agents: [{ id: "a1", name: "Helper", cwd: "/x/site" }],
        existingFolders: [],
        copiedMembers: [],
        userIds: ["u-morgan", "u-anna", "u-carol"],
      } satisfies CopyLive;
    },
    missingFolders: () => {
      folderReads++;
      return folders;
    },
  });
const NONE = { rows: [], members: [], setAside: [], cut: [] };

it("a member gets their own rows; an owner also the office's, a count for each other member, and the damaged and cut names", async () => {
  start();
  const p = page();
  const annas = await p.read(anna);
  expect({ ...annas, rows: annas.rows.map((r) => r.id) }).toEqual({
    ...NONE,
    rows: [V.anna, V.annas2nd],
  });
  const owners = await p.read(morgan);
  expect(owners.rows.map((r) => r.id)).toEqual([V.office, V.morgan]);
  // The member who made the code comes first.
  expect(owners.members).toEqual([
    { userId: "u-carol", left: 1 },
    { userId: "u-anna", left: 2 },
  ]);
  expect(owners.setAside).toHaveLength(1);
  expect(owners.setAside[0]).toContain("apps/apps.json");
  expect(owners.cut).toEqual(["secrets"]);
});

it("a read by one member closes what is done for everyone, for good", async () => {
  start();
  const p = page();
  has = [
    { owner: user("u-anna"), names: ["VAR"] },
    { owner: user("u-carol"), names: ["VAR"] },
  ];
  await p.read(morgan);
  has = [];
  expect((await p.read(anna)).rows.map((r) => r.id)).toEqual([V.annas2nd]);
  expect((await p.read(carol)).rows).toEqual([]);
  // And for the next start of the office.
  expect((await page().read(morgan)).members).toEqual([
    { userId: "u-anna", left: 1 },
  ]);
  expect(statSync(path()).mode & 0o777).toBe(0o600);
});

it("skip closes a row of the caller's for good, twice without an error, and no row of another's", async () => {
  start();
  const p = page();
  expect([
    await p.skip(anna, V.anna),
    await p.skip(anna, V.anna),
    await p.skip(anna, V.office),
    await p.skip(anna, V.carol),
    await p.skip(anna, "variable:u-anna:NEVER"),
    await p.skip(morgan, V.annas2nd),
    await p.skip(morgan, V.office),
  ]).toEqual([true, true, false, false, false, false, true]);
  expect((await page().read(anna)).rows.map((r) => r.id)).toEqual([V.annas2nd]);
  expect((await p.read(morgan)).rows.map((r) => r.id)).toEqual([V.morgan]);
  expect((await p.read(carol)).rows.map((r) => r.id)).toEqual([V.carol]);
  expect(file().skipped?.sort()).toEqual([V.office, V.anna].sort());
});

it("a skip while a slow read runs is not lost, and the read's own rows neither", async () => {
  start();
  const p = page();
  has = [{ owner: user("u-carol"), names: ["VAR"] }];
  wait = [40, 1];
  await Promise.all([p.read(morgan), p.skip(anna, V.anna)]);
  expect(file().closed.sort()).toEqual([V.anna, V.carol].sort());
});

it("a read with nothing new writes nothing", async () => {
  start({ folders: [] });
  const p = page();
  await p.read(anna);
  const before = statSync(path());
  await p.read(anna);
  await p.read(morgan);
  const after = statSync(path());
  expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  expect(lives).toBe(3);
});

it("an office that is no copy, or a copy with no open row, reads nothing of the office", async () => {
  const p = page();
  expect(await p.read(morgan)).toEqual(NONE);
  expect(await p.skip(morgan, V.office)).toBe(false);
  expect(existsSync(path())).toBe(false);
  expect([lives, folderReads]).toEqual([0, 0]);

  start({ closed: Object.values(V), folders: [] });
  expect((await page().read(anna)).rows).toEqual([]);
  expect(lives).toBe(0);
});

it("the missing folders are read once: one that goes later brings no row", async () => {
  start();
  folders = [{ owner: user("u-anna"), path: "/x/site", agentIds: ["a1"] }];
  const seen = async () =>
    (await page().read(anna)).rows
      .filter((r) => r.kind === "folder")
      .map((r) => r.id);
  expect(await seen()).toEqual(["folder:u-anna:/x/site"]);
  folders = [
    ...folders,
    { owner: user("u-anna"), path: "/x/later", agentIds: ["a1"] },
  ];
  expect(await seen()).toEqual(["folder:u-anna:/x/site"]);
  expect(folderReads).toBe(1);
});

it("a damaged file gives no rows and stays as it is", async () => {
  writeFileSync(path(), "{broken");
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await page().read(morgan)).toEqual(NONE);
    expect(await page().skip(morgan, V.office)).toBe(false);
  } finally {
    quiet.mockRestore();
  }
  expect(readFileSync(path(), "utf8")).toBe("{broken");
});
