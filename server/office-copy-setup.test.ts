// The names of what a copy leaves out (task 63490736): how the old office
// cuts them to one answer, and how the new office reads that answer. What it
// collects from a full office: test-support/office-copy.test.ts.

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { openCodeProfilePaths } from "./backends/opencode/profile-paths.ts";
import { STATE_ROOT } from "./config.ts";
import {
  collectCopySetup,
  COPY_SETUP_MAX_BYTES,
  readCopySetup,
  type CopySetup,
} from "./office-copy-setup.ts";
import { profileKeyForOwner } from "./opencode-profile-keys.ts";
import { writeAccount, writeGmailRoutes } from "./gmail/store.ts";
import { createSecretStore } from "./secret-store.ts";
import type { CopyOwner } from "../shared/office-copy.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "office-copy-setup-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const anna = { kind: "user", userId: "u-anna" } as const;
const EMPTY: CopySetup = {
  version: 1,
  madeBy: null,
  secrets: [],
  variables: [],
  mcpServers: [],
  providers: [],
  bots: [],
  mail: false,
  companySignIn: false,
  pagerWebhooks: [],
  apiTokens: [],
  browsers: [],
  computers: [],
  cut: [],
};
const SETUP: CopySetup = {
  ...EMPTY,
  madeBy: "u-morgan",
  secrets: [
    {
      owner: anna,
      shapes: [
        {
          name: "TOKEN",
          hosts: ["api.example.com"],
          form: { kind: "header", header: "X-Key" },
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    },
  ],
  variables: [{ owner: { kind: "office" }, names: ["VAR"] }],
  mcpServers: [
    {
      owner: anna,
      servers: [
        {
          name: "tracker",
          origin: "https://mcp.example.com",
          secret: null,
          oauth: { clientId: "c1", clientSecret: "CLIENT_SECRET" },
        },
      ],
    },
  ],
  providers: [{ owner: anna, ids: ["claude"] }],
  bots: [
    {
      userId: "u-anna",
      app: "discord",
      name: "Bot",
      routes: [{ place: "#general", agentId: "a1" }],
    },
    {
      userId: "u-anna",
      app: "gmail",
      name: "anna@example.com",
      routes: [{ place: "Primary", agentId: "a1" }],
    },
  ],
  mail: true,
  pagerWebhooks: ["u-anna"],
  apiTokens: [{ userId: "u-anna", names: ["CI"] }],
  computers: [{ userId: "u-anna", names: ["Laptop"] }],
};

it("an empty office has nothing to set again", () => {
  expect(collectCopySetup({ stateRoot: root, madeBy: null })).toEqual(EMPTY);
});

it("names each member's Gmail with its routes, and never the key", () => {
  const account = (userId: string, address?: string) =>
    writeAccount(root, userId, {
      clientId: "111-k.apps.googleusercontent.com",
      clientSecret: "GOCSPX-secret",
      keyType: "web",
      refreshToken: "1//refresh",
      connectedAt: 1,
      ...(address ? { address } : {}),
    });
  account("u-anna", "anna@example.com");
  writeGmailRoutes(root, "u-anna", [
    {
      id: "g_1",
      name: "Primary",
      agentId: "a1",
      match: { kind: "tab", tab: "primary" },
      createdAt: 1,
    },
  ]);
  account("u-ben");
  const setup = collectCopySetup({ stateRoot: root, madeBy: null });
  expect(
    setup.bots.map(({ userId, app, routes }) => [userId, app, routes]),
  ).toEqual([
    ["u-anna", "gmail", [{ place: "Primary", agentId: "a1" }]],
    ["u-ben", "gmail", []],
  ]);
  expect(setup.bots[0].name).toBe("anna@example.com");
  expect(JSON.stringify(setup)).not.toMatch(/GOCSPX|1\/\/|googleusercontent/);
  // The new office takes what the old one sends.
  expect(readCopySetup(JSON.parse(JSON.stringify(setup))).bots).toEqual(
    setup.bots,
  );
});

it("a store that cannot be read is left out, and the others are still named", () => {
  const store = createSecretStore(root);
  expect(
    store.create(anna, {
      name: "TOKEN",
      value: "a-value-1234",
      hosts: ["api.example.com"],
      form: { kind: "authorization" },
    }).ok,
  ).toBe(true);
  writeFileSync(join(root, "secrets", "office.json"), "{broken");
  mkdirSync(join(root, "mcp-servers"));
  writeFileSync(join(root, "mcp-servers", "office.json"), "{broken");
  const quiet = [
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
  ];
  try {
    const setup = collectCopySetup({ stateRoot: root, madeBy: null });
    expect(setup.secrets.map((s) => [s.owner, s.shapes.length])).toEqual([
      [anna, 1],
    ]);
    expect(setup.mcpServers).toEqual([]);
  } finally {
    for (const spy of quiet) spy.mockRestore();
  }
});

it("an OpenCode database that cannot be read does not hide the other sign-ins", () => {
  const { dataHome } = openCodeProfilePaths(profileKeyForOwner(null));
  const db = join(
    root,
    relative(STATE_ROOT, dataHome),
    "opencode/opencode-v2.db",
  );
  mkdirSync(dirname(db), { recursive: true });
  writeFileSync(db, "not a database");
  const home = join(root, "provider-homes", anna.userId, "codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "auth.json"), "{}");
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { providers } = collectCopySetup({
      stateRoot: root,
      madeBy: null,
      officeSignIns: () => ["claude"],
    });
    const ids = (owner: CopyOwner) =>
      providers.find((p) => Bun.deepEquals(p.owner, owner))?.ids ?? [];
    expect(ids(anna)).toEqual(["codex"]);
    expect(ids({ kind: "office" })).toContain("claude");
  } finally {
    quiet.mockRestore();
  }
});

it("cuts what does not fit in one answer, and says which list", () => {
  const shapes = Array.from({ length: 2_500 }, (_, i) => ({
    name: `TOKEN_${i}`,
    hosts: ["api.example.com"],
    form: { kind: "authorization" as const },
    createdAt: 1,
    updatedAt: 1,
    note: "n".repeat(400),
  }));
  createSecretStore(root).importShapes("u-anna", shapes);
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
  expect(bytes(shapes)).toBeGreaterThan(COPY_SETUP_MAX_BYTES);
  const setup = collectCopySetup({ stateRoot: root, madeBy: "u-morgan" });
  expect(bytes(setup)).toBeLessThanOrEqual(COPY_SETUP_MAX_BYTES);
  expect([setup.cut, setup.madeBy]).toEqual([["secrets"], "u-morgan"]);
});

it("reads the old office's answer back as it is", () => {
  expect(readCopySetup(JSON.parse(JSON.stringify(SETUP)))).toEqual(SETUP);
});

it.each([
  ["null", null],
  ["a text", "x"],
  ["a list", []],
  ["{}", {}],
])("reads %s as nothing to set again", (_name, raw) => {
  expect(readCopySetup(raw)).toEqual(EMPTY);
});

it("leaves out each part that has another shape, and keeps the rest", () => {
  const read = readCopySetup({
    ...SETUP,
    madeBy: 7,
    // An id names a file of the new office's stores.
    secrets: [
      { ...SETUP.secrets[0], owner: { kind: "user", userId: "../../x" } },
      ...SETUP.secrets,
    ],
    variables: "no list",
    mcpServers: [{ owner: anna, servers: [{ name: "x", origin: 5 }] }],
    bots: [{ userId: "../x", app: "discord", name: "B", routes: [] }, null],
    mail: "yes",
    cut: [1, "secrets"],
  });
  expect(read.madeBy).toBeNull();
  expect(read.secrets).toEqual(SETUP.secrets);
  expect(read.variables).toEqual([]);
  expect(read.mcpServers.flatMap((m) => m.servers)).toEqual([]);
  expect(read.bots).toEqual([]);
  expect(read.mail).toBe(false);
  expect(read.cut).toEqual(["secrets"]);
  expect(read.providers).toEqual(SETUP.providers);
});

it("never passes on a value, or the path of an address, that an answer holds", () => {
  const read = readCopySetup({
    ...SETUP,
    secrets: [
      {
        owner: anna,
        shapes: [{ ...SETUP.secrets[0].shapes[0], value: "PLANTED" }],
      },
    ],
    mcpServers: [
      {
        owner: anna,
        servers: [
          {
            name: "tracker",
            origin: "https://mcp.example.com/PLANTED?key=PLANTED",
            secret: null,
          },
        ],
      },
    ],
  });
  expect(JSON.stringify(read)).not.toContain("PLANTED");
  // The condition: the secret itself was read.
  expect(read.secrets[0].shapes.map((s) => s.name)).toEqual(["TOKEN"]);
});
