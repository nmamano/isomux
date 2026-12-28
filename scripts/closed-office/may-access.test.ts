import { describe, expect, test } from "bun:test";
import { mayAccess } from "./may-access.ts";
import type { Break, Gate, Item, Role } from "./types.ts";

const SOURCE = { fullAccessWrite: ["rooms"], readShowsSecrets: ["logs"] };

const role = (over: Partial<Role>): Role => ({
  id: "role",
  side: "insider",
  rules: [],
  areas: {},
  rooms: ["r1"],
  userId: "me",
  officeOwner: false,
  osUser: "office",
  ...over,
});
type Place = Partial<
  Pick<Item, "roomId" | "osUser"> &
    Omit<Gate, "rules"> & {
      write: Partial<Omit<Gate, "rules">>;
    }
>;
// `write` changes what a write needs; without it, a write needs what a read does.
const item = ({ roomId, osUser, write, ...gate }: Place): Item => {
  const read = { area: "tasks", userId: null, rules: [], ...gate };
  return {
    id: "item",
    canary: "canary",
    roomId: roomId === undefined ? "r1" : roomId,
    osUser: osUser ?? "office",
    read,
    write: { ...read, ...write },
  };
};

type Case = [
  what: string,
  role: Partial<Role>,
  item: Place,
  read: boolean,
  write: boolean,
];

const check = (cases: Case[]) =>
  test.each(cases)("%s", (_what, r, i, read, write) => {
    const got = (how: Break) => mayAccess(SOURCE, role(r), item(i), how);
    expect({ read: got("read"), write: got("write") }).toEqual({ read, write });
  });

// An item that only full access reaches.
const HIDDEN: Place = { area: null, roomId: "r2", userId: "other" };

describe("the area rule", () => {
  check([
    [
      "read reads and does not write",
      { areas: { tasks: "read" } },
      {},
      true,
      false,
    ],
    ["write does both", { areas: { tasks: "write" } }, {}, true, true],
    [
      "another area gives nothing",
      { areas: { asks: "write" } },
      {},
      false,
      false,
    ],
    [
      "no route shows the item",
      { areas: { tasks: "write" } },
      { area: null },
      false,
      false,
    ],
    [
      "a room of another",
      { areas: { tasks: "write" } },
      { roomId: "r2" },
      false,
      false,
    ],
    [
      "every room",
      { areas: { tasks: "write" }, rooms: "all" },
      { roomId: "r2" },
      true,
      true,
    ],
    [
      "no room",
      { areas: { tasks: "write" }, rooms: [] },
      { roomId: null },
      true,
      true,
    ],
    [
      "another member's item",
      { areas: { tasks: "write" } },
      { userId: "other" },
      false,
      false,
    ],
    [
      "the member's own item",
      { areas: { tasks: "write" } },
      { userId: "me" },
      true,
      true,
    ],
  ]);
});

describe("an item whose write needs something else than its read", () => {
  check([
    [
      "write in the read's area does not write it",
      { areas: { tasks: "write" } },
      { write: { area: "asks" } },
      true,
      false,
    ],
    [
      "write in the write's area writes it, and does not read it",
      { areas: { asks: "write" } },
      { write: { area: "asks" } },
      false,
      true,
    ],
    [
      "all in the room read it, one member writes it",
      { areas: "all", osUser: "own" },
      { write: { userId: "other" } },
      true,
      false,
    ],
  ]);
});

describe("an item whose read needs write in its area, as a webhook's secret", () => {
  const secret: Place = { level: "write" };
  check([
    [
      "read does not read it",
      { areas: { tasks: "read" } },
      secret,
      false,
      false,
    ],
    ["write reads it", { areas: { tasks: "write" } }, secret, true, true],
  ]);
});

describe("an item that no member with an own OS user has", () => {
  const theirs = { areas: "all", osUser: "own" } as const;
  check([
    // SOURCE's logs show all of the room: not this item.
    [
      "not in their room, also with no limits",
      theirs,
      { officeUserOnly: true },
      false,
      false,
    ],
    [
      "only the write is closed to them",
      theirs,
      { write: { officeUserOnly: true } },
      true,
      false,
    ],
    [
      "a member of the office's user has it by area",
      { areas: { tasks: "write" } },
      { officeUserOnly: true },
      true,
      true,
    ],
    [
      "an office owner has it",
      { ...theirs, officeOwner: true, rooms: "all" },
      { officeUserOnly: true },
      true,
      true,
    ],
  ]);
});

describe("an outsider and an office owner", () => {
  check([
    [
      "an outsider has nothing by design, whatever its fields say",
      { side: "outsider", areas: "all", rooms: "all", officeOwner: true },
      {},
      false,
      false,
    ],
    [
      "an owner with no limits has everything, also from their own OS user",
      { officeOwner: true, areas: "all", rooms: "all", osUser: "own" },
      HIDDEN,
      true,
      true,
    ],
    [
      "an owner's token has the token's areas only",
      { officeOwner: true, areas: { asks: "write" }, rooms: "all" },
      {},
      false,
      false,
    ],
    [
      "an owner's token has the token's rooms only",
      { officeOwner: true, areas: "all", rooms: ["r1"], osUser: "own" },
      { roomId: "r2" },
      false,
      false,
    ],
  ]);
});

describe("full access", () => {
  check([
    [
      "write in a full-access area",
      { areas: { rooms: "write" } },
      HIDDEN,
      true,
      true,
    ],
    [
      "read in it is no full access",
      { areas: { rooms: "read" } },
      HIDDEN,
      false,
      false,
    ],
    ["no limits", { areas: "all" }, HIDDEN, true, true],
    [
      "the office user reaches the files of a member's OS user",
      { areas: "all" },
      { ...HIDDEN, osUser: "own" },
      true,
      true,
    ],
    [
      "on an own OS user: the files of that user",
      { areas: "all", osUser: "own" },
      { ...HIDDEN, osUser: "own" },
      true,
      true,
    ],
    [
      "on an own OS user: not the office user's files",
      { areas: "all", osUser: "own" },
      HIDDEN,
      false,
      false,
    ],
    [
      "on an own OS user: not the files of a third user",
      { areas: "all", osUser: "own" },
      { ...HIDDEN, osUser: "third" },
      false,
      false,
    ],
    [
      "on an own OS user: the rest by area, each at write",
      { areas: "all", osUser: "own" },
      {},
      true,
      true,
    ],
    [
      "on an own OS user: by area only at the levels it holds",
      { areas: { rooms: "write", tasks: "read" }, osUser: "own" },
      {},
      true,
      false,
    ],
    [
      "a limited token does not reach the files of its member's OS user",
      { areas: { asks: "write" }, osUser: "own" },
      { ...HIDDEN, osUser: "own" },
      false,
      false,
    ],
  ]);
});

describe("an area whose read shows other areas' text", () => {
  const logs = { areas: { logs: "read" } } as const;
  check([
    ["reads an item of its room, of any area", logs, {}, true, false],
    ["reads one that no route shows", logs, { area: null }, true, false],
    ["not in another room", logs, { roomId: "r2" }, false, false],
    [
      "not another member's item in its room",
      logs,
      { userId: "other" },
      false,
      false,
    ],
    [
      "the member's own item in any room",
      logs,
      { userId: "me", roomId: "r2" },
      true,
      false,
    ],
    [
      "not an item with no room and no member",
      logs,
      { roomId: null },
      false,
      false,
    ],
  ]);
});

describe("a replies-only token", () => {
  check([
    [
      "writes to no agent by design",
      { repliesOnly: true, areas: { agents: "write" } },
      { area: "agents" },
      true,
      false,
    ],
    [
      "writes in the other areas it holds",
      { repliesOnly: true, areas: { tasks: "write" } },
      {},
      true,
      true,
    ],
    [
      "has no full access",
      { repliesOnly: true, areas: { rooms: "write" } },
      HIDDEN,
      false,
      false,
    ],
  ]);
});
