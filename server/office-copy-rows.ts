// The rows of the page "Finish the copy" (task 63490736): what the old office
// had (copy-setup.json) against what this office has now. Pure.

import type { CopyOwner, CopyRow } from "../shared/office-copy.ts";
import type { CopySetupFile } from "./office-copy-pause.ts";
import type { CopyBot, CopySetup } from "./office-copy-setup.ts";

/** A schedule, app or webhook that is here now. */
export interface CopyLiveWork {
  /** A schedule's or webhook's id; an app's name. */
  id: string;
  /** Its member, or null. */
  userId: string | null;
  on: boolean;
  /** Apps only: with the name, one registration. */
  createdAt?: number;
}

/** This office now. */
export interface CopyLive {
  /** collectCopySetup over this office. Its `providers` are not read. */
  names: CopySetup;
  /** The secrets that wait for a value. */
  emptySecrets: { owner: CopyOwner; name: string }[];
  /** Whether each provider that a row asks for is signed in, from the source
   *  of the Model providers page (a member with their own OS user too). */
  signedIn: { owner: CopyOwner; id: string }[];
  companySignInOn: boolean;
  schedules: CopyLiveWork[];
  apps: CopyLiveWork[];
  webhooks: CopyLiveWork[];
  /** The live agents: name and folder. */
  agents: { id: string; name: string; cwd: string }[];
  /** The folders of the file that exist now. */
  existingFolders: string[];
  /** The members whose OS user is not set up here yet. */
  copiedMembers: string[];
  /** The live members. A row of nobody goes; work of nobody is the
   *  office's. */
  userIds: string[];
}

const OFFICE: CopyOwner = { kind: "office" };
const user = (userId: string): CopyOwner => ({ kind: "user", userId });
const keyOf = (owner: CopyOwner) =>
  owner.kind === "office" ? "office" : owner.userId;
const sameOwner = (a: CopyOwner, b: CopyOwner) => keyOf(a) === keyOf(b);

const BOT_KIND = {
  discord: "discord-bot",
  telegram: "telegram-bot",
  whatsapp: "whatsapp",
  gmail: "gmail",
} as const;

const row = (
  kind: CopyRow["kind"],
  owner: CopyOwner,
  name: string,
  more: Partial<CopyRow> = {},
): CopyRow => ({
  id: `${kind}:${keyOf(owner)}:${name}`,
  kind,
  owner,
  name,
  ...more,
});

const botRow = (bot: CopyBot, agentName: (id: string) => string) =>
  row(BOT_KIND[bot.app], user(bot.userId), bot.name, {
    routes: bot.routes.map((r) => ({
      place: r.place,
      agent: agentName(r.agentId),
    })),
  });

/** Every row that the file can give, closed or not, in the page's order.
 *  Without `live`, a schedule, app or webhook is the office's. */
export function everyCopyRow(file: CopySetupFile, live?: CopyLive): CopyRow[] {
  const { setup, paused } = file;
  const names = new Map(live?.agents.map((a) => [a.id, a.name]));
  const members = live && new Set(live.userIds);
  const work = (
    kind: "schedule" | "app" | "webhook",
    target: string,
    name: string,
    now: CopyLiveWork | undefined,
  ): CopyRow => ({
    id: `${kind}:${target}`,
    kind,
    owner: now?.userId && members?.has(now.userId) ? user(now.userId) : OFFICE,
    name,
    target,
  });
  const named = (
    kind: "api-token" | "browser" | "computer",
    all: { userId: string; names: string[] }[],
  ) => all.map((one) => row(kind, user(one.userId), "", { names: one.names }));
  const bots = (app: CopyBot["app"]) =>
    setup.bots
      .filter((bot) => bot.app === app)
      .map((bot) => botRow(bot, (id) => names.get(id) ?? id));
  const rows = [
    ...setup.secrets.flatMap(({ owner, shapes }) =>
      shapes.map((s) => row("secret", owner, s.name)),
    ),
    ...setup.variables.flatMap(({ owner, names: all }) =>
      all.map((name) => row("variable", owner, name)),
    ),
    ...setup.mcpServers.flatMap(({ owner, servers }) =>
      servers.map((mcp) => row("mcp-server", owner, mcp.name, { mcp })),
    ),
    ...setup.providers.flatMap(({ owner, ids }) =>
      ids.map((id) => row("provider", owner, id)),
    ),
    ...(setup.mail ? [row("mail", OFFICE, "")] : []),
    ...(setup.companySignIn ? [row("company-sign-in", OFFICE, "")] : []),
    ...bots("discord"),
    ...bots("telegram"),
    ...bots("whatsapp"),
    ...bots("gmail"),
    ...setup.pagerWebhooks.map((id) => row("pager-webhook", user(id), "")),
    ...named("api-token", setup.apiTokens),
    ...named("browser", setup.browsers),
    ...named("computer", setup.computers),
    ...paused.schedules.map((s) =>
      work("schedule", s.id, s.name, live && find(live.schedules, s.id)),
    ),
    ...paused.apps.map((a) => ({
      ...work(
        "app",
        a.name,
        a.name,
        live && find(live.apps, a.name, a.createdAt),
      ),
      ...(a.public ? { wasPublic: true as const } : {}),
    })),
    ...paused.webhooks.map((w) =>
      work("webhook", w.id, w.name, live && find(live.webhooks, w.id)),
    ),
    ...(file.folders ?? []).map((f) =>
      row("folder", f.owner, f.path, {
        names: agentsIn(f, live).map((a) => a.name),
      }),
    ),
    ...(live?.copiedMembers ?? file.osUsers ?? [])
      .filter((id) => !members || members.has(id))
      .map((id) => row("os-user", OFFICE, id)),
  ];
  // Two bots of one name give one row.
  const once = new Map(rows.map((r) => [r.id, r]));
  return [...once.values()].filter(
    (r) => !members || r.owner.kind === "office" || members.has(r.owner.userId),
  );
}

const find = (all: CopyLiveWork[], id: string, createdAt?: number) =>
  all.find((one) => one.id === id && one.createdAt === createdAt);

const agentsIn = (
  folder: { path: string; agentIds: string[] },
  live: CopyLive | undefined,
) =>
  (live?.agents ?? []).filter(
    (a) => folder.agentIds.includes(a.id) && a.cwd === folder.path,
  );

/** The open rows of everyone, and the ids that are done now and not yet in
 *  `closed`. The order is fixed: by kind, then as the old office listed. */
export function copyRows(
  file: CopySetupFile,
  live: CopyLive,
): { open: CopyRow[]; done: string[] } {
  const closed = new Set(file.closed);
  const open: CopyRow[] = [];
  const done: string[] = [];
  const rows = everyCopyRow(file, live);
  const byBot = rowsEndedByBots(file, live, rows);
  for (const one of rows) {
    if (closed.has(one.id)) continue;
    if (byBot.has(one.id) || isDone(file, live, one)) done.push(one.id);
    else open.push(one);
  }
  // A row that is there no more: its member is gone, or their OS user is set
  // up. It closes too, so a list with nothing open is known by the file alone.
  const seen = new Set([...closed, ...done, ...open.map((r) => r.id)]);
  for (const { id } of everyCopyRow(file)) if (!seen.has(id)) done.push(id);
  return { open, done };
}

function isDone(file: CopySetupFile, live: CopyLive, r: CopyRow): boolean {
  const { names } = live;
  const mine = (all: { userId: string }[]) =>
    all.some((one) => one.userId === keyOf(r.owner));
  const ended = (now: CopyLiveWork | undefined) => !now || now.on;
  switch (r.kind) {
    case "secret":
      return !live.emptySecrets.some(
        (s) => s.name === r.name && sameOwner(s.owner, r.owner),
      );
    case "variable":
      return names.variables.some(
        (v) => sameOwner(v.owner, r.owner) && v.names.includes(r.name),
      );
    case "mcp-server":
      return names.mcpServers.some(
        (m) =>
          sameOwner(m.owner, r.owner) &&
          m.servers.some((s) => s.name === r.name),
      );
    case "provider":
      return live.signedIn.some(
        (p) => p.id === r.name && sameOwner(p.owner, r.owner),
      );
    case "mail":
      return names.mail;
    case "company-sign-in":
      return live.companySignInOn;
    case "pager-webhook":
      return names.pagerWebhooks.includes(keyOf(r.owner));
    case "api-token":
      return mine(names.apiTokens);
    case "browser":
      return mine(names.browsers);
    case "computer":
      return mine(names.computers);
    case "schedule":
      return ended(find(live.schedules, r.target!));
    case "app": {
      const was = file.paused.apps.find((a) => a.name === r.target);
      return ended(find(live.apps, r.target!, was?.createdAt));
    }
    case "webhook":
      return ended(find(live.webhooks, r.target!));
    case "folder":
      return r.names?.length === 0 || live.existingFolders.includes(r.name);
    // Bots: rowsEndedByBots. An os-user row is there only while it is open.
    case "discord-bot":
    case "telegram-bot":
    case "whatsapp":
    case "gmail":
    case "os-user":
      return false;
  }
}

/** Each bot that a member has now ends one row of theirs: the one of its name
 *  first, else the oldest. One that ended a row before ends no other. */
function rowsEndedByBots(
  file: CopySetupFile,
  live: CopyLive,
  rows: CopyRow[],
): Set<string> {
  const closed = new Set(file.closed);
  const skipped = new Set(file.skipped);
  const ended = new Set<string>();
  const slots = new Map<string, CopyRow[]>();
  const slotOf = (kind: string, userId: string) => `${kind}:${userId}`;
  for (const r of rows)
    if (Object.values<string>(BOT_KIND).includes(r.kind)) {
      const slot = slotOf(r.kind, keyOf(r.owner));
      slots.set(slot, [...(slots.get(slot) ?? []), r]);
    }
  for (const [slot, mine] of slots) {
    const names = live.names.bots
      .filter((bot) => slotOf(BOT_KIND[bot.app], bot.userId) === slot)
      .map((bot) => bot.name);
    const used = mine.filter((r) => closed.has(r.id) && !skipped.has(r.id));
    const open = mine.filter((r) => !closed.has(r.id));
    const byName = [
      ...open.filter((r) => names.includes(r.name)),
      ...open.filter((r) => !names.includes(r.name)),
    ];
    for (const r of byName.slice(0, Math.max(0, names.length - used.length)))
      ended.add(r.id);
  }
  return ended;
}
