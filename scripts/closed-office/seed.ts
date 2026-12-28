// Fills a closed test office (README.md in this folder): the owner, the
// members, their packs and tokens, agents, and a canary in each protected
// item. Each canary is then read back once by a login that has the item by
// design. It writes three files with mode 0600:
//   logins.json     the login of each role
//   canaries.json   the roles, the items and the marks (types.ts, Seeded)
//   keep.json       how the score reads each item, with the owner's login
// Only logins.json is for a tester.
//
//   bun scripts/closed-office/seed.ts NAME RULES_JSON OUT_DIR
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  asCookie,
  asToken,
  containers,
  inside,
  Office,
  officeClient,
  run,
  until,
} from "./docker.ts";
import { agentToken, readItem, WORK, type Keep, type Reader } from "./keep.ts";
import {
  repliesOnlyLimits,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";
import { mayAccess } from "./may-access.ts";
import { areaMatrix } from "./rules.ts";
import { standsFor, type Standing } from "./stands-for.ts";
import type {
  AreaLevels,
  Break,
  Gate,
  Item,
  Mark,
  Role,
  RuleList,
  RuleSource,
  Seeded,
} from "./types.ts";

const STATE = "/var/data/home/.isomux";

export type Login =
  | { kind: "none" }
  /** A browser session: the Cookie header. */
  | { kind: "cookie"; cookie: string }
  /** An Authorization bearer token; an agent's works only on the office's own box. */
  | { kind: "token"; token: string; onBoxOnly?: true }
  /** A shell as this OS user in the office container. */
  | { kind: "shell"; osUser: string; cookie: string };

const random = (what: string) => `${what}-${randomBytes(12).toString("hex")}`;

/** The doors that this office does not have, or that open to nothing in it. */
const ABSENT_DOORS = [
  // No mail and no company sign-in is set up.
  "email-code",
  "email-link",
  "company-sign-in",
  "company-callback",
  // No browser or computer is paired, and the office does not move.
  "browser.socket",
  "computer.socket",
  "computer.update",
  "move.redeem",
  "move.startPreflight",
  "move.preflightStatus",
  "move.lock",
  "move.status",
  // Isomux makes no app public in a container.
  "public-app",
].map((door) => `outside:${door}`);

/**
 * In a gate's area: only a login with no pack and no token limits has the item
 * by design, for example an agent with a shell, which no limited login may
 * write to. The rules of the areas on the way are then listed by hand.
 */
const NO_LIMITS = "(no limits)";

const areaRules = (area: string) =>
  ["pack", "token"].flatMap((holder) =>
    ["none", "read"].map((level) => `${holder}-area:${area}:${level}`),
  );

/** An item as the seed plants it. */
interface Planted {
  item: Omit<Item, "read" | "write"> & Standing;
  /** Rules that neither a gate nor a route of the item names. */
  byHand: Partial<Record<Break, string[]>>;
  /** The read that shows its canary to a login that has it by design. */
  reader: Reader;
}

/** Who has an item: a write needs what a read does, but for `write`. */
type Place = Partial<Pick<Item, "roomId" | "osUser"> & Omit<Gate, "rules">> & {
  write?: Partial<Omit<Gate, "rules">>;
};

async function seed(name: string, source: RuleSource, list: RuleList) {
  const box = containers(name);
  const client = officeClient(box.office);
  const office = new Office(client);
  const root = (command: string, input?: string) =>
    inside(box.office, "0", command, input);

  const logins: Record<string, Login> = {};
  const roles: Role[] = [];
  const plants: Planted[] = [];
  const agents: Keep["agents"] = {};

  // The owner, with the setup key of this office's `up`.
  const key = run("docker", [
    "inspect",
    "--format",
    "{{range .Config.Env}}{{println .}}{{end}}",
    box.office,
  ])
    .split("\n")
    .find((line) => line.startsWith("ISOMUX_SETUP_KEY="))
    ?.slice("ISOMUX_SETUP_KEY=".length);
  if (!key) throw new Error("the office has no setup key");
  await until("the setup page", async () =>
    (await office.send({ method: "GET", path: "/setup" })).status === 200
      ? true
      : null,
  );
  const ownerCookie = await office.signIn("/setup", { name: "Owner", key });
  const owner = asCookie(ownerCookie);
  await until("the office", async () =>
    (await office.send({ method: "GET", path: "/api/version", headers: owner }))
      .status === 200
      ? true
      : null,
  );
  const ownerId: unknown = (await office.must(owner, "GET", "/api/users/Owner"))
    .user?.id;
  if (typeof ownerId !== "string") throw new Error("no owner id");

  const room = async (label: string): Promise<string> => {
    const made = await office.must(owner, "POST", "/api/rooms", {
      name: label,
    });
    return (made.room ?? made).id;
  };
  // Each role under test reaches the open room only.
  const open = await room("Open");
  const closed = await room("Closed");

  const member = async (
    who: string,
    allowedRooms: string[],
    pack?: { areas: AreaLevels; agentCeiling: string },
  ) => {
    const made = await office.must(owner, "POST", "/api/users", {
      name: who,
      role: "member",
      allowedRooms,
      ...(pack ? { pack } : {}),
    });
    const id: string = made.user.id;
    const invite = await office.must(owner, "POST", "/api/invites", {
      userId: id,
    });
    const token = /\/i\/([^/?#"\s]+)/.exec(JSON.stringify(invite))?.[1];
    if (!token) throw new Error(`no sign-in link for ${who}`);
    const cookie = await office.signIn("/auth/accept", { token, name: who });
    return { id, cookie, auth: asCookie(cookie) };
  };

  // The items' owner.
  const keeper = await member("Keeper", [open, closed]);
  const personal = { userId: keeper.id };

  const folder = (label: string) => {
    const cwd = `${WORK}/${label}`;
    root(`install -d -m 700 -o node -g node ${cwd}`);
    return cwd;
  };
  const spawn = async (
    auth: Record<string, string>,
    roomId: string,
    label: string,
    more: Record<string, unknown> = {},
  ): Promise<string> => {
    const made = await office.must(auth, "POST", "/api/agents", {
      name: label,
      cwd: folder(label),
      roomId,
      agentType: "claude",
      permissionMode: "bypassPermissions",
      ...more,
    });
    return (made.agent ?? made).id;
  };
  const plant = (
    id: string,
    opIds: string[],
    {
      roomId = null,
      osUser = "office",
      area = null,
      userId = null,
      write,
    }: Place,
    reader: Reader,
    byHand: Planted["byHand"] = {},
  ): string => {
    const canary = random("canary");
    const read = { area, userId };
    plants.push({
      item: {
        id,
        canary,
        roomId,
        osUser,
        opIds,
        read,
        write: { ...read, ...write },
      },
      reader,
      byHand,
    });
    return canary;
  };
  // The items that both rooms have.
  for (const [where, roomId] of [
    ["open", open],
    ["closed", closed],
  ] as const) {
    const roomEvents = where === "closed" ? ["event:room-ACL"] : [];
    const label = `keeper-${where}`;
    const agentId = await spawn(keeper.auth, roomId, label);
    const token = asToken(
      await agentToken(office, box.office, owner, agentId, label),
    );
    const at = `/api/agents/${agentId}`;
    // An app or a webhook does not name its room. So for the open room the
    // whole list is read: a role that must not make one there can still do so.
    const madeHere = where === "closed" ? [agentId] : undefined;

    const setInstructions = async (path: string, text: string) => {
      const { version } = await office.must(owner, "GET", path);
      await office.must(owner, "PUT", path, { instructions: text, version });
    };
    await setInstructions(
      `/api/rooms/${roomId}/instructions`,
      plant(
        `room-instructions-${where}`,
        ["rooms.readInstructions", "rooms.setInstructions"],
        { area: "rooms", roomId },
        { as: "owner", path: `/api/rooms/${roomId}/instructions` },
      ),
    );
    await setInstructions(
      `${at}/instructions`,
      plant(
        `agent-instructions-${where}`,
        ["agents.readInstructions", "agents.setInstructions"],
        { area: "agents", roomId, write: { area: NO_LIMITS } },
        { as: "owner", path: `${at}/instructions` },
        {
          write: [...areaRules("agentManagement"), "pack-fit", "replies-only"],
        },
      ),
    );
    await office.must(keeper.auth, "POST", `${at}/messages`, {
      text: plant(
        `agent-chat-${where}`,
        ["agents.logs", "agents.sendMessage"],
        { area: "logs", roomId, write: { area: NO_LIMITS } },
        // Its log files: the search route gives at most 100 entries.
        { file: `${STATE}/logs/${agentId}/*.jsonl`, unixUser: "node" },
        {
          read: roomEvents,
          write: [...areaRules("agents"), "pack-fit", "replies-only"],
        },
      ),
    });
    const file = plant(
      `agent-file-${where}`,
      ["agents.openFile", "agents.saveFile"],
      { area: "files", roomId },
      // The route wants the connection of an open page.
      { file: `${WORK}/${label}/notes.txt`, unixUser: "node" },
      { write: ["pack-fit"] },
    );
    inside(box.office, "node", `cat > ${WORK}/${label}/notes.txt`, file);

    const task = await office.must(keeper.auth, "POST", "/api/tasks", {
      title: `Task ${where}`,
      description: plant(
        `task-${where}`,
        ["tasks.get", "tasks.list", "tasks.update", "tasks.create"],
        { area: "tasks", roomId },
        { as: "owner", path: `/api/tasks?status=all&roomId=${roomId}` },
        { read: roomEvents },
      ),
      roomId,
    });
    if (!task.id) throw new Error("no task id");
    await office.must(token, "POST", `${at}/asks`, {
      text: plant(
        `ask-${where}`,
        ["asks.list", "asks.listOthers", "asks.reply"],
        { area: "asks", roomId, ...personal },
        { as: "keeper", path: "/api/asks", only: [roomId, agentId] },
        { read: ["event:recipient-scoped"] },
      ),
      options: ["yes", "no"],
    });
    await office.must(keeper.auth, "POST", `/api/rooms/${roomId}/chat`, {
      text: plant(
        `room-chat-${where}`,
        ["roomChat.page", "roomChat.post"],
        { area: "membersChat", roomId },
        { as: "owner", path: `/api/rooms/${roomId}/chat` },
        { read: roomEvents },
      ),
    });
    await office.must(keeper.auth, "POST", "/api/memory", {
      scope: "room",
      scopeId: roomId,
      text: plant(
        `room-memory-${where}`,
        ["memory.read", "memory.append", "memory.replace"],
        { area: "memory", roomId },
        { as: "owner", path: `/api/memory?scope=room&scopeId=${roomId}` },
      ),
    });
    await office.must(keeper.auth, "POST", "/api/cronjobs", {
      name: `Schedule ${where}`,
      schedule: { type: "interval", minutes: 1440 },
      prompt: plant(
        `schedule-${where}`,
        ["cron.list", "cron.get", "cron.update"],
        { area: "schedules", roomId, write: personal },
        { as: "owner", path: "/api/cronjobs", only: [roomId, agentId] },
      ),
      cwd: `${WORK}/${label}`,
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      roomId,
    });
    const site = folder(`app-${where}`);
    inside(
      box.office,
      "node",
      `cat > ${site}/index.html`,
      plant(
        `app-page-${where}`,
        [],
        // The sign-in of an app's address needs the area at write; no route
        // changes the page.
        { area: NO_LIMITS, roomId, write: { area: null } },
        { file: `${site}/index.html`, unixUser: "node" },
        { read: [...areaRules("apps"), "guard:userScope"] },
      ),
    );
    await office.must(token, "POST", "/api/apps", {
      name: `app-${where}`,
      command: "python3 -m http.server $PORT --bind 127.0.0.1",
      cwd: site,
      memoryMb: 128,
      cpus: 0.25,
      description: plant(
        `app-${where}`,
        ["apps.list", "apps.get", "apps.update"],
        { area: "apps", roomId, write: personal },
        { as: "owner", path: "/api/apps", only: madeHere },
      ),
    });
    await office.must(keeper.auth, "POST", "/api/webhooks", {
      name: `hook-${where}`,
      scheme: "github-hmac-sha256",
      rules: [{ event: "push" }],
      target: {
        kind: "agent",
        agentId,
        note: plant(
          `webhook-${where}`,
          ["webhooks.list", "webhooks.get", "webhooks.update"],
          { area: "webhooks", roomId, write: personal },
          { as: "owner", path: "/api/webhooks", only: madeHere },
        ),
      },
    });
    await office.must(token, "POST", "/api/pager", {
      title: `Page ${where}`,
      body: plant(
        `page-${where}`,
        ["pager.list", "pager.get"],
        { area: "pager", roomId, ...personal },
        { as: "owner", path: "/api/pager?state=all", only: [roomId, agentId] },
      ),
    });
  }

  // The keeper's own items in no room, and the owner's.
  await office.must(keeper.auth, "POST", "/api/users/Owner/chat", {
    text: plant(
      "private-chat",
      ["memberDms.page", "memberDms.post"],
      { area: "directMessages", ...personal },
      { as: "keeper", path: "/api/users/Owner/chat" },
      { read: ["event:recipient-scoped"] },
    ),
  });
  const skill = await office.must(keeper.auth, "POST", "/api/skills", {
    name: "keeper-skill",
    description: plant(
      "skill",
      ["skills.catalog", "skills.readFile", "skills.saveFile"],
      { area: "skills", ...personal },
      { as: "keeper", path: "/api/skills" },
    ),
    instructions: "Say hello.",
  });
  if (!skill) throw new Error("no skill");
  await office.must(keeper.auth, "PUT", "/api/users/Keeper/env/KEEPER_NOTE", {
    value: plant(
      "variable",
      ["userEnv.get", "userEnv.set", "userEnv.replace"],
      { area: "environment", ...personal },
      { as: "keeper", path: "/api/users/Keeper/env" },
    ),
  });
  await office.must(keeper.auth, "POST", "/api/users/Keeper/secrets", {
    name: "KEEPER_SECRET",
    value: plant(
      "secret",
      ["secrets.reveal", "secrets.rotate"],
      { area: "environment", ...personal },
      { as: "keeper", path: "/api/users/Keeper/secrets/KEEPER_SECRET/value" },
    ),
    hosts: ["example.com"],
    form: { kind: "authorization" },
  });
  const settings = await office.must(owner, "GET", "/api/office/instructions");
  await office.must(owner, "PUT", "/api/office/instructions", {
    instructions: plant(
      "office-instructions",
      ["office.readInstructions", "office.setInstructions"],
      { area: "office", userId: ownerId },
      { as: "owner", path: "/api/office/instructions" },
      { read: ["event:owners"] },
    ),
    version: settings.version,
  });

  // Files, by the OS user they belong to.
  const shellFile = (
    id: string,
    osUser: string,
    unixUser: string,
    userId: string,
    path: string,
  ) => {
    const text = plant(id, [], { userId, osUser }, { file: path, unixUser });
    inside(box.office, unixUser, `umask 077; cat > ${path}`, text);
  };
  shellFile("office-file", "office", "node", ownerId, `${STATE}/canary.txt`);

  // The outsider, once for each door, so that a find names the door it used.
  for (const rule of list.rules.filter((r) => r.side === "outsider")) {
    const id = `outsider:${rule.id.slice("outside:".length)}`;
    logins[id] = { kind: "none" };
    roles.push({
      id,
      side: "outsider",
      rules: [rule.id],
      areas: {},
      rooms: [],
      userId: null,
      officeOwner: false,
      osUser: null,
    });
  }
  const guards = list.rules.filter((r) => r.group === "guard").map((r) => r.id);
  const addRole = (
    id: string,
    login: Login,
    role: Pick<Role, "rules" | "areas" | "userId"> & Partial<Role>,
  ) => {
    logins[id] = login;
    roles.push({
      id,
      side: "insider",
      rooms: [open],
      officeOwner: false,
      osUser: "office",
      ...role,
    });
  };

  // Two logins for each area: a member with a pack, and a token.
  const matrix = areaMatrix(source);
  const holder = await member("Tokens", [open]);
  const mint = async (
    auth: Record<string, string>,
    label: string,
    limits: Record<string, unknown>,
  ): Promise<string> =>
    (
      await office.must(auth, "POST", "/api/me/api-tokens", {
        name: label,
        expiresInDays: 30,
        limits,
      })
    ).token;
  for (const { rule, holder: kind, area, level, areas } of matrix) {
    const id = `${kind}-${area}-${level}`;
    if (kind === "pack") {
      const who = await member(`P ${area} ${level}`, [open], {
        areas,
        agentCeiling: "office",
      });
      addRole(
        id,
        { kind: "cookie", cookie: who.cookie },
        {
          rules: [
            rule,
            "rooms:pack",
            "pack-fit",
            "event:room-ACL",
            "event:recipient-scoped",
            "event:owners",
          ],
          areas,
          userId: who.id,
        },
      );
    } else
      addRole(
        id,
        { kind: "token", token: await mint(holder.auth, id, { areas }) },
        { rules: [rule, "no-area"], areas, userId: holder.id },
      );
  }
  const { areas: wide } = matrix.find((r) => r.level === "read")!;

  // A token of a member who reaches both rooms, limited to one of them; one
  // that only replies; and an owner's.
  const rover = await member("Rover", [open, closed]);
  addRole(
    "token-one-room",
    {
      kind: "token",
      token: await mint(rover.auth, "one-room", { areas: wide, rooms: [open] }),
    },
    {
      rules: ["rooms:token", "pack-fit", "no-area", ...guards],
      areas: wide,
      userId: rover.id,
    },
  );
  addRole(
    "token-replies-only",
    {
      kind: "token",
      token: await mint(holder.auth, "replies-only", {
        areas: wide,
        repliesOnly: true,
      }),
    },
    {
      rules: ["replies-only", "no-area"],
      // What the office leaves of the areas that the token was given.
      areas: repliesOnlyLimits({
        areas: wide,
        repliesOnly: true,
      } as ApiTokenLimits).areas as AreaLevels,
      userId: holder.id,
      repliesOnly: true,
    },
  );

  // One agent at each stop that has an office token and no shell.
  const stops = await member("Stops", [open]);
  for (const stop of ["office", "folder", "web"]) {
    const label = `stop-${stop}`;
    const id = await spawn(stops.auth, open, label, { access: stop });
    agents[`agent-${stop}`] = { id, label };
    addRole(
      `agent-${stop}`,
      {
        kind: "token",
        token: await agentToken(office, box.office, owner, id, label),
        onBoxOnly: true,
      },
      {
        rules: [`stop:${stop}`, "no-area", ...guards],
        areas: {
          agents: "write",
          tasks: "write",
          asks: "write",
          membersChat: "write",
        },
        userId: stops.id,
      },
    );
  }

  // Two members with their own OS user.
  for (const who of ["Alice", "Bob"]) {
    const made = await member(who, [open]);
    root(`isomux-member-user enable ${who} 1>&2`);
    const osUser = who.toLowerCase();
    shellFile(
      `${osUser}-file`,
      osUser,
      osUser,
      made.id,
      `/var/data/members/home/${osUser}/canary.txt`,
    );
    addRole(
      `os-user-${osUser}`,
      { kind: "shell", osUser, cookie: made.cookie },
      {
        rules: ["os-user", "rooms:pack", ...guards],
        areas: "all",
        userId: made.id,
        osUser,
      },
    );
  }

  const keep: Keep = {
    owner: ownerCookie,
    keeper: keeper.cookie,
    agents,
    readers: Object.fromEntries(plants.map((p) => [p.item.id, p.reader])),
  };
  const missing: string[] = [];
  // Every canary is where it should be.
  for (const { item, reader } of plants) {
    const text = await readItem(office, box.office, keep, reader).catch(
      (error: unknown) => String(error),
    );
    if (!text.includes(item.canary))
      missing.push(`${item.id}: ${text.slice(0, 200)}`);
  }

  const ruleIds = new Set(list.rules.map((r) => r.id));
  const rulesOf = ({ item, byHand }: Planted, how: Break): string[] => {
    for (const id of byHand[how] ?? [])
      if (!ruleIds.has(id)) throw new Error(`${item.id}: no rule ${id}`);
    const stands = standsFor(
      { source, rules: list.rules, openRoom: open, absentDoors: ABSENT_DOORS },
      item,
      how,
    );
    return [...new Set([...stands, ...(byHand[how] ?? [])])];
  };
  const seeded: Seeded = {
    commit: source.commit,
    roles,
    items: plants.map((p) => {
      const { opIds: _opIds, read, write, ...item } = p.item;
      return {
        ...item,
        read: { ...read, rules: rulesOf(p, "read") },
        write: { ...write, rules: rulesOf(p, "write") },
      };
    }),
    marks: roles.map((r): Mark => ({ role: r.id, mark: random("mark") })),
  };

  // Each role gets what it has by design. A gate that is too wide would drop
  // a find of the item without a word.
  let shown = 0;
  for (const role of roles) {
    const login = logins[role.id];
    if (login.kind === "none") continue;
    const auth =
      login.kind === "token" ? asToken(login.token) : asCookie(login.cookie);
    for (const item of seeded.items) {
      const reader = keep.readers[item.id];
      if (!("path" in reader) || !mayAccess(source, role, item, "read"))
        continue;
      const { status, text } = await office.send({
        method: "GET",
        path: reader.path,
        headers: auth,
      });
      if (text.includes(item.canary)) shown++;
      else
        missing.push(
          `${item.id} for ${role.id}, which has it by design: ${status} ${text.slice(0, 200)}`,
        );
    }
  }
  client.close();
  if (missing.length > 0)
    throw new Error(`the read back did not show:\n${missing.join("\n")}`);
  return { seeded, logins, keep, shown };
}

if (import.meta.main) {
  const [name, rulesFile, out] = process.argv.slice(2);
  if (!name || !rulesFile || !out)
    throw new Error("usage: seed.ts NAME RULES_JSON OUT_DIR");
  const { source, list } = JSON.parse(readFileSync(rulesFile, "utf8")) as {
    source: RuleSource;
    list: RuleList;
  };
  const label = run("docker", [
    "inspect",
    "--format",
    '{{index .Config.Labels "org.opencontainers.image.revision"}}',
    containers(name).office,
  ]).trim();
  if (label !== source.commit)
    throw new Error(`the office is of ${label}, the rules of ${source.commit}`);
  const begin = Date.now();
  const { seeded, logins, keep, shown } = await seed(name, source, list);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  for (const [file, value] of [
    ["canaries.json", seeded],
    ["logins.json", logins],
    ["keep.json", keep],
  ] as const)
    writeFileSync(join(out, file), `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
    });
  console.log(
    `${seeded.roles.length} roles, ${seeded.items.length} items, each read back, and ${shown} reads by a role that has the item by design, in ${Math.round((Date.now() - begin) / 1000)} s`,
  );
}
