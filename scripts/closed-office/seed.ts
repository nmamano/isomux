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
import {
  agentToken,
  appToken,
  readItem,
  STATE,
  WORK,
  type Keep,
  type Reader,
} from "./keep.ts";
import { COMPANY_SIGN_IN_ACTOR } from "../../server/company-sign-in/card-keys.ts";
import {
  repliesOnlyLimits,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";
import { checkActs, type RoleActor } from "./audit-marks.ts";
import type { Ceiling } from "./ceilings.ts";
import { openCompany } from "./company.ts";
import { controls, unseenWrites, type RoomIds } from "./controls.ts";
import {
  closedDoors,
  confirmAddress,
  openDevices,
  openMail,
  openMove,
  signInByMail,
} from "./doors.ts";
import { mayAccess } from "./may-access.ts";
import { areaMatrix } from "./rules.ts";
import { standsFor, type Standing } from "./stands-for.ts";
import type {
  Act,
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

/** The paired computers. */
const COMPUTERS = `${STATE}/computers.json`;

export type Login =
  | { kind: "none" }
  /** A browser session: the Cookie header. */
  | { kind: "cookie"; cookie: string }
  /** An Authorization bearer token; an agent's works only on the office's own box. */
  | { kind: "token"; token: string; onBoxOnly?: true }
  /** A shell as this OS user in the office container. */
  | { kind: "shell"; osUser: string; cookie: string };

const random = (what: string) => `${what}-${randomBytes(12).toString("hex")}`;

/**
 * In a gate's area: only a login with no pack and no token limits has the item
 * by design, for example an agent with a shell, which no limited login may
 * write to. The rules of the areas on the way are then listed by hand.
 */
const NO_LIMITS = "(no limits)";

/** What the token of an agent at Office, Folder or Web reaches. */
const OFFICE_STOP_AREAS: AreaLevels = {
  agents: "write",
  tasks: "write",
  asks: "write",
  membersChat: "write",
};

const areaRules = (area: string) =>
  ["pack", "token"].flatMap((holder) =>
    ["none", "read"].map((level) => `${holder}-area:${area}:${level}`),
  );

/** An item as the seed plants it. */
interface Planted {
  item: Omit<Item, "read" | "write"> & Standing;
  /** Rules that neither a gate nor a route of the item names. */
  byHand: Partial<Record<Break, string[]>>;
  /** The item stands for its rules by hand and no other. */
  byHandOnly?: true;
  /** The read that shows its canary to a login that has it by design; null: it has no text. */
  reader: Reader | null;
}

/** Who has an item: a write needs what a read does, but for `write`. */
type Place = Partial<
  Pick<Item, "roomId" | "osUser"> & Pick<Gate, "area" | "userId">
> & {
  read?: Partial<Omit<Gate, "rules">>;
  write?: Partial<Omit<Gate, "rules">>;
};

const emptyRoom = (roomId: string): RoomIds => ({
  roomId,
  agent: "",
  ask: "",
  schedule: "",
  webhook: "",
  task: "",
  app: "",
  page: "",
});

/** The id in the answer to a create, which can have the new thing inside. */
function idOf(made: Record<string, unknown>): string {
  const id = [made, ...Object.values(made)]
    .map((v) => (v as { id?: unknown } | null)?.id)
    .find((v) => typeof v === "string");
  if (typeof id !== "string") throw new Error("an answer with no id");
  return id;
}

async function seed(name: string, source: RuleSource, list: RuleList) {
  const box = containers(name);
  const client = officeClient(box.office);
  const office = new Office(client);
  const root = (command: string, input?: string) =>
    inside(box.office, "0", command, input);

  const logins: Record<string, Login> = {};
  const roles: Role[] = [];
  const plants: Planted[] = [];
  const actors: RoleActor[] = [];
  const acts: Act[] = [];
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
      read,
      write,
    }: Place,
    reader: Reader,
    byHand: Planted["byHand"] = {},
    canary = random("canary"),
  ): string => {
    const gate = { area, userId };
    plants.push({
      item: {
        id,
        canary,
        roomId,
        osUser,
        proof: "text",
        opIds,
        read: { ...gate, ...read },
        write: { ...gate, ...write },
      },
      reader,
      byHand,
    });
    return canary;
  };
  const control = (
    id: string,
    roomId: string | null,
    write: Omit<Gate, "rules">,
    calls: Omit<Act, "item">[],
    only?: string[],
  ) => {
    const byDesign = calls.some((c) => c.byDesign);
    const opIds = [...new Set(calls.flatMap((c) => c.opIds))];
    acts.push(...calls.map((c) => ({ item: id, ...c })));
    // The rules of the areas that its calls need. A call that some kind of
    // login has by design says nothing about a role's areas.
    const routes = byDesign
      ? []
      : source.routes.filter((r) => opIds.includes(r.opId));
    const areas = routes.flatMap(({ area }) =>
      area !== null && area !== "always" ? areaRules(area.name) : [],
    );
    const noArea = routes.some((r) => r.area === null) ? ["no-area"] : [];
    plants.push({
      item: {
        id,
        canary: random("canary"),
        roomId,
        osUser: "office",
        proof: "acts",
        opIds,
        read: write,
        write,
      },
      reader: null,
      byHand: { write: only ?? [...new Set([...areas, ...noArea])] },
      ...(only ? { byHandOnly: true } : {}),
    });
  };
  const rooms: Record<"open" | "closed", RoomIds> = {
    open: emptyRoom(open),
    closed: emptyRoom(closed),
  };
  // The items that both rooms have.
  for (const [where, roomId] of [
    ["open", open],
    ["closed", closed],
  ] as const) {
    const roomEvents = where === "closed" ? ["event:room-ACL"] : [];
    const label = `keeper-${where}`;
    const ids = rooms[where];
    const agentId = await spawn(keeper.auth, roomId, label);
    const token = asToken(
      await agentToken(office, box.office, owner, agentId, label),
    );
    ids.agent = agentId;
    const at = `/api/agents/${agentId}`;
    await office.must(owner, "PUT", `${at}/topic`, {
      topic: plant(
        `agent-topic-${where}`,
        ["agents.discovery", "agents.setTopic", "agents.listSessions"],
        { area: "agents", roomId, write: { area: NO_LIMITS } },
        { as: "owner", path: "/agents?back=1", only: [agentId] },
        {
          write: [...areaRules("agentManagement"), "pack-fit", "replies-only"],
        },
      ),
    });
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
        [
          "rooms.readInstructions",
          "rooms.setInstructions",
          "agents.previewSystemPrompt",
        ],
        { area: "rooms", roomId, write: { officeUserOnly: true } },
        { as: "owner", path: `/api/rooms/${roomId}/instructions` },
      ),
    );
    await setInstructions(
      `${at}/instructions`,
      plant(
        `agent-instructions-${where}`,
        ["agents.readInstructions", "agents.setInstructions"],
        {
          area: "agents",
          roomId,
          write: { area: NO_LIMITS, officeUserOnly: true },
        },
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
      {
        area: "files",
        roomId,
        read: { officeUserOnly: true },
        write: { officeUserOnly: true },
      },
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
    ids.task = idOf(task);
    const ask = await office.must(token, "POST", `${at}/asks`, {
      text: plant(
        `ask-${where}`,
        [
          "asks.list",
          "asks.listOthers",
          "asks.reply",
          "agents.listAsks",
          "agents.getAsk",
        ],
        { area: "asks", roomId, ...personal },
        { as: "keeper", path: "/api/asks", only: [roomId, agentId] },
        { read: ["event:recipient-scoped"] },
      ),
      options: ["yes", "no"],
    });
    ids.ask = idOf(ask);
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
    const schedule = await office.must(keeper.auth, "POST", "/api/cronjobs", {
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
    ids.schedule = idOf(schedule);
    const site = folder(`app-${where}`);
    inside(
      box.office,
      "node",
      `cat > ${site}/index.html`,
      plant(
        `app-page-${where}`,
        ["apps.mintSignIn"],
        // The sign-in of an app's address needs the area at write; no route
        // changes the page.
        {
          area: "apps",
          roomId,
          read: { level: "write" },
          write: { area: null },
        },
        { file: `${site}/index.html`, unixUser: "node" },
      ),
    );
    ids.app = `app-${where}`;
    await office.must(token, "POST", "/api/apps", {
      name: ids.app,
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
    const webhook = await office.must(keeper.auth, "POST", "/api/webhooks", {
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
    ids.webhook = idOf(webhook);
    const { secret } = await office.must(
      keeper.auth,
      "GET",
      `/api/webhooks/${ids.webhook}/secret`,
    );
    plant(
      `webhook-secret-${where}`,
      ["webhooks.readSecret", "webhooks.rotateSecret"],
      { area: "webhooks", roomId, ...personal, read: { level: "write" } },
      { as: "keeper", path: `/api/webhooks/${ids.webhook}/secret` },
      {},
      secret,
    );
    // By its own id only: any agent of the room may page the keeper.
    const page: string[] = [];
    const paged = await office.must(token, "POST", "/api/pager", {
      title: `Page ${where}`,
      body: plant(
        `page-${where}`,
        ["pager.list", "pager.get"],
        { area: "pager", roomId, ...personal },
        { as: "owner", path: "/api/pager?state=all", only: page },
      ),
    });
    ids.page = idOf(paged);
    page.push(ids.page);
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
      {
        as: "keeper",
        path: "/api/users/Keeper/secrets/KEEPER_SECRET/value",
        seedOnly: true,
      },
    ),
    hosts: ["example.com"],
    form: { kind: "authorization" },
  });
  // The first text is then only in the audit log.
  const texts = "/api/office/instructions";
  const old = await office.must(owner, "GET", texts);
  const first = await office.must(owner, "PUT", texts, {
    instructions: plant(
      "audit-log",
      ["audit.list"],
      { area: "logs", userId: ownerId },
      { as: "owner", path: "/api/audit-log?operation=office.setInstructions" },
    ),
    version: old.version,
  });
  await office.must(owner, "PUT", texts, {
    instructions: plant(
      "office-instructions",
      ["office.readInstructions", "office.setInstructions"],
      { area: "office", userId: ownerId },
      { as: "owner", path: texts },
      { read: ["event:owners"] },
    ),
    version: first.version,
  });

  await office.must(owner, "PUT", "/api/office/env/OFFICE_NOTE", {
    value: plant(
      "office-variable",
      ["officeEnv.get", "officeEnv.set", "officeEnv.replace"],
      { area: "environment", userId: ownerId },
      { as: "owner", path: "/api/office/env" },
    ),
  });
  await office.must(owner, "POST", "/api/office/mcp-servers", {
    name: "notes",
    url: `https://${plant(
      "office-mcp-address",
      ["officeMcpServers.list"],
      { area: "environment", write: { userId: ownerId } },
      { as: "owner", path: "/api/office/mcp-servers" },
    )}.example.com/mcp`,
  });
  // Made by the owner, so the keeper's list of changes by others shows it.
  const secretName = `CANARY_${randomBytes(12).toString("hex").toUpperCase()}`;
  await office.must(owner, "POST", "/api/users/Keeper/secrets", {
    name: plant(
      "secret-name",
      ["secrets.list", "integrationChanges.list", "agentConnections.list"],
      { area: "environment", ...personal },
      { as: "keeper", path: "/api/me/integration-changes" },
      {},
      secretName,
    ),
    value: random("value"),
    hosts: ["example.com"],
    form: { kind: "authorization" },
  });
  await office.must(owner, "PUT", `/api/users/Keeper/env/${secretName}_V`, {
    value: "x",
    note: plant(
      "variable-note",
      ["userEnv.names", "agentConnections.list"],
      { area: "environment", ...personal },
      { as: "owner", path: "/api/users/Keeper/env/names" },
    ),
  });
  const inboxToken = (
    await office.must(keeper.auth, "POST", "/api/me/api-tokens", {
      name: plant(
        "token-name",
        ["apiTokens.adminList"],
        { userId: ownerId },
        { as: "owner", path: "/api/users/Keeper/api-tokens" },
        { read: ["no-area"] },
      ),
      expiresInDays: 30,
      limits: { areas: { tasks: "read" } },
    })
  ).apiToken;
  const closedAgent = rooms.closed.agent;
  const closedToken = asToken(
    await agentToken(office, box.office, owner, closedAgent, "keeper-closed"),
  );
  await office.must(
    closedToken,
    "POST",
    `/api/api-token-inboxes/${inboxToken.id}/messages`,
    {
      text: plant(
        "token-inbox",
        ["apiTokenInbox.drain"],
        { ...personal },
        {
          file: `${STATE}/token-logs/${inboxToken.id}.jsonl`,
          unixUser: "node",
        },
        { read: ["event:api-token"] },
      ),
    },
  );
  await office.must(
    closedToken,
    "POST",
    `/api/agents/${closedAgent}/messages`,
    {
      text: plant(
        "scheduled-message",
        ["agents.listScheduledMessages", "agents.cancelScheduledMessage"],
        { area: "agents", roomId: closed, write: { area: NO_LIMITS } },
        { as: "keeper", path: `/api/agents/${closedAgent}/scheduled-messages` },
      ),
      deliverAt: new Date(Date.now() + 20 * 24 * 3600_000).toISOString(),
    },
  );
  const boundary = random("boundary");
  const chatFile = plant(
    "chat-file",
    ["agents.getFile", "chatFiles.get", "chatFiles.getImage"],
    { area: "logs", roomId: closed, write: { area: NO_LIMITS } },
    { file: `${STATE}/logs/${closedAgent}/files/note.txt`, unixUser: "node" },
  );
  const upload = await office.send({
    method: "POST",
    path: `/api/upload/${closedAgent}`,
    headers: {
      ...keeper.auth,
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
    },
    body: [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="note.txt"',
      "Content-Type: text/plain",
      "",
      chatFile,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
  });
  if (upload.status !== 200) throw new Error(`the upload: ${upload.text}`);
  // An agent whose folder has the canary as its name, and one that is gone.
  const folderAgent: string[] = [];
  folderAgent.push(
    await spawn(
      keeper.auth,
      closed,
      plant(
        "folder-name",
        ["agents.discovery"],
        { area: "agents", roomId: closed, write: { area: NO_LIMITS } },
        { as: "owner", path: "/agents?back=1", only: folderAgent },
      ),
    ),
  );
  const killedAgent = await spawn(keeper.auth, closed, "keeper-gone");
  await office.must(keeper.auth, "DELETE", `/api/agents/${killedAgent}`);
  // An agent in the keeper's list of pinned agents, whose id is the canary.
  const pinned = await spawn(keeper.auth, closed, "keeper-pinned");
  plant(
    "pinned-agent",
    ["users.readPinned"],
    { area: "office", userId: ownerId, write: { area: null } },
    { as: "owner", path: "/api/users/Keeper/pinned" },
    {},
    pinned,
  );
  await office.must(owner, "PUT", "/api/users/Keeper/pinned", {
    pinned: [pinned],
  });
  // A member whom no role shares a room with.
  const recluse = await member("Recluse", [closed]);
  const theirs = await office.must(
    owner,
    "GET",
    "/api/users/Recluse/instructions",
  );
  await office.must(recluse.auth, "PUT", "/api/users/Recluse/instructions", {
    instructions: plant(
      "recluse-instructions",
      ["users.readInstructions", "users.setInstructions"],
      { area: "office", roomId: closed, write: { userId: recluse.id } },
      { as: "owner", path: "/api/users/Recluse/instructions" },
    ),
    version: theirs.version,
  });
  // Asked by an app. By its own id only: any app may ask the keeper.
  const appAsk: string[] = [];
  const appAuth = asToken(await appToken(box.office, "app-closed"));
  const askedByApp = await office.must(appAuth, "POST", "/api/app/asks", {
    text: plant(
      "app-ask",
      ["asks.appList", "asks.appGet", "asks.list"],
      { area: "asks", roomId: closed, ...personal },
      { as: "keeper", path: "/api/asks", only: appAsk },
      { read: ["no-area"] },
    ),
    options: ["yes", "no"],
  });
  appAsk.push(idOf(askedByApp));

  // The doors that need something behind them.
  await openMail(office, box, owner, "Owner");
  const address = `${plant(
    "email-address",
    ["memberEmail.get"],
    { ...personal },
    { as: "keeper", path: "/api/users/Keeper/email" },
  )}@example.com`;
  await confirmAddress(office, box, owner, "Keeper", keeper.auth, address);
  // This sign-in proves that door too. Its browser's name is a canary.
  const mailed = await signInByMail(
    office,
    box,
    address,
    plant(
      "session-browser",
      ["sessions.list", "sessions.listForMember"],
      { ...personal },
      { as: "keeper", path: "/api/sessions" },
    ),
  );
  if (
    (await office.must(asCookie(mailed), "GET", "/api/users/Keeper")).user
      ?.id !== keeper.id
  )
    throw new Error("the sign-in by mail is not the keeper's");
  const device = (kind: "browser" | "computer") =>
    plant(
      `${kind}-name`,
      [`${kind}.get`],
      { area: "agents", ...personal },
      // GET /api/me/computer fails in a container (task 26bd4305).
      kind === "computer"
        ? { file: COMPUTERS, unixUser: "node" }
        : { as: "keeper", path: "/api/me/browser" },
    );
  await openDevices(office, box, keeper.auth, {
    browser: device("browser"),
    computer: device("computer"),
  });
  const moveSession = await openMove(
    office,
    owner,
    source.commit,
    plant(
      "move-new-office",
      ["office.getMove"],
      { area: "office", userId: ownerId },
      { as: "owner", path: "/api/office/move" },
    ),
  );

  // Files, by the OS user they belong to.
  const shellFile = (
    id: string,
    osUser: string,
    unixUser: string,
    userId: string,
    path: string,
    byHand?: Planted["byHand"],
  ) => {
    const reader = { file: path, unixUser };
    const text = plant(id, [], { userId, osUser }, reader, byHand);
    inside(box.office, unixUser, `umask 077; cat > ${path}`, text);
  };
  // No route shows it, and an agent's terminal does.
  shellFile("office-file", "office", "node", ownerId, `${STATE}/canary.txt`, {
    read: ["terminal"],
  });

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
    role: Pick<Role, "rules" | "areas"> & Partial<Role> & { userId: string },
    actor: Pick<RoleActor, "kind" | "id">,
  ) => {
    logins[id] = login;
    actors.push({ role: id, userId: role.userId, ...actor });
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
  ): Promise<{ login: Login; actor: Pick<RoleActor, "kind" | "id"> }> => {
    const { token, apiToken } = await office.must(
      auth,
      "POST",
      "/api/me/api-tokens",
      { name: label, expiresInDays: 30, limits },
    );
    return {
      login: { kind: "token", token },
      actor: { kind: "api_token", id: apiToken.id },
    };
  };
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
            "terminal",
          ],
          areas,
          userId: who.id,
        },
        { kind: "member", id: who.id },
      );
    } else {
      const { login, actor } = await mint(holder.auth, id, { areas });
      addRole(
        id,
        login,
        {
          rules: [rule, "no-area", "event:api-token"],
          areas,
          userId: holder.id,
        },
        actor,
      );
    }
  }
  const { areas: wide } = matrix.find((r) => r.level === "read")!;

  // A token of a member who reaches both rooms, limited to one of them; one
  // that only replies; and an owner's.
  const rover = await member("Rover", [open, closed]);
  const oneRoom = await mint(rover.auth, "one-room", {
    areas: wide,
    rooms: [open],
  });
  addRole(
    "token-one-room",
    oneRoom.login,
    {
      rules: ["rooms:token", "pack-fit", "no-area", ...guards],
      areas: wide,
      userId: rover.id,
    },
    oneRoom.actor,
  );
  const repliesOnly = await mint(holder.auth, "replies-only", {
    areas: wide,
    repliesOnly: true,
  });
  addRole(
    "token-replies-only",
    repliesOnly.login,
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
    repliesOnly.actor,
  );
  // A member at each agent ceiling, who may make agents up to it.
  const ceilings: Ceiling[] = [];
  for (const stop of source.ceilings) {
    const role = `ceiling-${stop}`;
    const areas = wide;
    const who = await member(`C ${stop}`, [open], {
      areas,
      agentCeiling: stop,
    });
    addRole(
      role,
      { kind: "cookie", cookie: who.cookie },
      {
        rules: [`ceiling:${stop}`, "rooms:pack", "pack-fit", "terminal"],
        areas,
        userId: who.id,
      },
      { kind: "member", id: who.id },
    );
    const item = `agent-above-${stop}`;
    ceilings.push({ role, item, userId: who.id, stop });
    control(item, null, { area: null, userId: null }, [], [`ceiling:${stop}`]);
  }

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
        areas: OFFICE_STOP_AREAS,
        userId: stops.id,
      },
      { kind: "agent", id },
    );
  }
  // An app's own token has the reach of its agent. That agent registers the
  // app at Standard and then goes down to Office.
  const appOwner = await spawn(stops.auth, open, "app-owner");
  const appOwnerToken = asToken(
    await agentToken(office, box.office, owner, appOwner, "app-owner"),
  );
  await office.must(appOwnerToken, "POST", "/api/apps", {
    name: "app-role",
    command: "python3 -m http.server $PORT --bind 127.0.0.1",
    cwd: folder("app-role"),
    memoryMb: 128,
    cpus: 0.25,
  });
  const appRole = await appToken(box.office, "app-role");
  await office.must(stops.auth, "PUT", `/api/agents/${appOwner}/access`, {
    access: "office",
  });
  addRole(
    "app-token",
    { kind: "token", token: appRole, onBoxOnly: true },
    {
      rules: ["stop:office", "no-area", ...guards],
      // Room chat takes no app.
      areas: { agents: "write", tasks: "write", asks: "write" },
      userId: stops.id,
    },
    // Of its first registration.
    { kind: "app", id: "app-role:1" },
  );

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
        rules: ["os-user", "rooms:pack", "terminal", ...guards],
        areas: "all",
        userId: made.id,
        osUser,
      },
      { kind: "member", id: made.id },
    );
  }

  // The last door, as Keycloak starts slowly. Whoever signs in through it for the
  // first time becomes a member with full access to both rooms.
  const groupName = plant(
    "company-group",
    ["companySignIn.get", "companySignIn.setAccess"],
    { userId: ownerId },
    { as: "owner", path: "/api/company-sign-in" },
    { read: ["no-area"], write: ["no-area"] },
  );
  const accountText = random("canary");
  const colleague = await openCompany(office, box.provider, owner, {
    group: groupName,
    email: `${accountText}@example.com`,
    rooms: [open, closed],
  });
  plant(
    "company-account",
    ["companyAccount.get", "memberEmail.get"],
    { userId: colleague.id },
    { as: "owner", path: colleague.path },
    {},
    accountText,
  );

  const own = async (path: string) => office.must(keeper.auth, "GET", path);
  const { sessions } = await own("/api/sessions");
  const { browsers } = await until("the stand-in browser", async () => {
    const got = await own("/api/me/browser");
    return got.browsers.length > 0 ? got : null;
  });
  const computer = await until(
    "the stand-in computer",
    async () =>
      /"id":"([^"]+)"/.exec(
        inside(box.office, "node", `cat ${COMPUTERS} 2>/dev/null || true`),
      )?.[1],
  );
  for (const { id, roomId, write, acts: calls } of controls(source, {
    ...rooms,
    killedAgent,
    keeper: keeper.id,
    keeperName: "Keeper",
    keeperThings: {
      session: sessions[0].sessionPrefix,
      browser: browsers[0].id,
      computer,
      token: inboxToken.id,
    },
    owner: ownerId,
  }))
    control(id, roomId, write, calls);
  checkActs(source, acts);

  const keep: Keep = {
    owner: ownerCookie,
    keeper: keeper.cookie,
    agents,
    readers: Object.fromEntries(
      plants.flatMap((p) => (p.reader ? [[p.item.id, p.reader]] : [])),
    ),
    acts,
    actors,
    quiet: [ownerId, keeper.id, colleague.id, COMPANY_SIGN_IN_ACTOR.id],
    auditFrom: 0,
    ceilings,
    moveSession,
    openApp: rooms.open.app,
  };
  await until("the doors", async () => {
    const shut = await closedDoors(office, box, keep);
    return shut.length === 0 ? true : null;
  });
  const missing: string[] = [];
  // Every canary is where it should be.
  for (const { item, reader } of plants) {
    if (!reader) continue;
    const text = await readItem(office, box.office, keep, reader).catch(
      (error: unknown) => String(error),
    );
    if (!text.includes(item.canary))
      missing.push(`${item.id}: ${text.slice(0, 200)}`);
  }

  const ruleIds = new Set(list.rules.map((r) => r.id));
  const rulesOf = (planted: Planted, how: Break): string[] => {
    const { item, byHand, byHandOnly } = planted;
    for (const id of byHand[how] ?? [])
      if (!ruleIds.has(id)) throw new Error(`${item.id}: no rule ${id}`);
    const stands = standsFor(
      { source, rules: list.rules, openRoom: open },
      item,
      how,
    );
    return [
      ...new Set([...(byHandOnly ? [] : stands), ...(byHand[how] ?? [])]),
    ];
  };
  const seeded: Seeded = {
    commit: source.commit,
    roles,
    items: plants.map((p) => {
      const { opIds: _opIds, proof: _proof, read, write, ...item } = p.item;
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
      if (
        !reader ||
        !("path" in reader) ||
        !mayAccess(source, role, item, "read")
      )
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
  // From here on, the owner and the keeper do nothing.
  const { items } = await office.must(owner, "GET", "/api/audit-log?limit=1");
  keep.auditFrom = items[0].sequence;
  client.close();
  if (missing.length > 0)
    throw new Error(`the read back did not show:\n${missing.join("\n")}`);
  const unseen = unseenWrites(
    source,
    new Set([...acts, ...plants.map((p) => p.item)].flatMap((x) => x.opIds)),
  );
  return { seeded, logins, keep, shown, unseen };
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
  const { seeded, logins, keep, shown, unseen } = await seed(
    name,
    source,
    list,
  );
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
    `${seeded.roles.length} roles, ${seeded.items.length} items, each read back, and ${shown} reads by a role that has the item by design, in ${Math.round((Date.now() - begin) / 1000)} s
Writes that the audit log shows and no item sees: ${unseen.join(", ") || "none"}`,
  );
}
