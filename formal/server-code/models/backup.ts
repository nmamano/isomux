// What a restore of a backup copy brings back: the real exclusions of server/backup.ts, the real first boot of a restored copy, the real lock,
// the real archive of a removed member and the real secret store. The records of the other credentials are plain files with their real names.
// The TLA+ original is formal/backup-restore/BackupRestore.tla.
import { exclusionTest } from "../../../server/backup.ts";
import { STATE_ROOT } from "../../../server/config.ts";
import {
  endSignInsOfRestoredCopy,
  RESTORED_MARKER_FILE,
  restoredMarkerBody,
} from "../../../server/restored-copy.ts";
import {
  lockMarkerBody,
  quarantineCredentials,
  readLockState,
  unlockStateMarker,
  writeStateMarker,
} from "../../../server/lockdown.ts";
import {
  archiveRemovedMember,
  dropRemovedMember,
  getRemovedMember,
  purgeExpiredRemovedMembers,
  readArchivedConnections,
  reconcileRemovedMembers,
  restoreArchivedFiles,
} from "../../../server/removed-members.ts";
import { createSecretStore } from "../../../server/secret-store.ts";
import { memberOsUserStateAt } from "../../../server/member-os-users.ts";
import { disk } from "../stand-ins/fs.ts";

// The configuration.
const KINDS: string = "session link apiToken secret email";
const MEMBER: boolean = false;
const AGENT: boolean = false;
const LOCK: boolean = false;
const ROOT_INSTALL: boolean = false;
const SEE_GAPS: string = ""; // a known gap that a rule no longer excuses

type Kind =
  | "session"
  | "link"
  | "apiToken"
  | "email"
  | "browser"
  | "computer"
  | "appSession"
  | "secret"
  | "agentToken"
  | "code";
type Level = "chat" | "standard" | "privileged";
const FILE_OF: Record<string, string> = {
  session: "sessions.json",
  link: "invites.json",
  apiToken: "api-tokens.json",
  email: "mail/member-emails.json",
  browser: "browser-connections.json",
  computer: "computers.json",
  appSession: "app-sessions.json",
};
const MEMORY = ["agentToken", "code"];
const USER = "u1";
const at = (name: string) => `${STATE_ROOT}/${name}`;
const ROOT_MARKER = "/etc/isomux/lockdown";
const now = () => new Date(1);
const secrets = createSecretStore(STATE_ROOT);

const put = (name: string, text: string) => {
  disk.files = { ...disk.files, [at(name)]: text };
};
const read = (name: string) => disk.files[at(name)] ?? null;
put("users.json", "owner");
put("agents.json", "standard");

let memory: Record<string, boolean> = {};
let minted: Kind[] = [];
let ended: Kind[] = [];
let deleted = false;
let onPurpose = false; // an owner restored the member in the app since the delete; a copy holds it
let beforeDelete: Kind[] = [];
let osUser: "none" | "open" | "closed" = "none"; // on the box
let lockedOnce = false;
let beforeLock: Kind[] = [];
let copy: { files: Record<string, string>; onPurpose: boolean } | null = null;
let restored = false;
// What held just before the last restore, only until the next step.
let before: {
  level: string;
  role: string;
  runsAs: string;
  isolated: boolean;
  locked: boolean;
  rootMark: boolean;
} | null = null;

const isLocked = () => readLockState(STATE_ROOT).locked;
const isActive = () => read("users.json") !== null;
const isLive = (kind: Kind) =>
  MEMORY.includes(kind)
    ? memory[kind] === true
    : kind === "secret"
      ? secrets.readSecretValues({ kind: "user", userId: USER }, "KEY") !== null
      : read(FILE_OF[kind]) === "live";
const works = (kind: Kind): boolean =>
  minted.includes(kind) &&
  isLive(kind) &&
  isActive() &&
  !isLocked() &&
  (kind !== "appSession" || isLive("session"));
const isIsolated = () =>
  memberOsUserStateAt(STATE_ROOT)(USER).kind === "isolated";
// The boot runs the agent as the record and the box say.
const runsAs = () =>
  !isIsolated() ? "office" : osUser === "open" ? "member" : "nobody";

const step = (allowed: boolean, make: () => void) => {
  if (!allowed) return;
  before = null;
  make();
};
const stop = (kind: Kind) => {
  if (!isLive(kind)) return;
  if (MEMORY.includes(kind)) memory = { ...memory, [kind]: false };
  else if (kind === "secret")
    secrets.remove({ kind: "user", userId: USER }, "KEY");
  else put(FILE_OF[kind], "ended");
  if (!ended.includes(kind)) ended = [...ended, kind].sort();
};
const uses = (kind: Kind) => KINDS.split(" ").includes(kind);

export const mint = (kind: Kind) =>
  step(
    uses(kind) &&
      !isLocked() &&
      isActive() &&
      !minted.includes(kind) &&
      (kind !== "appSession" || isLive("session")),
    () => {
      minted = [...minted, kind].sort();
      if (MEMORY.includes(kind)) memory = { ...memory, [kind]: true };
      else if (kind === "secret")
        secrets.create(
          { kind: "user", userId: USER },
          {
            name: "KEY",
            value: "value-u1",
            hosts: ["api.x"],
            form: { kind: "authorization" },
          },
        );
      else put(FILE_OF[kind], "live");
    },
  );
export const endOne = (kind: Kind) =>
  step(uses(kind) && !isLocked() && isLive(kind), () => stop(kind));
const REVOKED: Kind[] = [
  "session",
  "link",
  "email",
  "browser",
  "computer",
  "code",
];
export const adminRevoke = () =>
  step(!isLocked() && isActive() && REVOKED.some(isLive), () => {
    for (const kind of REVOKED) stop(kind);
  });

// The member's delete (server/office-users-routes.ts): the archive first, then what is live.
const member = (role: string) => ({
  user: { id: USER, name: USER, role },
  removedAt: 1,
  removedBy: "o",
  heirId: null,
  heirName: null,
  passed: { agentIds: [], killedAgentIds: [], cronjobIds: [], webhookIds: [] },
});
export const deleteMember = () =>
  step(MEMBER && !isLocked() && isActive() && !deleted, () => {
    beforeDelete = minted;
    archiveRemovedMember(member(read("users.json")!) as never, {
      secrets: secrets.exportShapes(USER, []),
      mcpServers: [],
    });
    for (const kind of KINDS.split(" ") as Kind[]) stop(kind);
    const { [at("users.json")]: _gone, ...rest } = disk.files;
    disk.files = rest;
    deleted = true;
    onPurpose = false;
  });
export const restoreMember = () =>
  step(MEMBER && !isLocked() && getRemovedMember(USER) !== null, () => {
    const role = getRemovedMember(USER)!.user.role;
    secrets.importShapes(USER, readArchivedConnections(USER).secrets);
    restoreArchivedFiles(USER);
    put("users.json", role);
    dropRemovedMember(USER);
    onPurpose = true;
  });
export const purge = () =>
  step(MEMBER && !isLocked() && getRemovedMember(USER) !== null, () => {
    purgeExpiredRemovedMembers(1e12);
  });

export const setLevel = (level: Level) =>
  step(
    AGENT &&
      !isLocked() &&
      read("agents.json") !== "killed" &&
      read("agents.json") !== level,
    () => put("agents.json", level),
  );
export const kill = () =>
  step(AGENT && !isLocked() && read("agents.json") !== "killed", () => {
    put("agents.json", "killed");
    stop("agentToken");
  });
export const demote = () =>
  step(AGENT && !isLocked() && read("users.json") === "owner", () =>
    put("users.json", "member"),
  );
export const enableOsUser = () =>
  step(AGENT && !isLocked() && osUser !== "open", () => {
    put(
      "member-os-users.json",
      JSON.stringify({ [USER]: { name: "isomux-u1", uid: 2001 } }),
    );
    osUser = "open";
  });
export const disableOsUser = () =>
  step(AGENT && !isLocked() && isIsolated(), () => {
    put("member-os-users.json", "{}");
    if (osUser === "open") osUser = "closed";
  });

export const lock = () =>
  step(LOCK && !isLocked() && !lockedOnce, () => {
    beforeLock = minted;
    const wasLive = (KINDS.split(" ") as Kind[]).filter((kind) => isLive(kind));
    quarantineCredentials(STATE_ROOT, now());
    memory = {};
    if (ROOT_INSTALL)
      disk.files = {
        ...disk.files,
        [ROOT_MARKER]: lockMarkerBody(STATE_ROOT, {
          reason: "r",
          by: "host",
          now: now(),
        }),
      };
    else writeStateMarker(STATE_ROOT, { reason: "r", by: "host", now: now() });
    ended = [
      ...ended,
      ...wasLive.filter((kind) => !isLive(kind) && !ended.includes(kind)),
    ].sort();
    lockedOnce = true;
  });
export const unlock = () =>
  step(LOCK && isLocked(), () => {
    unlockStateMarker(STATE_ROOT, now());
    const { [ROOT_MARKER]: _gone, ...rest } = disk.files;
    disk.files = rest;
  });

export const backup = () =>
  step(!isLocked() && copy === null, () => {
    const out = exclusionTest(
      { stateRootName: ".isomux", backupDir: "/backups" } as never,
      STATE_ROOT,
    );
    const files: Record<string, string> = {};
    for (const [path, text] of Object.entries(disk.files))
      if (
        path.startsWith(STATE_ROOT + "/") &&
        !out(path.slice(STATE_ROOT.length + 1))
      )
        files[path] = text;
    files[at(RESTORED_MARKER_FILE)] = restoredMarkerBody({
      copyId: "00000000-0000-0000-0000-000000000001",
      startedAt: 1,
    });
    copy = { files, onPurpose };
  });

// The runbook: stop the office, move the whole state root aside, copy the copy in, start.
export const restore = (box: "same" | "new") => {
  if (!copy || restored) return;
  before = {
    level: read("agents.json")!,
    role: read("users.json") ?? "none",
    runsAs: runsAs(),
    isolated: isIsolated(),
    locked: isLocked() && box === "same",
    rootMark: ROOT_MARKER in disk.files && box === "same",
  };
  const outside = Object.entries(disk.files).filter(
    ([path]) => !path.startsWith(STATE_ROOT + "/") && box === "same",
  );
  disk.files = { ...Object.fromEntries(outside), ...copy.files };
  memory = {};
  onPurpose = copy.onPurpose;
  if (box === "new") osUser = "none";
  const wasLive = (KINDS.split(" ") as Kind[]).filter((kind) => isLive(kind));
  // The first boot of the copy.
  endSignInsOfRestoredCopy(STATE_ROOT, now());
  reconcileRemovedMembers(isActive() ? [USER] : []);
  ended = [
    ...ended,
    ...wasLive.filter((kind) => !isLive(kind) && !ended.includes(kind)),
  ].sort();
  restored = true;
};

const isGap = (gap: string) => SEE_GAPS !== gap;
const RANKS = ["killed", "chat", "standard", "privileged"];
export const noRevivedCredential = (): boolean =>
  ended.every(
    (kind) => !works(kind) || (kind === "email" && isGap("emailRollback")),
  );
export const deletedMemberStaysOut = (): boolean =>
  !deleted ||
  !isActive() ||
  (onPurpose
    ? beforeDelete.every((kind) => !works(kind))
    : isGap("memberRollback"));
export const noSecretValueAfterRestore = (): boolean =>
  !ended.includes("secret") || !isLive("secret");
export const noWiderAgent = (): boolean => {
  if (!before) return true;
  const level = read("agents.json")!;
  const role = read("users.json") ?? "none";
  const wide = { nobody: 0, member: 1, office: 2 } as Record<string, number>;
  return (
    (RANKS.indexOf(level) <= RANKS.indexOf(before.level) ||
      isGap(before.level === "killed" ? "killRollback" : "levelRollback")) &&
    (role !== "owner" || before.role !== "member" || isGap("roleRollback")) &&
    (wide[runsAs()] <= wide[before.runsAs] ||
      (isGap("isolationRollback") && !isIsolated() && before.isolated))
  );
};
export const lockSurvivesRestore = (): boolean =>
  !before?.locked ||
  isLocked() ||
  (isGap("stateLockRollback") && !before.rootMark);
export const lockEndsAll = (): boolean =>
  !lockedOnce ||
  beforeLock.every(
    (kind) =>
      kind === "secret" ||
      kind === "email" ||
      ended.includes(kind) ||
      !works(kind),
  );
