// The rows of the page "Finish the copy" (task 63490736): what each kind of
// thing needs to be open, done or gone. Where this office's side comes from:
// test-support/office-copy-page.test.ts.

import { describe, expect, it } from "bun:test";
import type { CopyOwner } from "../shared/office-copy.ts";
import type { CopySetupFile } from "./office-copy-pause.ts";
import { copyRows, type CopyLive } from "./office-copy-rows.ts";
import { readCopySetup, type CopySetup } from "./office-copy-setup.ts";

const OFFICE: CopyOwner = { kind: "office" };
const ANNA: CopyOwner = { kind: "user", userId: "u-anna" };
const NOTHING = readCopySetup({});
const shape = (name: string) => ({
  name,
  hosts: ["api.example.com"],
  form: { kind: "authorization" as const },
  createdAt: 1,
  updatedAt: 1,
});
const discord = (name: string) => ({
  userId: "u-anna",
  app: "discord" as const,
  name,
  routes: [],
});
const TRACKER = {
  name: "tracker",
  origin: "https://mcp.example.com",
  secret: "TOKEN",
  note: "the issues",
  oauth: { clientId: "c1", clientSecret: "CLIENT_SECRET" },
};

const FILE: CopySetupFile = {
  version: 1,
  copiedAt: 1,
  setup: {
    ...NOTHING,
    secrets: [
      { owner: OFFICE, shapes: [shape("TOKEN")] },
      { owner: ANNA, shapes: [shape("TOKEN")] },
    ],
    variables: [{ owner: ANNA, names: ["VAR"] }],
    mcpServers: [{ owner: ANNA, servers: [TRACKER] }],
    providers: [
      { owner: OFFICE, ids: ["claude"] },
      { owner: ANNA, ids: ["claude"] },
    ],
    bots: [
      {
        ...discord("Bot"),
        routes: [
          { place: "#general", agentId: "a1" },
          { place: "#old", agentId: "a-gone" },
        ],
      },
      { ...discord("office (@office_bot)"), app: "telegram" },
      { ...discord("+1555"), app: "whatsapp" },
      { ...discord("anna@example.com"), app: "gmail" },
    ],
    mail: true,
    companySignIn: true,
    pagerWebhooks: ["u-anna"],
    apiTokens: [{ userId: "u-anna", names: ["CI", "Phone"] }],
    browsers: [{ userId: "u-anna", names: ["Chrome"] }],
    computers: [{ userId: "u-anna", names: ["Laptop"] }],
  },
  paused: {
    schedules: [{ id: "s1", name: "Report" }],
    apps: [{ name: "hello", createdAt: 5 }],
    webhooks: [{ id: "w1", name: "builds" }],
    setAside: [],
  },
  closed: [],
  folders: [{ owner: ANNA, path: "/home/x/site", agentIds: ["a1", "a2"] }],
};

// A copy as it starts: nothing entered yet, and the work is here, off.
const START: CopyLive = {
  names: {
    ...NOTHING,
    secrets: FILE.setup.secrets,
  },
  emptySecrets: [
    { owner: OFFICE, name: "TOKEN" },
    { owner: ANNA, name: "TOKEN" },
  ],
  signedIn: [],
  companySignInOn: false,
  schedules: [{ id: "s1", userId: "u-anna", on: false }],
  apps: [{ id: "hello", userId: "u-anna", on: false, createdAt: 5 }],
  webhooks: [{ id: "w1", userId: "u-anna", on: false }],
  agents: [
    { id: "a1", name: "Helper", cwd: "/home/x/site" },
    { id: "a2", name: "Other", cwd: "/home/x/site" },
  ],
  existingFolders: [],
  copiedMembers: ["u-anna"],
  userIds: ["u-morgan", "u-anna"],
};
const ALL = [
  "secret:office:TOKEN",
  "secret:u-anna:TOKEN",
  "variable:u-anna:VAR",
  "mcp-server:u-anna:tracker",
  "provider:office:claude",
  "provider:u-anna:claude",
  "mail:office:",
  "company-sign-in:office:",
  "discord-bot:u-anna:Bot",
  "telegram-bot:u-anna:office (@office_bot)",
  "whatsapp:u-anna:+1555",
  "gmail:u-anna:anna@example.com",
  "pager-webhook:u-anna:",
  "api-token:u-anna:",
  "browser:u-anna:",
  "computer:u-anna:",
  "schedule:s1",
  "app:hello",
  "webhook:w1",
  "folder:u-anna:/home/x/site",
  "os-user:office:u-anna",
];

const ids = (file: CopySetupFile, live: CopyLive) => {
  const { open, done } = copyRows(file, live);
  return { open: open.map((r) => r.id), done };
};
const named = (over: Partial<CopySetup>): Partial<CopyLive> => ({
  names: { ...START.names, ...over },
});

it("a new copy asks for each thing, in a fixed order", () => {
  expect(ids(FILE, START)).toEqual({ open: ALL, done: [] });
});

it("a row says what its control needs", () => {
  const { open } = copyRows(FILE, START);
  const row = (id: string) => open.find((r) => r.id === id);
  expect(row("mcp-server:u-anna:tracker")).toMatchObject({
    owner: ANNA,
    mcp: TRACKER,
  });
  // An agent that is not here has only its id.
  expect(row("discord-bot:u-anna:Bot")).toMatchObject({
    name: "Bot",
    routes: [
      { place: "#general", agent: "Helper" },
      { place: "#old", agent: "a-gone" },
    ],
  });
  expect(row("api-token:u-anna:")).toMatchObject({ names: ["CI", "Phone"] });
  expect(row("schedule:s1")).toMatchObject({
    owner: ANNA,
    name: "Report",
    target: "s1",
  });
  expect(row("app:hello")).toMatchObject({ name: "hello", target: "hello" });
  expect(row("folder:u-anna:/home/x/site")).toMatchObject({
    name: "/home/x/site",
    names: ["Helper", "Other"],
  });
  expect(row("os-user:office:u-anna")).toMatchObject({
    owner: OFFICE,
    name: "u-anna",
  });
});

// FILE has no mark: a copy made before there was one.
it("an app's row says that it was public, and ends as any app's when the app runs", () => {
  const file: CopySetupFile = {
    ...FILE,
    paused: {
      ...FILE.paused,
      apps: [
        { name: "hello", createdAt: 5 },
        { name: "shop", createdAt: 6, public: true },
      ],
    },
  };
  const [hello] = START.apps;
  const shop = { ...hello, id: "shop", createdAt: 6 };
  const { open } = copyRows(file, { ...START, apps: [hello, shop] });
  expect(
    open
      .filter((r) => r.kind === "app")
      .map((r) => [r.target, r.wasPublic === true]),
  ).toEqual([
    ["hello", false],
    ["shop", true],
  ]);
  const runs = { ...START, apps: [hello, { ...shop, on: true }] };
  expect(ids(file, runs)).toEqual({ open: ALL, done: ["app:shop"] });
});

// [what happened, the row it ends, this office after it]
const ENDS: [string, string, Partial<CopyLive>][] = [
  [
    "the secret has a value",
    "secret:u-anna:TOKEN",
    { emptySecrets: [{ owner: OFFICE, name: "TOKEN" }] },
  ],
  [
    "the secret is deleted",
    "secret:u-anna:TOKEN",
    {
      ...named({ secrets: [FILE.setup.secrets[0]] }),
      emptySecrets: [{ owner: OFFICE, name: "TOKEN" }],
    },
  ],
  [
    "the variable is here",
    "variable:u-anna:VAR",
    named({ variables: [{ owner: ANNA, names: ["VAR"] }] }),
  ],
  [
    "the MCP server is here",
    "mcp-server:u-anna:tracker",
    named({ mcpServers: [{ owner: ANNA, servers: [TRACKER] }] }),
  ],
  [
    "the member signed in to the provider",
    "provider:u-anna:claude",
    { signedIn: [{ owner: ANNA, id: "claude" }] },
  ],
  ["the mail account is saved", "mail:office:", named({ mail: true })],
  [
    "company sign-in is on",
    "company-sign-in:office:",
    { companySignInOn: true },
  ],
  [
    "a bot of the app is here",
    "discord-bot:u-anna:Bot",
    named({ bots: [discord("Another name")] }),
  ],
  [
    "a WhatsApp phone is linked",
    "whatsapp:u-anna:+1555",
    named({ bots: [{ ...discord("+1666"), app: "whatsapp" }] }),
  ],
  [
    "a Gmail mailbox is connected",
    "gmail:u-anna:anna@example.com",
    named({ bots: [{ ...discord(""), app: "gmail" }] }),
  ],
  [
    "the pager has a webhook",
    "pager-webhook:u-anna:",
    named({ pagerWebhooks: ["u-anna"] }),
  ],
  [
    "the member made a token",
    "api-token:u-anna:",
    named({ apiTokens: [{ userId: "u-anna", names: ["New"] }] }),
  ],
  [
    "the member paired a browser",
    "browser:u-anna:",
    named({ browsers: [{ userId: "u-anna", names: ["New"] }] }),
  ],
  [
    "the member paired a computer",
    "computer:u-anna:",
    named({ computers: [{ userId: "u-anna", names: ["New"] }] }),
  ],
  [
    "the schedule is on",
    "schedule:s1",
    { schedules: [{ ...START.schedules[0], on: true }] },
  ],
  ["the schedule is deleted", "schedule:s1", { schedules: [] }],
  ["the app runs", "app:hello", { apps: [{ ...START.apps[0], on: true }] }],
  [
    "another app has the name now",
    "app:hello",
    { apps: [{ ...START.apps[0], createdAt: 6 }] },
  ],
  [
    "the webhook is on",
    "webhook:w1",
    { webhooks: [{ ...START.webhooks[0], on: true }] },
  ],
  [
    "the folder is here",
    "folder:u-anna:/home/x/site",
    { existingFolders: ["/home/x/site"] },
  ],
  [
    "its agents work in other folders",
    "folder:u-anna:/home/x/site",
    { agents: [{ ...START.agents[0], cwd: "/home/x/other" }] },
  ],
];

it.each(ENDS)("%s: %s is done, and no other row", (_what, id, change) => {
  expect(ids(FILE, { ...START, ...change })).toEqual({
    open: ALL.filter((one) => one !== id),
    done: [id],
  });
});

it("a member whose OS user is set up has no row for it", () => {
  const file = { ...FILE, osUsers: ["u-anna"] };
  expect(ids(file, { ...START, copiedMembers: [] })).toEqual({
    open: ALL.filter((id) => !id.startsWith("os-user:")),
    done: ["os-user:office:u-anna"],
  });
});

it("what another owner has by the same name ends no row", () => {
  const live = {
    ...START,
    ...named({
      variables: [{ owner: OFFICE, names: ["VAR"] }],
      mcpServers: [{ owner: OFFICE, servers: [TRACKER] }],
      pagerWebhooks: ["u-morgan"],
      apiTokens: [{ userId: "u-morgan", names: ["CI"] }],
    }),
  };
  expect(ids(FILE, live)).toEqual({ open: ALL, done: [] });
});

it("a row of a member who is gone is closed", () => {
  const file = { ...FILE, osUsers: ["u-anna"] };
  const { open, done } = copyRows(file, { ...START, userIds: ["u-morgan"] });
  expect([...open.map((r) => r.id), ...done].sort()).toEqual([...ALL].sort());
});

it("a client secret alone does not end the company sign-in row: the new office can have one of its own", () => {
  const live = { ...START, ...named({ companySignIn: true }) };
  expect(ids(FILE, live).open).toContain("company-sign-in:office:");
});

it("a folder row names only the agents that still use it", () => {
  const { open } = copyRows(FILE, { ...START, agents: [START.agents[1]] });
  expect(open.find((r) => r.kind === "folder")?.names).toEqual(["Other"]);
});

it("a closed row does not come back, whatever this office has", () => {
  const closed = ALL.filter((id) => id !== "variable:u-anna:VAR");
  expect(ids({ ...FILE, closed }, START)).toEqual({
    open: ["variable:u-anna:VAR"],
    done: [],
  });
});

it("a member who is gone has no rows, and their schedules, apps and webhooks are the office's", () => {
  const { open } = copyRows(FILE, { ...START, userIds: ["u-morgan"] });
  expect(open.map((r) => [r.id, r.owner])).toEqual([
    ["secret:office:TOKEN", OFFICE],
    ["provider:office:claude", OFFICE],
    ["mail:office:", OFFICE],
    ["company-sign-in:office:", OFFICE],
    ["schedule:s1", OFFICE],
    ["app:hello", OFFICE],
    ["webhook:w1", OFFICE],
  ]);
});

describe("two bots of one app", () => {
  const [A, B] = ["discord-bot:u-anna:A", "discord-bot:u-anna:B"];
  const file = (over: Partial<CopySetupFile>): CopySetupFile => ({
    ...FILE,
    setup: { ...NOTHING, bots: [discord("A"), discord("B")] },
    paused: { schedules: [], apps: [], webhooks: [], setAside: [] },
    folders: [],
    ...over,
  });
  it.each<
    [
      string,
      Partial<CopySetupFile>,
      string[],
      { open: string[]; done: string[] },
    ]
  >([
    [
      "one of another name ends the oldest",
      {},
      ["C"],
      { open: [B], done: [A] },
    ],
    ["one ends the row of its own name", {}, ["B"], { open: [A], done: [B] }],
    ["two end both", {}, ["C", "A"], { open: [], done: [A, B] }],
    [
      "one that ended a row before ends no other",
      { closed: [A] },
      ["C"],
      { open: [B], done: [] },
    ],
    [
      "a skipped row used no bot",
      { closed: [A], skipped: [A] },
      ["C"],
      { open: [], done: [B] },
    ],
  ])("%s", (_what, over, bots, want) => {
    const live: CopyLive = {
      ...START,
      copiedMembers: [],
      names: { ...NOTHING, bots: bots.map(discord) },
    };
    const got = ids(file(over), live);
    expect({ ...got, done: got.done.sort() }).toEqual(want);
  });
  it("a bot of another member or app ends none", () => {
    const live: CopyLive = {
      ...START,
      copiedMembers: [],
      names: {
        ...NOTHING,
        bots: [
          { ...discord("A"), userId: "u-morgan" },
          { ...discord("A"), app: "telegram" },
        ],
      },
    };
    expect(ids(file({}), live).open).toEqual([A, B]);
  });
});
