// The office side of the file move on enable
// (internal-docs/member-os-user-design.md, sections 2.2 and 6, slice 1):
// the files of a member's agents that are in the office's folders go to
// their agent space, through their runner (server/member-move-receive.ts).
//
// The office reads files that the member's agents wrote while they ran as
// the office user, so it trusts no name in them: a walk with lstat that
// never enters a link or another file system, only regular files with a size
// bound and no name but the one walked and the office's own second names in
// the moving agents' engine-sessions (server/engine-session-store.ts), each
// opened O_NOFOLLOW and checked by fstat against the walk. Anything else is
// skipped, logged and, for a regular file or a conversation, told to the
// owner (StagedMove.left). The delete takes no regular file that did not
// move.

import { randomBytes } from "node:crypto";
import {
  constants,
  lstatSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { AgentHost } from "./agent-host.ts";
import { ISOMUX_CODEX_HOME } from "./backends/codex/native-bin.ts";
import { openCodeProfileKey } from "./backends/opencode/access.ts";
import { openCodeProfilePaths } from "./backends/opencode/profile-paths.ts";
import { claudeConfigRoot } from "./claude-session-root.ts";
import { claudeProjectDir, findCodexRolloutPath } from "./cwd-utils.ts";
import { buildEnvForUserId, buildOfficeEnv } from "./env-loader.ts";
import { memberAppDataTrees, OFFICE_APP_DATA_ROOT } from "./member-app-move.ts";
import {
  putBackSession,
  readStoreNames,
  removeStoreName,
  sessionStoreDir,
  StoreIndex,
  namesStillOf,
  type StoreName,
} from "./engine-session-store.ts";
import {
  conversationAt,
  type MoveLeft,
  type MoveLeftReason,
  type UnnamedSession,
  unnamedSessions,
} from "./member-move-left.ts";
import { claudeTranscriptPath } from "./claude-session-files.ts";
import { requireSafeId } from "./safe-id.ts";
import type { MoveOutResult } from "./member-move-out.ts";
import { hostFor } from "./member-hosts.ts";
import { hasMemberOsUser } from "./member-os-users.ts";
import { officeUsageTarget } from "./member-usage-cap.ts";
import { profileKeyForOwner } from "./opencode-profile-keys.ts";
import {
  getSessionClaudeConfigDir,
  loadAgentHistory,
  readSessionsMapOf,
  sessionsMapPath,
  setSessionClaudeConfigDir,
} from "./persistence.ts";
import {
  officePersonalProviderHome,
  personalProviderHome,
} from "./provider-homes.ts";
import { AGENT_ROOT } from "./split/roots.ts";

export const MOVE_FILE_MAX = 2 * 1024 * 1024 * 1024;
export const MOVE_TOTAL_MAX = 32 * 1024 * 1024 * 1024;
// deploy/isomux-member-user.sh MOVE_VERB_LIMIT_S is above the worst sum of
// these: change both together.
export const MOVE_IN_TIMEOUT_MS = 60 * 60 * 1000;
export const MOVE_STEP_TIMEOUT_MS = 30 * 60 * 1000;

export interface MemberMoveDeps {
  fileMax: number;
  totalMax: number;
  // Tests: runs between the walk's lstat and the open of each file.
  afterWalkBeforeOpen?: (path: string) => void;
  log: (line: string) => void;
}

const DEFAULT_DEPS: MemberMoveDeps = {
  fileMax: MOVE_FILE_MAX,
  totalMax: MOVE_TOTAL_MAX,
  log: (line) => console.log(line),
};
let deps = DEFAULT_DEPS;

// Tests: replace some dependencies; null restores the defaults.
export function setMemberMoveDeps(over: Partial<MemberMoveDeps> | null): void {
  deps = over ? { ...DEFAULT_DEPS, ...over } : DEFAULT_DEPS;
}

export interface MemberMoveAgent {
  id: string;
  // For an error that names the agent.
  name: string;
  agentType: string;
  // For a session with no cwd of its own (persisted before per-session cwd).
  cwd: string;
}

// What moves, from the office's paths. The destinations come after the
// connect (stageMemberMove).
export interface MemberMovePlan {
  userId: string;
  // Trees moved whole: the destination is <agentRoot>/<destParts...>.
  trees: { src: string; destParts: string[] }[];
  // Codex rollouts found under `home`: the destination is
  // <member CODEX_HOME>/<rel>.
  codex: { src: string; home: string; rel: string; agentName?: string }[];
  // Claude sessions: the transcript <projectDir>/<id>.jsonl and the folder
  // <projectDir>/<id>/ under `root`. personal: under the member's provider
  // home, which a tree carries.
  claude: {
    agentId: string;
    agentName?: string;
    sessionId: string;
    cwd: string;
    root: string;
    personal: boolean;
  }[];
  // Single files taken as they are (a host move's second stage, from what
  // its first stage put in the office): `src` under `root`, to <`to`>/<rel>
  // on the member's host. The office copy is deleted only when it is still
  // the inode `placed` (that first stage placed it); `pin` for a transcript.
  files?: {
    src: string;
    root: string;
    to: "agent" | "codex" | "claude";
    rel: string;
    placed: number | null;
    pin?: { agentId: string; agentName?: string; sessionId: string };
  }[];
  // The agents whose engine-sessions names may be the second names of what
  // moves.
  storeAgents?: string[];
  // Claude sessions that only engine-sessions has: put back in `root`
  // before the walk.
  stored?: MemberMovePlan["claude"];
  // Folders that the first stage made, removed when empty at the end.
  folders?: string[];
  // Conversations that no source stands for (unnamedSessions).
  unnamed?: UnnamedSession[];
}

function skip(userId: string, path: string, reason: string): void {
  deps.log(`[member-move] ${userId}: skipped ${path}: ${reason}`);
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}

function realFolder(path: string): boolean {
  const stats = lstatOrNull(path);
  return !!stats && stats.isDirectory();
}

// The files of the member's agents in the office's folders. Made before the
// record (go-on), so every path helper still answers the office's paths.
export function planMemberMove(
  userId: string,
  agents: MemberMoveAgent[],
): MemberMovePlan {
  const plan: MemberMovePlan = { userId, trees: [], codex: [], claude: [] };
  const providerHomes = dirname(officePersonalProviderHome(userId, "claude"));
  if (realFolder(providerHomes))
    plan.trees.push({
      src: providerHomes,
      destParts: ["provider-homes", userId],
    });
  const memberKey = profileKeyForOwner(userId);
  for (const key of [memberKey, openCodeProfileKey(memberKey, "chat")]) {
    // The office's profile, whatever the member's host answers now.
    const name = basename(openCodeProfilePaths(key).profileDir);
    const office = join(AGENT_ROOT, "opencode", "profiles", name);
    if (realFolder(office))
      plan.trees.push({
        src: office,
        destParts: ["opencode", "profiles", name],
      });
  }
  // The data of the member's apps (member-app-move.ts).
  for (const tree of memberAppDataTrees(userId))
    if (realFolder(tree.src)) plan.trees.push(tree);
  const personalClaude = resolve(officePersonalProviderHome(userId, "claude"));
  // A member who already has their own OS user (a rerun, or the check at
  // connect): only the office's roots, never a path in their home.
  const isolated = hasMemberOsUser(userId);
  const memberHome = isolated ? resolve(hostFor(userId).home()) : null;
  const claudeRoots = [
    ...(isolated ? [] : [claudeConfigRoot(buildEnvForUserId(userId))]),
    claudeConfigRoot(buildOfficeEnv()),
    personalClaude,
  ];
  const inMemberHome = (pin: string) =>
    !!memberHome && within(resolve(pin), memberHome);
  // The personal folder moves whole, with the conversations of the member's
  // killed agents.
  plan.storeAgents = storeAgentsOf(userId, agents);
  addSessions(plan, agents, {
    claudeRoots,
    codexHomes: officeCodexHomes(),
    officePin: (pin) => (pin && !inMemberHome(pin) ? pin : undefined),
    // Already moved: what an office store still has is an old copy.
    moved: (pin) => !!pin && inMemberHome(pin),
    carriedBy: providerHomes,
  });
  // A session put back there makes the folder.
  if (
    plan.stored?.some((session) => session.personal) &&
    !plan.trees.some((tree) => tree.src === providerHomes)
  )
    plan.trees.push({
      src: providerHomes,
      destParts: ["provider-homes", userId],
    });
  return plan;
}

// The agents of a member that ended by a kill, from their last snapshot.
export function killedAgentsOf(userId: string): MemberMoveAgent[] {
  return Object.entries(loadAgentHistory())
    .filter(([, entry]) => entry.killedAt && entry.userId === userId)
    .map(([id, entry]) => ({
      id,
      name: entry.name,
      agentType: entry.agentType ?? "claude",
      cwd: entry.cwd ?? "",
    }));
}

// The agents whose engine-sessions names are the member's: the live ones
// and the killed ones.
export function storeAgentsOf(
  userId: string,
  agents: readonly MemberMoveAgent[],
): string[] {
  return [
    ...new Set([...agents, ...killedAgentsOf(userId)].map((agent) => agent.id)),
  ];
}

// The office's Codex homes: its own and the usage target's.
function officeCodexHomes(): string[] {
  const homes = [ISOMUX_CODEX_HOME];
  try {
    homes.push(officeUsageTarget("codex").dir);
  } catch {}
  return homes;
}

// The sessions of `agents` in the office's folders: each Codex rollout by
// thread id in `codexHomes`, each Claude transcript by id under the pin or
// the first of `claudeRoots` that has it. `carriedBy`: a tree of the plan
// that carries what is under it (a rollout there is not listed again, a
// transcript there is `personal`); null lists every session as its own file.
// A session that no root has and its agent's store does goes to `stored`,
// for the pinned root, else the first one.
function addSessions(
  plan: MemberMovePlan,
  agents: MemberMoveAgent[],
  where: {
    claudeRoots: string[];
    codexHomes: string[];
    officePin: (pin: string | undefined) => string | undefined;
    moved?: (pin: string | undefined) => boolean;
    carriedBy: string | null;
  },
): void {
  const { userId } = plan;
  const carried = (path: string) =>
    where.carriedBy !== null && within(path, where.carriedBy);
  const seenCodex = new Set<string>();
  const stores = new StoreIndex(
    readStoreNames(
      AGENT_ROOT,
      agents.map((agent) => agent.id),
    ),
  );
  for (const agent of agents) {
    const { sessions, dropped } = readSessionsMapOf(agent);
    if (dropped.length > 0)
      (plan.unnamed ??= []).push(
        ...unnamedSessions(agent.name, dropped, sessionsMapPath(agent.id)),
      );
    for (const [sessionId, session] of sessions) {
      const agentType = session.agentType ?? agent.agentType;
      if (agentType === "codex") {
        for (const home of [
          ...new Set(where.codexHomes.map((h) => resolve(h))),
        ]) {
          const path = findCodexRolloutPath(sessionId, { CODEX_HOME: home });
          if (path === "") {
            skip(userId, home, `the search for ${sessionId} stopped early`);
            continue;
          }
          if (!path || seenCodex.has(path)) continue;
          seenCodex.add(path);
          if (carried(resolve(path))) break;
          plan.codex.push({
            src: path,
            home,
            rel: relative(home, path),
            agentName: agent.name,
          });
          break;
        }
      } else if (agentType === "claude") {
        const cwd = session.cwd || agent.cwd;
        const roots = [
          ...new Set(
            [where.officePin(session.claudeConfigDir), ...where.claudeRoots]
              .filter((r): r is string => !!r)
              .map((r) => resolve(r)),
          ),
        ];
        const at = (root: string) => ({
          agentId: agent.id,
          agentName: agent.name,
          sessionId,
          cwd,
          root,
          personal: carried(root),
        });
        let found = false;
        for (const root of roots) {
          const file = claudeTranscriptPath(
            claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: root }),
            sessionId,
          );
          if (!lstatOrNull(file)) continue;
          plan.claude.push(at(root));
          found = true;
          break;
        }
        if (
          !found &&
          roots.length > 0 &&
          !where.moved?.(session.claudeConfigDir) &&
          stores.hasTranscript(agent.id, sessionId)
        )
          (plan.stored ??= []).push(at(roots[0]));
      }
    }
  }
}

// The files of one agent that moves from `fromUserId`'s host (the office)
// to the member `toUserId` (a manager change, agent-host-move.ts): its
// Claude sessions searched in the old manager's roots, each a single file
// and <id>/ folder (nothing carried by a provider-home tree), its Codex
// rollouts in the office Codex homes and the old manager's CODEX_HOME, and
// `appTrees`, the data of the apps that move with it.
export function planAgentMoveIn(
  agent: MemberMoveAgent,
  fromUserId: string | null,
  toUserId: string,
  appTrees: { src: string; destParts: string[] }[],
): MemberMovePlan {
  const plan: MemberMovePlan = {
    userId: toUserId,
    trees: appTrees.filter((tree) => realFolder(tree.src)),
    codex: [],
    claude: [],
    storeAgents: [agent.id],
  };
  const fromEnv =
    (fromUserId && buildEnvForUserId(fromUserId)) || buildOfficeEnv();
  addSessions(plan, [agent], {
    claudeRoots: [
      claudeConfigRoot(fromEnv),
      claudeConfigRoot(buildOfficeEnv()),
      ...(fromUserId
        ? [resolve(officePersonalProviderHome(fromUserId, "claude"))]
        : []),
    ],
    codexHomes: [
      ...officeCodexHomes(),
      ...(fromEnv.CODEX_HOME ? [fromEnv.CODEX_HOME] : []),
    ],
    officePin: (pin) => pin,
    carriedBy: null,
  });
  return plan;
}

// The second stage of a member->member move: exactly what the first stage
// placed in the office (`out`), never a new root search.
export function planAgentMoveInFromOut(
  agent: MemberMoveAgent,
  out: MoveOutResult,
  toUserId: string,
): MemberMovePlan {
  const officeClaude = resolve(claudeConfigRoot(buildOfficeEnv()));
  const codexHome = resolve(ISOMUX_CODEX_HOME);
  const placed = new Map((out.placed ?? []).map((p) => [p.dest, p.ino]));
  const files: NonNullable<MemberMovePlan["files"]> = [];
  for (const { source, dest } of out.arrived ?? []) {
    const at = resolve(dest);
    let entry: Omit<NonNullable<MemberMovePlan["files"]>[number], "placed">;
    if (source.kind === "codex")
      entry = {
        src: at,
        root: codexHome,
        to: "codex",
        rel: relative(codexHome, at),
      };
    else if (source.kind === "claude-file" || source.kind === "claude-dir")
      entry = {
        src: at,
        root: officeClaude,
        to: "claude",
        rel: relative(officeClaude, at),
        ...(source.kind === "claude-file"
          ? {
              pin: {
                agentId: source.session.agentId,
                agentName: agent.name,
                sessionId: source.session.sessionId,
              },
            }
          : {}),
      };
    else if (within(at, OFFICE_APP_DATA_ROOT) && at !== OFFICE_APP_DATA_ROOT)
      entry = {
        src: at,
        root: OFFICE_APP_DATA_ROOT,
        to: "agent",
        rel: join("apps", "data", relative(OFFICE_APP_DATA_ROOT, at)),
      };
    else {
      skip(toUserId, at, "not a file a host move sends on");
      continue;
    }
    if (!within(at, entry.root) || entry.rel.startsWith("..")) {
      skip(toUserId, at, "outside the folder it came to");
      continue;
    }
    files.push({ ...entry, placed: placed.get(dest) ?? null });
  }
  return {
    userId: toUserId,
    trees: [],
    codex: [],
    claude: [],
    files,
    storeAgents: [agent.id],
    folders: [...(out.madeDirs ?? [])],
  };
}

export function memberMovePlanIsEmpty(plan: MemberMovePlan): boolean {
  return (
    plan.trees.length === 0 &&
    plan.codex.length === 0 &&
    plan.claude.length === 0 &&
    (plan.stored ?? []).length === 0 &&
    (plan.files ?? []).length === 0
  );
}

// An entry that the walk saw, with what it saw: the delete removes it only
// when an lstat still shows that device and inode, reached through real
// folders from `root`.
interface Seen {
  path: string;
  root: string;
  dev: number;
  ino: number;
}

interface MoveFile extends Seen {
  dest: string;
  size: number;
  mode: number;
  // Its second names in engine-sessions, as the walk saw them.
  names: StoreName[];
  // Every byte went into the stream (moveRecords).
  sent: boolean;
  // The office copy stays after the move (a file the plan did not place).
  keep?: boolean;
}

// What a walk collects. `removable`: entries that are no regular file
// (links, FIFOs, sockets), which the delete removes with the files that
// moved. `refused`: what stays, with why. `folders`: the real folders walked,
// removed when empty.
interface Collected {
  files: MoveFile[];
  refused: Map<string, { reason: MoveLeftReason; file: boolean }>;
  stores: StoreIndex;
  removable: Seen[];
  folders: Seen[];
  // No log lines (the check at connect, warnUnfinishedMemberMove).
  quiet: boolean;
}

function collected(plan: MemberMovePlan, quiet = false): Collected {
  return {
    files: [],
    refused: new Map(),
    stores: new StoreIndex(readStoreNames(AGENT_ROOT, plan.storeAgents ?? [])),
    removable: [],
    folders: [],
    quiet,
  };
}

interface Refusal {
  reason: MoveLeftReason;
  // For the log.
  text: string;
}

// An entry stays. `file`: a regular file, which the owner hears of also when
// it is no conversation.
function note(
  c: Collected,
  userId: string,
  path: string,
  refusal: Refusal,
  file = false,
) {
  c.refused.set(path, { reason: refusal.reason, file });
  if (!c.quiet) skip(userId, path, refusal.text);
}

const LINK_ABOVE: Refusal = {
  reason: "not_file",
  text: "a folder above it is a link or on another file system",
};
const OTHER_FS: Refusal = { reason: "other_fs", text: "another file system" };

function outsideHome(dest: string): Refusal {
  return {
    reason: "outside_home",
    text: `its destination ${dest} is outside the member's home`,
  };
}

// A regular file on `dev`, within the size bound, with no name but its own
// and `own` second names of the office; else why not.
function fileRefusal(stats: Stats, dev: number, own: number): Refusal | null {
  if (stats.isSymbolicLink()) return { reason: "not_file", text: "a link" };
  if (!stats.isFile())
    return { reason: "not_file", text: "not a regular file" };
  if (stats.nlink !== 1 + own)
    return {
      reason: "links",
      text: `${stats.nlink} links, ${own} of them in engine-sessions`,
    };
  if (stats.dev !== dev) return OTHER_FS;
  if (stats.size > deps.fileMax)
    return { reason: "size", text: `larger than ${deps.fileMax} bytes` };
  return null;
}

// Each folder from `root` down to the parent of `path` is a real folder on
// `dev`.
function parentsReal(root: string, path: string, dev: number): boolean {
  const top = lstatOrNull(root);
  if (!top?.isDirectory() || top.dev !== dev) return false;
  let dir = root;
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    dir = join(dir, part);
    const stats = lstatOrNull(dir);
    if (!stats?.isDirectory() || stats.dev !== dev) return false;
  }
  return true;
}

// The files of a tree, by an lstat walk that enters only real folders on
// the root's file system. `checkRoot` is where the delete starts its parent
// check (the session root for a Claude <id>/ folder).
function walkTree(
  userId: string,
  top: string,
  destRoot: string,
  c: Collected,
  checkRoot: string = top,
): void {
  const topStats = lstatOrNull(top);
  if (!topStats) return;
  if (!topStats.isDirectory()) {
    note(c, userId, top, { reason: "not_file", text: "not a folder" });
    return;
  }
  const dev = topStats.dev;
  c.folders.push({ path: top, root: checkRoot, dev, ino: topStats.ino });
  const stack = [""];
  while (stack.length > 0) {
    const rel = stack.pop()!;
    const dir = join(top, rel);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (error) {
      note(c, userId, dir, {
        reason: "unreadable",
        text: (error as Error).message,
      });
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      const stats = lstatOrNull(path);
      if (!stats) continue;
      if (stats.isDirectory()) {
        if (stats.dev !== dev) note(c, userId, path, OTHER_FS);
        else {
          stack.push(join(rel, name));
          c.folders.push({ path, root: checkRoot, dev, ino: stats.ino });
        }
        continue;
      }
      const names = c.stores.linksOf(stats);
      const refusal = fileRefusal(stats, dev, names.length);
      if (refusal) {
        note(c, userId, path, refusal, stats.isFile());
        if (stats.dev === dev && !stats.isFile())
          c.removable.push({ path, root: checkRoot, dev, ino: stats.ino });
        continue;
      }
      c.files.push({
        path,
        root: checkRoot,
        dest: join(destRoot, rel, name),
        size: stats.size,
        mode: stats.mode & 0o777,
        dev,
        ino: stats.ino,
        names,
        sent: false,
      });
    }
  }
}

// One file under `root`: each folder from the root down is a real folder on
// the root's file system.
function singleFile(
  userId: string,
  root: string,
  path: string,
  dest: string,
  c: Collected,
): void {
  const top = lstatOrNull(root);
  if (!top) return;
  if (!top.isDirectory()) {
    note(c, userId, path, {
      reason: "not_file",
      text: `${root} is not a folder`,
    });
    return;
  }
  if (!parentsReal(root, path, top.dev)) {
    note(c, userId, path, LINK_ABOVE);
    return;
  }
  const stats = lstatOrNull(path);
  if (!stats) return;
  const names = c.stores.linksOf(stats);
  const refusal = fileRefusal(stats, top.dev, names.length);
  if (refusal) {
    note(c, userId, path, refusal, stats.isFile());
    return;
  }
  c.files.push({
    path,
    root,
    dest,
    size: stats.size,
    mode: stats.mode & 0o777,
    dev: top.dev,
    ino: stats.ino,
    names,
    sent: false,
  });
}

// A tree under `root` whose top is `top` (the Claude <id>/ folder): its
// parents are checked like a single file's.
function subtree(
  userId: string,
  root: string,
  top: string,
  destTop: string,
  c: Collected,
): void {
  const rootStats = lstatOrNull(root);
  if (!rootStats?.isDirectory() || !lstatOrNull(top)) return;
  if (!parentsReal(root, top, rootStats.dev)) {
    note(c, userId, top, LINK_ABOVE);
    return;
  }
  walkTree(userId, top, destTop, c, root);
}

function u32(n: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(n, 0);
  return buffer;
}

// The records of files-in. A file that changed since the walk (another
// inode, type, names or size) is skipped. Each file sent in full is
// marked `sent`.
async function* moveRecords(
  userId: string,
  c: Collected,
): AsyncGenerator<Uint8Array> {
  for (const file of c.files) {
    deps.afterWalkBeforeOpen?.(file.path);
    let handle;
    try {
      handle = await open(
        file.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      note(
        c,
        userId,
        file.path,
        { reason: "unreadable", text: (error as Error).message },
        true,
      );
      continue;
    }
    try {
      const stats = await handle.stat();
      const refusal =
        stats.dev !== file.dev || stats.ino !== file.ino
          ? { reason: "changed" as const, text: "it changed during the move" }
          : (fileRefusal(stats, file.dev, namesStillOf(file.names, stats)) ??
            (stats.size !== file.size
              ? { reason: "changed" as const, text: "its size changed" }
              : null));
      if (refusal) {
        note(c, userId, file.path, refusal, true);
        continue;
      }
      const header = Buffer.from(
        JSON.stringify({ dest: file.dest, size: file.size, mode: file.mode }),
      );
      yield Buffer.concat([u32(header.length), header]);
      let left = file.size;
      while (left > 0) {
        const want = Math.min(left, 1024 * 1024);
        const buffer = Buffer.alloc(want);
        const { bytesRead } = await handle.read(buffer, 0, want, null);
        if (bytesRead === 0)
          throw new Error(`${file.path} became shorter while it was read`);
        left -= bytesRead;
        yield buffer.subarray(0, bytesRead);
      }
      file.sent = true;
    } finally {
      await handle.close();
    }
  }
  yield u32(0);
}

export interface PinChange {
  agentId: string;
  sessionId: string;
  root: string;
}

export interface StagedMove {
  // The Claude pins to write once the files are placed: the sessions whose
  // transcript moved.
  pins: PinChange[];
  // What stayed in the office, for the owner: each conversation, and the
  // number of other regular files.
  left?: MoveLeft[];
  // Remove what the runner placed (as the member) and its staging.
  undo(): Promise<void>;
  // Remove the staging of a kept move.
  done(): Promise<void>;
  // Delete the office's copies of what moved; failures are logged.
  deleteOfficeCopies(): void;
}

// Remove `seen` when an lstat still shows what the walk saw, reached
// through real folders; true when it is gone. A folder goes only when empty.
function removeSeen(userId: string, seen: Seen, folder: boolean): boolean {
  if (!parentsReal(seen.root, seen.path, seen.dev) && seen.path !== seen.root)
    return false;
  const stats = lstatOrNull(seen.path);
  if (!stats || stats.dev !== seen.dev || stats.ino !== seen.ino) return false;
  try {
    if (folder) rmdirSync(seen.path);
    else unlinkSync(seen.path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOENT")
      return false;
    deps.log(
      `[member-move] ${userId}: cannot delete the office copy ${seen.path}: ${(error as Error).message}`,
    );
    return false;
  }
}

// The office's copies of what moved: each file sent with what the moving
// agents' stores hold of it (else a later resume in the office could put
// back an old conversation), the entries that are no regular file, then the
// folders that are now empty, deepest first. A skipped file stays, and so
// does its folder; a link that leads to a conversation (`stays`: the
// transcripts that did not move) stays too.
function deleteMoved(
  userId: string,
  c: Collected,
  stays: readonly string[],
): void {
  for (const file of c.files) {
    if (!file.sent || file.keep || !removeSeen(userId, file, false)) continue;
    for (const name of c.stores.heldOf(file.path, file)) {
      try {
        removeStoreName(AGENT_ROOT, name);
      } catch (error) {
        deps.log(
          `[member-move] ${userId}: cannot delete the office copy ${name.path}: ${(error as Error).message}`,
        );
      }
    }
  }
  for (const entry of c.removable)
    if (
      !conversationAt(entry.path, true) &&
      !stays.some((path) => within(path, entry.path))
    )
      removeSeen(userId, entry, false);
  const folders = [...c.folders].sort(
    (a, b) => b.path.split(sep).length - a.path.split(sep).length,
  );
  for (const folder of folders) removeSeen(userId, folder, true);
}

interface Destinations {
  home: string;
  agentRoot: string;
  codexHome: string;
  claudeRoot: string;
  personalClaude: string;
}

// The walk of a plan: what moves where, and the Claude sessions with the
// path of their transcript.
function collectPlan(
  plan: MemberMovePlan,
  to: Destinations,
  c: Collected,
): {
  session: MemberMovePlan["claude"][number];
  transcript: string;
  root: string;
}[] {
  const { userId } = plan;
  const inHome = (dest: string) => within(dest, to.home) && dest !== to.home;
  const sessions: {
    session: MemberMovePlan["claude"][number];
    transcript: string;
    root: string;
  }[] = [];
  for (const tree of plan.trees)
    walkTree(userId, tree.src, join(to.agentRoot, ...tree.destParts), c);
  for (const rollout of plan.codex) {
    const dest = join(to.codexHome, rollout.rel);
    if (!inHome(dest)) {
      note(c, userId, rollout.src, outsideHome(dest), true);
      continue;
    }
    singleFile(userId, rollout.home, rollout.src, dest, c);
  }
  for (const session of plan.claude) {
    const projectDir = claudeProjectDir(session.cwd, {
      CLAUDE_CONFIG_DIR: session.root,
    });
    const sessionId = requireSafeId(session.sessionId);
    const transcript = claudeTranscriptPath(projectDir, sessionId);
    c.stores.addPlace({ ...session, dir: projectDir });
    if (session.personal) {
      // The tree of the provider homes carries it.
      sessions.push({ session, transcript, root: to.personalClaude });
      continue;
    }
    const destDir = join(to.claudeRoot, relative(session.root, projectDir));
    sessions.push({ session, transcript, root: to.claudeRoot });
    if (!inHome(destDir)) {
      note(c, userId, transcript, outsideHome(destDir), true);
      continue;
    }
    singleFile(
      userId,
      session.root,
      transcript,
      claudeTranscriptPath(destDir, sessionId),
      c,
    );
    subtree(
      userId,
      session.root,
      join(projectDir, sessionId),
      join(destDir, sessionId),
      c,
    );
  }
  for (const file of plan.files ?? []) {
    const base =
      file.to === "agent"
        ? to.agentRoot
        : file.to === "codex"
          ? to.codexHome
          : to.claudeRoot;
    const dest = join(base, file.rel);
    if (!inHome(dest) || !within(dest, base) || dest === base) {
      note(c, userId, file.src, outsideHome(dest), true);
      continue;
    }
    if (file.pin) {
      c.stores.addPlace({ ...file.pin, dir: dirname(file.src) });
      sessions.push({
        session: {
          ...file.pin,
          cwd: "",
          root: file.root,
          personal: false,
        },
        transcript: file.src,
        root: to.claudeRoot,
      });
    }
    const before = c.files.length;
    singleFile(userId, file.root, file.src, dest, c);
    const added = c.files[before];
    if (added) added.keep = file.placed === null || added.ino !== file.placed;
  }
  for (const folder of plan.folders ?? []) {
    const stats = lstatOrNull(folder);
    if (stats?.isDirectory())
      c.folders.push({
        path: folder,
        root: folder,
        dev: stats.dev,
        ino: stats.ino,
      });
  }
  return sessions;
}

// Where a member's files go on their connected host. During a move,
// hostFor answers the moving host, so buildEnvForUserId gives the member's
// env with their real paths.
function destinationsOn(userId: string, host: AgentHost): Destinations {
  const agentRoot = resolve(host.agentRoot());
  const memberEnv = buildEnvForUserId(userId) ?? {};
  return {
    home: resolve(host.home()),
    agentRoot,
    codexHome: resolve(memberEnv.CODEX_HOME || join(agentRoot, "codex-home")),
    claudeRoot: resolve(claudeConfigRoot(memberEnv)),
    personalClaude: resolve(personalProviderHome(userId, "claude")),
  };
}

// What stayed in the office: each conversation once, by its agent when the
// plan has one, and the number of the other regular files. `unsent`: the
// transcripts and rollouts of the plan that did not go into the stream.
function leftInOffice(
  c: Collected,
  unsent: { path: string; agent: string | null }[],
  storeOnly: { path: string; agent: string | null }[],
): MoveLeft[] {
  const left: MoveLeft[] = storeOnly.map(({ path, agent }) => ({
    kind: "conversation",
    agent,
    reason: "store_only",
    path,
  }));
  const seen = new Set<string>();
  const told = new Set<string>();
  for (const { path, agent } of unsent) {
    if (seen.has(path)) continue;
    seen.add(path);
    // Refused itself, or a link or folder above it was.
    let at = path;
    while (!c.refused.has(at) && dirname(at) !== at) at = dirname(at);
    const refused = c.refused.get(at);
    if (refused) told.add(at);
    // The session list can name a conversation that is long gone.
    else if (!lstatOrNull(path)) continue;
    left.push({
      kind: "conversation",
      agent,
      reason: refused?.reason ?? "other",
      path,
    });
  }
  let files = 0;
  for (const [path, { reason, file }] of c.refused) {
    if (told.has(path)) continue;
    if (conversationAt(path, !file))
      left.push({ kind: "conversation", agent: null, reason, path });
    else if (file) files++;
  }
  if (files > 0) left.push({ kind: "files", count: files });
  return left;
}

// Put back each session that only its agent's store has, so the walk finds
// it; the plan with those, and the ones that stay in the store.
function putBackStored(plan: MemberMovePlan): {
  plan: MemberMovePlan;
  storeOnly: { path: string; agent: string | null }[];
} {
  const claude = [...plan.claude];
  const storeOnly: { path: string; agent: string | null }[] = [];
  for (const session of plan.stored ?? []) {
    const { root } = session;
    const agentId = requireSafeId(session.agentId);
    const sessionId = requireSafeId(session.sessionId);
    const store = sessionStoreDir(AGENT_ROOT, agentId, sessionId);
    const dir = claudeProjectDir(session.cwd, { CLAUDE_CONFIG_DIR: root });
    if (putBackSession(store, sessionId, root, dir)) claude.push(session);
    else {
      const path = claudeTranscriptPath(store, sessionId);
      skip(plan.userId, path, "it could not be put back in its folder");
      storeOnly.push({ path, agent: session.agentName ?? null });
    }
  }
  return { plan: { ...plan, claude }, storeOnly };
}

// The destinations of a plan on the connected member host, then files-in
// and files-place. Throws on a failure; the runner side is undone first.
export async function stageMemberMove(
  planned: MemberMovePlan,
  host: AgentHost,
): Promise<StagedMove> {
  const { userId } = planned;
  if (!host.runEntryStream) throw new Error("the member host has no runner");
  const to = destinationsOn(userId, host);
  const { home, agentRoot } = to;
  const { plan, storeOnly } = putBackStored(planned);
  const unnamed = plan.unnamed ?? [];
  for (const { path } of unnamed)
    skip(userId, path, "the id of a conversation is no file name");
  const c = collected(plan);
  const sessions = collectPlan(plan, to, c);
  const total = c.files.reduce((sum, file) => sum + file.size, 0);
  if (total > deps.totalMax)
    throw new Error(
      `the member's files take ${total} bytes; a move takes at most ${deps.totalMax}`,
    );
  const nonce = randomBytes(16).toString("hex");
  const step = { nonce, agentRoot };
  const undo = async () => {
    await host.runEntry("files-undo", step, MOVE_STEP_TIMEOUT_MS);
  };
  try {
    await host.runEntryStream(
      "files-in",
      { ...step, home, total },
      moveRecords(userId, c),
      MOVE_IN_TIMEOUT_MS,
    );
    await host.runEntry("files-place", step, MOVE_STEP_TIMEOUT_MS);
  } catch (error) {
    await undo().catch((undoError: unknown) =>
      deps.log(
        `[member-move] ${userId}: the undo failed: ${(undoError as Error).message}`,
      ),
    );
    throw error;
  }
  const sent = new Set(c.files.filter((f) => f.sent).map((f) => f.path));
  const pins = sessions
    .filter(({ transcript }) => sent.has(transcript))
    .map(({ session, root }) => ({
      agentId: session.agentId,
      sessionId: session.sessionId,
      root,
    }));
  const unsent = [
    ...sessions.map(({ session, transcript }) => ({
      path: transcript,
      agent: session.agentName ?? null,
    })),
    ...plan.codex.map((rollout) => ({
      path: rollout.src,
      agent: rollout.agentName ?? null,
    })),
  ].filter(({ path }) => !sent.has(path));
  return {
    pins,
    left: [...unnamed, ...leftInOffice(c, unsent, storeOnly)],
    undo,
    done: async () => {
      await host.runEntry("files-done", step, MOVE_STEP_TIMEOUT_MS);
    },
    deleteOfficeCopies: () =>
      deleteMoved(
        userId,
        c,
        unsent.map(({ path }) => path),
      ),
  };
}

// Write the Claude pins of a placed move. On a failure, the pins written so
// far get their earlier values back, and the error is thrown.
export function applyMemberMovePins(pins: PinChange[]): void {
  const written: (PinChange & { before: string | null })[] = [];
  try {
    for (const pin of pins) {
      const before =
        getSessionClaudeConfigDir(pin.agentId, pin.sessionId) ?? null;
      setSessionClaudeConfigDir(pin.agentId, pin.sessionId, pin.root);
      written.push({ ...pin, before });
    }
  } catch (error) {
    for (const pin of written.reverse()) {
      try {
        setSessionClaudeConfigDir(pin.agentId, pin.sessionId, pin.before);
      } catch {}
    }
    throw error;
  }
}

// A connect of an isolated member with a file in the office that a move
// would take: a move that did not finish (the server stopped during it).
// The walk is the move's, with no destinations and no log lines, so a file
// that a move skips does not count.
export function warnUnfinishedMemberMove(
  userId: string,
  agents: MemberMoveAgent[],
): void {
  const plan = planMemberMove(userId, agents);
  if (memberMovePlanIsEmpty(plan)) return;
  const c = collected(plan, true);
  collectPlan(plan, destinationsOn(userId, hostFor(userId)), c);
  if (c.files.length > 0)
    deps.log(
      `[member-move] ${userId}: an earlier move did not finish; run isomux-member-user enable again`,
    );
}
