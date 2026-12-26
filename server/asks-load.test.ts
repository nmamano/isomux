// What the ask store loads: the next store reads what the first wrote, and a file
// with an entry of no known shape is moved aside. One row per stored shape.

import { describe, it, expect, afterEach } from "bun:test";
import { readdirSync, writeFileSync } from "fs";
import { createAskStore } from "./asks.ts";
import {
  createAskFilePersistence,
  type AskPersistence,
} from "./ask-persistence.ts";
import {
  fileIn,
  BASE,
  SECRET,
  DRAFT,
  SUDO,
  removeAskDirs,
} from "./test-support/ask-store-fixture.ts";

afterEach(removeAskDirs);

describe("loading", () => {
  it("starts empty with no file, and the next store reads every field the first was given", () => {
    const { path } = fileIn();
    const first = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    expect(first.listAll()).toEqual([]);
    const ask = { agentId: "a1", memberUserId: "u1", prompt: "Go?" };
    // One read file copied, one referenced where it is.
    const readFiles = [AFFORDANCES.readFiles[0], REFERENCE];
    const list = { otherMemberUserIds: ["u3", "u2"] };
    const cases: [
      string,
      Partial<Parameters<typeof first.create>[0]>,
      object,
    ][] = [
      ["plain", {}, {}],
      ["shared with a list", list, list],
      ["shared with the room", { room: true }, { room: true }],
      ["read files", { affordances: { readFiles } }, { readFiles }],
    ];
    const made = cases.map(([label, sent, kept]) => {
      const result = first.create({ ...ask, ...sent });
      if (!result.ok) throw new Error(`create failed: ${label}`);
      expect([label, result.entry]).toEqual([
        label,
        {
          ...ask,
          ...kept,
          id: expect.any(String),
          createdAt: expect.any(Number),
          updatedAt: expect.any(Number),
        },
      ]);
      return result.entry;
    });
    const second = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    expect(made.map((entry) => second.get(entry.id))).toEqual(made);
  });

  it("moves a corrupt file aside and starts empty", () => {
    const { dir, path } = fileIn();
    writeFileSync(path, "{not json");
    const store = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    expect(store.listForAgent("a1")).toEqual([]);
    expect(
      readdirSync(dir).some((f) => f.startsWith("asks.json.corrupt-")),
    ).toBe(true);
  });

  it("leaves memory unchanged when a write fails", () => {
    let fail = false;
    const persistence: AskPersistence = {
      load: () => ({ kind: "missing" }),
      save: () => {
        if (fail) throw new Error("disk full");
      },
      quarantine: () => true,
    };
    const store = createAskStore({ persistence });
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Go?",
    });
    if (!made.ok) throw new Error("create failed");
    fail = true;
    expect(() =>
      store.remove(made.entry.id, { outcome: "withdrawn" }),
    ).toThrow();
    expect(store.get(made.entry.id)).toEqual(made.entry);
  });
});
const EDIT = { kind: "edit", messageId: "m1", oldText: "hi" };
const OFFICE_SRC = { feature: "whatsapp", name: "WhatsApp" };
const APP_SRC = { name: "uptime", createdAt: 7 };
const RINGING = {
  state: "ringing",
  delivery: { u1: { state: "not_delivered", sends: 0 } },
};
// The send records of a paged ask that rings for u1 and u2.
const SENDS = {
  u1: { state: "not_delivered", sends: 0 },
  u2: { state: "delivered", sends: 2, lastAttemptAt: 9 },
};

// One of each chat affordance, in the stored form.
const AFFORDANCES = {
  commands: ["bun test"],
  editFiles: [{ cwd: "/w", path: "/w/notes.md" }],
  readFiles: [
    {
      filename: "ab12.png",
      originalName: "plot.png",
      mediaType: "image/png",
      size: 7,
    },
  ],
};

// A video referenced where it is (task 37a660e8).
const REFERENCE = {
  filename: "9f3c.mp4",
  originalName: "clip.mp4",
  mediaType: "video/mp4",
  size: 9,
  path: "/w/out/clip.mp4",
};

describe("the three shapes", () => {
  // Plain and personal secret asks name one member; an office secret ask
  // names none. Any other mix is a corrupt file.
  const shapes: [string, unknown, boolean][] = [
    ["plain", { ...BASE, memberUserId: "u1" }, true],
    [
      "personal secret",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal" },
      },
      true,
    ],
    [
      "office secret",
      { ...BASE, secret: { ...SECRET, scope: "office" } },
      true,
    ],
    ["plain with no member", BASE, false],
    // A simplify request and the prompt before its rewrite (task 30915188).
    [
      "simplify request and original prompt",
      {
        ...BASE,
        memberUserId: "u1",
        simplifyRequestedAt: 5,
        originalPrompt: "Old?",
      },
      true,
    ],
    [
      "simplify request time that is not a number",
      { ...BASE, memberUserId: "u1", simplifyRequestedAt: "5" },
      false,
    ],
    [
      "original prompt that is not a string",
      { ...BASE, memberUserId: "u1", originalPrompt: 5 },
      false,
    ],
    // When the agent last replaced the step (task 9e392b0a).
    [
      "step edit time",
      {
        ...BASE,
        memberUserId: "u1",
        step: { kind: "browser-pairing" },
        stepAt: 5,
      },
      true,
    ],
    [
      "step edit time that is not a number",
      {
        ...BASE,
        memberUserId: "u1",
        step: { kind: "browser-pairing" },
        stepAt: "5",
      },
      false,
    ],
    [
      "personal secret with no member",
      { ...BASE, secret: { ...SECRET, scope: "personal" } },
      false,
    ],
    [
      "office secret naming a member",
      { ...BASE, memberUserId: "u1", secret: { ...SECRET, scope: "office" } },
      false,
    ],
    [
      "secret with no request id",
      { ...BASE, secret: { ...SECRET, requestId: "", scope: "office" } },
      false,
    ],
    // A link is checked on write only: one this release does not know (a
    // page a later release dropped) loads, so it cannot cost every ask.
    [
      "link to a page this release does not know",
      { ...BASE, memberUserId: "u1", link: "/gone" },
      true,
    ],
    [
      "link that is not a string",
      { ...BASE, memberUserId: "u1", link: 1 },
      false,
    ],
    ["empty link", { ...BASE, memberUserId: "u1", link: "" }, false],
    [
      "secret with a link",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal" },
        link: "/integrations/secrets",
      },
      false,
    ],
    // A secret request's own link to an outside page (task 0355f4b7) sits
    // in the request, so an older server loads it. Its form is checked on
    // write only, as the ask's link is.
    [
      "secret whose request links an outside page",
      {
        ...BASE,
        memberUserId: "u1",
        secret: {
          ...SECRET,
          scope: "personal",
          link: "https://github.com/settings/tokens/new",
        },
      },
      true,
    ],
    [
      "secret whose request link this release would refuse",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal", link: "http://example.com" },
      },
      true,
    ],
    [
      "secret whose request link is not a string",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal", link: 1 },
      },
      false,
    ],
    [
      "secret whose request link is empty",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal", link: "" },
      },
      false,
    ],
    // A Discord bot request's application id (task f242899f): a string
    // loads, the snowflake check is on write only, as a link's is.
    [
      "Discord bot request with an application id",
      {
        ...BASE,
        memberUserId: "u1",
        secret: {
          ...SECRET,
          scope: "personal",
          kind: "discord-bot",
          applicationId: "1100000000000000001",
        },
      },
      true,
    ],
    [
      "Discord bot request whose application id this release would refuse",
      {
        ...BASE,
        memberUserId: "u1",
        secret: {
          ...SECRET,
          scope: "personal",
          kind: "discord-bot",
          applicationId: "not-a-snowflake",
        },
      },
      true,
    ],
    [
      "Discord bot request whose application id is not a string",
      {
        ...BASE,
        memberUserId: "u1",
        secret: {
          ...SECRET,
          scope: "personal",
          kind: "discord-bot",
          applicationId: 2 ** 60,
        },
      },
      false,
    ],
    // A previous manager's pass-on card (task 65bfe3a8): one app, the new
    // manager and the paired request, and nothing an MCP request carries.
    ...(
      [
        ["pass-on card", {}, true],
        ["pass-on card with no app", { app: undefined }, false],
        ["pass-on card whose app is a bare name", { app: "uptime" }, false],
        ["pass-on card with no new manager", { toUserId: undefined }, false],
        ["pass-on card with an empty new manager", { toUserId: "" }, false],
        ["pass-on card with no pair", { pairRequestId: undefined }, false],
        ["pass-on card with an empty pair", { pairRequestId: "" }, false],
        [
          "pass-on card with a URL",
          { url: "https://mcp.example.com/mcp" },
          false,
        ],
        ["pass-on card with a secret name", { secret: "TOKEN" }, false],
      ] as const
    ).map(
      ([label, change, loads]) =>
        [
          label,
          {
            ...BASE,
            memberUserId: "u1",
            secret: {
              ...SECRET,
              scope: "personal",
              hosts: [],
              kind: "pass-on",
              app: APP_SRC,
              ownerUserId: "u1",
              toUserId: "u2",
              pairRequestId: "req-9",
              ...change,
            },
          },
          loads,
        ] as [string, unknown, boolean],
    ),
    // Options too are bounded on write only.
    [
      "eleven options",
      { ...BASE, memberUserId: "u1", options: "abcdefghijk".split("") },
      true,
    ],
    ["empty options", { ...BASE, memberUserId: "u1", options: [] }, false],
    [
      "an empty option",
      { ...BASE, memberUserId: "u1", options: ["a", ""] },
      false,
    ],
    [
      "options not a list",
      { ...BASE, memberUserId: "u1", options: "a" },
      false,
    ],
    [
      "secret with options",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal" },
        options: ["Save", "Decline"],
      },
      false,
    ],
    // A recommendation needs options; that it is one of them is checked on
    // write only.
    [
      "recommendation that is not one of the options",
      { ...BASE, memberUserId: "u1", options: ["a", "b"], recommended: "c" },
      true,
    ],
    [
      "recommendation without options",
      { ...BASE, memberUserId: "u1", recommended: "a" },
      false,
    ],
    [
      "empty recommendation",
      { ...BASE, memberUserId: "u1", options: ["a", "b"], recommended: "" },
      false,
    ],
    [
      "recommendation that is not a string",
      { ...BASE, memberUserId: "u1", options: ["a", "b"], recommended: 1 },
      false,
    ],
    // Chat affordances: the shape is checked on load, the bounds on write.
    [
      "commands, editor files and read files",
      { ...BASE, memberUserId: "u1", ...AFFORDANCES },
      true,
    ],
    [
      "more affordances than a write takes",
      {
        ...BASE,
        memberUserId: "u1",
        commands: Array.from({ length: 11 }, (_, i) => `echo ${i}`),
      },
      true,
    ],
    ["empty commands", { ...BASE, memberUserId: "u1", commands: [] }, false],
    [
      "commands not a list",
      { ...BASE, memberUserId: "u1", commands: "ls" },
      false,
    ],
    [
      "an editor file with no path",
      { ...BASE, memberUserId: "u1", editFiles: [{ cwd: "/w" }] },
      false,
    ],
    [
      "a read file with no filename",
      {
        ...BASE,
        memberUserId: "u1",
        readFiles: [{ originalName: "a.png", mediaType: "image/png", size: 1 }],
      },
      false,
    ],
    // Task 37a660e8: a referenced read file carries the absolute path it is
    // served from.
    [
      "a read file referenced by an absolute path",
      { ...BASE, memberUserId: "u1", readFiles: [REFERENCE] },
      true,
    ],
    [
      "a read file referenced by a relative path",
      {
        ...BASE,
        memberUserId: "u1",
        readFiles: [{ ...REFERENCE, path: "out/clip.mp4" }],
      },
      false,
    ],
    [
      "a read file whose path is not a string",
      {
        ...BASE,
        memberUserId: "u1",
        readFiles: [{ ...REFERENCE, path: 1 }],
      },
      false,
    ],
    // A WhatsApp reply draft (task d03a61d8): the row and the text that
    // goes out at Send, on a plain ask only.
    [
      "WhatsApp reply draft",
      {
        ...BASE,
        memberUserId: "u1",
        options: ["Send", "Don't send"],
        messaging: DRAFT,
      },
      true,
    ],
    // An app a later release knows: it loads, so a downgrade keeps the file.
    [
      "reply draft for an app this release does not know",
      { ...BASE, memberUserId: "u1", messaging: { ...DRAFT, app: "telegram" } },
      true,
    ],
    // A tag the agent recommends (task 1466ea8b): any non-empty name loads,
    // so a tag a later release adds does not move the file aside on a
    // downgrade; the card ignores a name it does not know.
    ...(
      [
        [
          "recommended tag with its text",
          { recommendedTag: "dismiss", recommendedText: "Not needed" },
          true,
        ],
        ["recommended tag with no text", { recommendedTag: "rewrite" }, true],
        [
          "recommended tag a later release adds",
          { recommendedTag: "automate", recommendedText: "Decide alone" },
          true,
        ],
        ["recommended tag that is empty", { recommendedTag: "" }, false],
        ["recommended tag that is not a string", { recommendedTag: 1 }, false],
        [
          "recommended text that is not a string",
          { recommendedTag: "dismiss", recommendedText: 1 },
          false,
        ],
      ] as const
    ).map(([label, fields, loads]): [string, unknown, boolean] => [
      label,
      { ...BASE, memberUserId: "u1", ...fields },
      loads,
    ]),
    ...(
      [
        ["draft that is not an object", "x"],
        ["draft with no row", { app: "whatsapp", text: "hi" }],
        [
          "draft with an empty row",
          { app: "whatsapp", routeId: "", text: "hi" },
        ],
        [
          "draft whose text is not a string",
          { app: "whatsapp", routeId: "r1", text: 5 },
        ],
        ["draft with no app", { routeId: "r1", text: "hi" }],
        ["draft with an empty app", { app: "", routeId: "r1", text: "hi" }],
      ] as const
    ).map(([label, messaging]): [string, unknown, boolean] => [
      label,
      { ...BASE, memberUserId: "u1", messaging },
      false,
    ]),
    // A draft whose Send got no answer in time (task 6f8bf5b4): the mark is
    // true or absent.
    ...(
      [
        ["draft marked may have gone out", true, true],
        ["draft with a false mark", false, false],
        ["draft with a string mark", "true", false],
        ["draft with a number mark", 1, false],
        ["draft with a null mark", null, false],
      ] as const
    ).map(([label, mark, loads]): [string, unknown, boolean] => [
      label,
      {
        ...BASE,
        memberUserId: "u1",
        options: ["Send", "Don't send"],
        messaging: { ...DRAFT, mayHaveGoneOut: mark },
      },
      loads,
    ]),
    // An edit or a delete of a posted message (task bf6e1771). A kind of a
    // later release loads, as an app this release does not know: a downgrade
    // must not move the asks file aside.
    ...(
      [
        ["edit", EDIT, true],
        ["edit with pending texts", { ...EDIT, oldPending: ["lost"] }, true],
        ["delete", { ...EDIT, kind: "delete" }, true],
        ["kind of a later release", { kind: "pin", at: 5 }, true],
        ["change that is not an object", "edit", false],
        ["change that is null", null, false],
        ["change with no kind", { ...EDIT, kind: undefined }, false],
        ["change with no message", { ...EDIT, messageId: undefined }, false],
        ["change whose old text is a number", { ...EDIT, oldText: 5 }, false],
        [
          "change whose pending texts are no list",
          { ...EDIT, oldPending: "lost" },
          false,
        ],
        [
          "change with a pending text that is a number",
          { ...EDIT, oldPending: [5] },
          false,
        ],
      ] as const
    ).map(([label, change, loads]): [string, unknown, boolean] => [
      `draft: ${label}`,
      { ...BASE, memberUserId: "u1", messaging: { ...DRAFT, change } },
      loads,
    ]),
    [
      "secret with a draft",
      {
        ...BASE,
        memberUserId: "u1",
        secret: { ...SECRET, scope: "personal" },
        messaging: DRAFT,
      },
      false,
    ],
    ...(["commands", "editFiles", "readFiles"] as const).map(
      (key): [string, unknown, boolean] => [
        `secret with ${key}`,
        {
          ...BASE,
          memberUserId: "u1",
          secret: { ...SECRET, scope: "personal" },
          [key]: AFFORDANCES[key],
        },
        false,
      ],
    ),
    // A shared ask (task 9461c464): named members, or the room. Only a plain
    // ask is shared, and it keeps one member for an older server.
    ...(
      [
        ["list", { otherMemberUserIds: ["u2", "u3"] }, true],
        ["room", { room: true }, true],
        ["list that is not an array", { otherMemberUserIds: "u2" }, false],
        ["list with an empty id", { otherMemberUserIds: ["u2", ""] }, false],
        ["list with a non-string id", { otherMemberUserIds: ["u2", 3] }, false],
        ["room that is not true", { room: false }, false],
        ["room as a string", { room: "true" }, false],
        ["room and a list", { room: true, otherMemberUserIds: ["u2"] }, false],
        [
          "list on a secret",
          {
            otherMemberUserIds: ["u2"],
            secret: { ...SECRET, scope: "personal" },
          },
          false,
        ],
        [
          "room on a secret",
          { room: true, secret: { ...SECRET, scope: "personal" } },
          false,
        ],
        [
          "list on a draft",
          { otherMemberUserIds: ["u2"], messaging: DRAFT },
          false,
        ],
        ["room on a draft", { room: true, messaging: DRAFT }, false],
        [
          "list on a step",
          { otherMemberUserIds: ["u2"], step: { kind: "browser-pairing" } },
          false,
        ],
        [
          "room on a step",
          { room: true, step: { kind: "browser-pairing" } },
          false,
        ],
      ] as const
    ).map(([label, fields, loads]): [string, unknown, boolean] => [
      label,
      { ...BASE, memberUserId: "u1", ...fields },
      loads,
    ]),
    ["room with no member", { ...BASE, room: true }, false],
    ["list with no member", { ...BASE, otherMemberUserIds: ["u2"] }, false],
    // A paged ask (task 74e8fc07): an alarm, ringing or acked, with one send
    // record per recipient.
    ...(
      [
        [
          "ringing paged",
          { page: { state: "ringing", delivery: SENDS } },
          true,
        ],
        [
          "acked paged",
          {
            page: {
              state: "acked",
              ackedByUserId: "u1",
              ackedAt: 5,
              delivery: SENDS,
            },
          },
          true,
        ],
        [
          "paged room",
          { room: true, page: { state: "ringing", delivery: SENDS } },
          true,
        ],
        [
          "paged with no recipient",
          { page: { state: "ringing", delivery: {} } },
          true,
        ],
        [
          "page in an unknown state",
          { page: { state: "silenced", delivery: SENDS } },
          false,
        ],
        [
          "ringing page naming who acked",
          {
            page: {
              state: "ringing",
              ackedByUserId: "u1",
              ackedAt: 5,
              delivery: SENDS,
            },
          },
          false,
        ],
        ["page with no send records", { page: { state: "ringing" } }, false],
        [
          "page with a bad send record",
          { page: { state: "ringing", delivery: { u1: { sends: "1" } } } },
          false,
        ],
        [
          "paged personal secret",
          {
            secret: { ...SECRET, scope: "personal" },
            page: { state: "ringing", delivery: SENDS },
          },
          false,
        ],
        [
          "paged reply draft",
          {
            options: ["Send", "Don't send"],
            messaging: DRAFT,
            page: { state: "ringing", delivery: SENDS },
          },
          false,
        ],
        // Slice 3: the page id, the raise count and the last raise, each
        // optional (a page from slice 1 or 2 has none); a migrated page acked
        // by no member names "".
        [
          "page with its page id, raise count and last raise",
          {
            page: {
              state: "ringing",
              pageId: "00112233aabbccdd",
              raiseCount: 3,
              lastRaisedAt: 7,
              delivery: SENDS,
            },
          },
          true,
        ],
        [
          "page acked by no member",
          {
            page: {
              state: "acked",
              pageId: "00112233aabbccdd",
              ackedByUserId: "",
              ackedAt: 5,
              delivery: SENDS,
            },
          },
          true,
        ],
        [
          "page with an empty page id",
          { page: { state: "ringing", pageId: "", delivery: SENDS } },
          false,
        ],
        [
          "page with a numeric page id",
          { page: { state: "ringing", pageId: 7, delivery: SENDS } },
          false,
        ],
        [
          "page with a text raise count",
          { page: { state: "ringing", raiseCount: "2", delivery: SENDS } },
          false,
        ],
        [
          "page with a text last raise",
          { page: { state: "ringing", lastRaisedAt: "9", delivery: SENDS } },
          false,
        ],
        // The sudo row loads, so its paged twin fails on the page alone.
        ["sudo", { sudo: SUDO }, true],
        [
          "paged sudo",
          { sudo: SUDO, page: { state: "ringing", delivery: SENDS } },
          false,
        ],
      ] as [string, Record<string, unknown>, boolean][]
    ).map(([label, fields, loads]): [string, unknown, boolean] => [
      label,
      { ...BASE, memberUserId: "u1", ...fields },
      loads,
    ]),
    // An ask with no agent (task 74e8fc07, slice 2): agentId "", one member,
    // a page, and its source: an office feature or an app.
    ...(
      [
        ["office page", { office: OFFICE_SRC, page: RINGING }, true],
        ["agentless app page", { app: APP_SRC, page: RINGING }, true],
        ["agentless ask with no page", { office: OFFICE_SRC }, false],
        ["agentless page with no source", { page: RINGING }, false],
        [
          "agentless page with both sources",
          { office: OFFICE_SRC, app: APP_SRC, page: RINGING },
          false,
        ],
        [
          "office page for a room",
          { office: OFFICE_SRC, room: true, page: RINGING },
          false,
        ],
        [
          "office page for a member list",
          { office: OFFICE_SRC, otherMemberUserIds: ["u2"], page: RINGING },
          false,
        ],
        [
          "office page with options",
          { office: OFFICE_SRC, options: ["Fix it"], page: RINGING },
          false,
        ],
        [
          "office page with a link",
          { office: OFFICE_SRC, link: "/integrations", page: RINGING },
          false,
        ],
        [
          "office page with commands",
          { office: OFFICE_SRC, commands: ["bun test"], page: RINGING },
          false,
        ],
        [
          "office page with no member",
          { office: OFFICE_SRC, memberUserId: undefined, page: RINGING },
          false,
        ],
      ] as [string, Record<string, unknown>, boolean][]
    ).map(([label, fields, loads]): [string, unknown, boolean] => [
      label,
      { ...BASE, agentId: "", memberUserId: "u1", ...fields },
      loads,
    ]),
    // The request of an "... and automate" (task 1b4dfa91), with the answer
    // or, for a rewrite, the words only. A malformed one moves the file
    // aside: the ask must not open again for a second answer.
    ...(
      [
        ["automate request with its answer", {}, true],
        ["automate request with words only", { answer: undefined }, true],
        ["automate request whose words are not a string", { words: 5 }, false],
        ["automate request whose time is not a number", { at: "now" }, false],
        [
          "automate request with an unknown answer outcome",
          { answer: { outcome: "done", at: 1 } },
          false,
        ],
        [
          "automate request whose answer text is not a string",
          { answer: { outcome: "replied", text: 5, at: 1 } },
          false,
        ],
        [
          "automate request whose answer has no time",
          { answer: { outcome: "replied" } },
          false,
        ],
      ] as [string, Record<string, unknown>, boolean][]
    ).map(([label, change, loads]): [string, unknown, boolean] => [
      label,
      {
        ...BASE,
        memberUserId: "u1",
        automateRequest: {
          at: 5,
          byUserId: "u1",
          words: "Pick yourself.",
          answer: { outcome: "replied", text: "Ship now", at: 5 },
          ...change,
        },
      },
      loads,
    ]),
    [
      "automate request that is not an object",
      { ...BASE, memberUserId: "u1", automateRequest: "yes" },
      false,
    ],
    // The office source is for an ask with no agent only.
    [
      "office source on an agent's ask",
      { ...BASE, memberUserId: "u1", office: OFFICE_SRC, page: RINGING },
      false,
    ],
  ];
  for (const [label, entry, loads] of shapes)
    it(`${loads ? "loads" : "moves aside"} a file with a ${label} entry`, () => {
      const { dir, path } = fileIn();
      writeFileSync(path, JSON.stringify([entry]));
      const store = createAskStore({
        persistence: createAskFilePersistence(path),
      });
      expect(store.listAll().length).toBe(loads ? 1 : 0);
      expect(
        readdirSync(dir).some((f) => f.startsWith("asks.json.corrupt-")),
      ).toBe(!loads);
    });

  it("refuses to create or edit into an entry of no shape, and writes nothing", () => {
    const { path } = fileIn();
    const store = createAskStore({
      persistence: createAskFilePersistence(path),
    });
    const ask = {
      agentId: "a1",
      prompt: "Go?",
      secret: { ...SECRET, scope: "personal" as const },
    };
    expect(() => store.create(ask)).toThrow();
    expect(store.listAll()).toEqual([]);
    const office = store.create({
      agentId: "a1",
      prompt: "Go?",
      secret: { ...SECRET, scope: "office" },
    });
    expect(office.ok && office.entry.memberUserId).toBe(undefined);
    // A secret request takes no link and no options.
    const made = store.create({ ...ask, memberUserId: "u1" });
    if (!made.ok) throw new Error("create failed");
    expect(() =>
      store.edit(made.entry.id, "Go?", "/integrations/secrets"),
    ).toThrow();
    expect(() =>
      store.edit(made.entry.id, "Go?", undefined, ["Save", "Decline"]),
    ).toThrow();
    expect(store.get(made.entry.id)).toEqual(made.entry);
  });
});
