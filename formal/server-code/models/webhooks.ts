// Webhook deliveries: the real ingress of server/webhooks/ingress.ts on the real registry and delivery log, the real target checks and
// guards, and the real hook steps of a manager change and a member's delete. The TLA+ original is formal/webhooks/Webhooks.tla.
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import {
  createWebhookIngress,
  type WebhookSender,
} from "../../../server/webhooks/ingress.ts";
import {
  createWebhookRegistry,
  validateWebhookFields,
} from "../../../server/webhooks/registry.ts";
import {
  ownerMayRunCronjob,
  ownerReachesAgent,
} from "../../../server/identity/target-reach.ts";
import { guardAllows } from "../../../server/policy/route-guard.ts";
import { hookMoves } from "part:webhook-moves";
import { disk } from "../stand-ins/fs.ts";

// The configuration: which changes of the office a run makes.
const EDIT: boolean = true;
const SECRET: boolean = false;
const ROOMS: boolean = false;
const MANAGER: boolean = false;
const DELETE: boolean = false;
const CRASHES: number = 0;
const MAX_CHANGES: number = 2;
const MAX_SENT: number = 1;
const MAX_ARRIVALS: number = 2;
const SLOTS: number = 1;
const BODIES: number = 1;
const MAKER: string = "a1";
const SEE_OFFICE_READS: boolean = false; // the known gap officeReadKept

type Member = "olga" | "ana" | "ben";
type Agent = "a1" | "a2";
type Target = "a1" | "a2" | "j1" | "j2";
type Slot = 0 | 1;
type Reader = {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
};
type Request_ = {
  body: string;
  secret: string;
  signer: string;
  officeRead: boolean;
  hadRights: boolean;
};
type Delivery = {
  request: Request_;
  stage: "body" | "prepare";
  forged: boolean;
  go: () => void;
} | null;

let changes = 0;
// Olga is the office owner who inherits, Ana a member, Ben another owner. a1 made the hook, and Ana manages it.
let roles: Record<Member, "owner" | "member" | "gone"> = {
  olga: "owner",
  ana: "member",
  ben: "owner",
};
let grants: string[] = ["r1"]; // Ana's rooms
let rooms: Record<Agent, string | null> = { a1: "r1", a2: "r2" };
let managers: Record<Agent, Member> = { a1: "ana", a2: "ben" };
let jobs = [
  { id: "j1", userId: "ana", enabled: true },
  { id: "j2", userId: "olga", enabled: true },
];
let deleting: "none" | "agents" = "none";
// What Ana owned when her delete began.
let passed: { webhookIds: string[]; cronjobIds: string[] } = {
  webhookIds: [],
  cronjobIds: [],
};

let holders: { who: string; secret: string; officeRead: boolean }[] = [];
let sent: Request_[] = [];
let deliveries: Delivery[] = [null, null];
let arrivals = 0;
let crashes = 0;
let up = true;
// The delivery that the server works on now.
let current: Delivery = null;
// What deliveries did.
let runs: Record<string, number> = {};
let cuts: Record<string, number> = {};
let faults = {
  otherTarget: false,
  ownerRights: false,
  mark: false,
  dead: false,
  forged: false,
  former: false,
  formerStrict: false,
};

const userById = (id: string) =>
  id in roles && roles[id as Member] !== "gone"
    ? ({ id, name: id, role: roles[id as Member] } as never)
    : null;
const reaches = (member: string, room: string | null) =>
  room !== null &&
  (roles[member as Member] === "owner" ||
    (roles[member as Member] === "member" &&
      member === "ana" &&
      grants.includes(room)));
const registry = createWebhookRegistry({ dir: "/webhooks", now: () => 1 });
const jobStore = {
  listCronjobs: () => jobs,
  turnOffCronjob: (id: string) => {
    jobs = jobs.map((job) =>
      job.id === id ? { ...job, enabled: false } : job,
    );
  },
  setCronjobOwner: (id: string, userId: string) => {
    jobs = jobs.map((job) => (job.id === id ? { ...job, userId } : job));
  },
};
const moves = hookMoves(registry, jobStore);
const ANA = { id: "ana", name: "ana" } as never;
const targetOf = (target: Target) =>
  target.startsWith("a")
    ? { kind: "agent" as const, agentId: target }
    : { kind: "cronjob" as const, cronjobId: target };
const HOOK = registry.create({
  fields: validateWebhookFields({
    name: "h",
    scheme: "github-hmac-sha256",
    rules: [{ event: "*" }],
    target: targetOf("a1"),
    enabled: true,
  } as never),
  userId: "ana",
  username: "ana",
  createdBy: MAKER,
  ...(MAKER === "a1" ? { createdByAgentId: "a1" } : {}),
} as never).id;
holders = [
  { who: MAKER, secret: registry.readSecret(HOOK)!, officeRead: false },
];

const guardDeps = {
  webhookOwnerUserId: (id: string) => registry.get(id)?.userId ?? null,
  webhookCreatorAgentId: (id: string) =>
    registry.get(id)?.createdByAgentId ?? null,
  isOfficeOwnerUserId: (id: string) => roles[id as Member] === "owner",
  hasRoomAccess: () => true,
  resourceRoomId: () => null,
  roomIdForAgent: (id: string) => rooms[id as Agent],
  userById: (id: string) => userById(id),
} as never;
const actsFor = (who: string) => (who in rooms ? managers[who as Agent] : who);
const AGENT_CAPS = capabilitySet({ kind: "agent" } as never);
const identityOf = (who: string) =>
  (who in rooms
    ? {
        scope: "agent",
        agentId: who,
        userId: actsFor(who),
        role: "member",
        capabilities: AGENT_CAPS,
      }
    : {
        scope: "user",
        userId: who,
        role: roles[who as Member],
        capabilities: [],
      }) as never;
const isAlive = (who: string) =>
  who in rooms ? rooms[who as Agent] !== null : roles[who as Member] !== "gone";
const passes = (who: string, guard: string) =>
  isAlive(who) &&
  guardAllows(
    guard as never,
    identityOf(who),
    { id: HOOK },
    undefined,
    guardDeps,
  );
// Rights on the hook at the member's level, as in the TLA+ model: an agent, also a stopped one, stands for its manager.
const hasRights = (who: string) =>
  registry.get(HOOK) !== null &&
  passes(actsFor(who), "webhookOwnerOrOfficeOwner(id)");

const agentReachableByUser = (userId: string | null, agentId: string) =>
  ownerReachesAgent(userId, agentId, {
    userById,
    agentRoomId: (id) => rooms[id as Agent],
    inAccessibleRooms: (user: { id: string }, room: string) =>
      reaches(user.id, room),
    guardDeps: () => guardDeps,
  } as never);
const cronjobRunnableByUser = (userId: string, id: string) =>
  ownerMayRunCronjob(userId, id, { userById, listCronjobs: () => jobs });

// A delivery reached an agent or a schedule: what holds at this step?
const happened = (kind: "agent" | "job", id: string, mark: boolean) => {
  const hook = registry.get(HOOK);
  const { request, forged } = current!;
  const named =
    hook?.target.kind === "agent"
      ? hook.target.agentId
      : (hook?.target as { cronjobId: string } | undefined)?.cronjobId;
  const owner = hook?.userId ?? "";
  const rights =
    kind === "agent"
      ? reaches(owner, rooms[id as Agent])
      : roles[owner as Member] === "owner" ||
        (isAlive(owner) &&
          jobs.some((job) => job.id === id && job.userId === owner));
  faults = {
    otherTarget: faults.otherTarget || !hook?.enabled || named !== id,
    ownerRights: faults.ownerRights || !rights,
    mark: faults.mark || !mark,
    dead: faults.dead || (kind === "agent" && rooms[id as Agent] === null),
    forged: faults.forged || forged,
    former:
      faults.former ||
      (!request.hadRights && (SEE_OFFICE_READS || !request.officeRead)),
    formerStrict:
      faults.formerStrict ||
      (!hasRights(request.signer) &&
        request.secret !== registry.readSecret(HOOK)),
  };
  runs = { ...runs, [request.body]: (runs[request.body] ?? 0) + 1 };
};

let agentTakes = true;
const createIngress = () =>
  createWebhookIngress({
    registry,
    dir: "/webhooks",
    now: () => 1,
    agentReachableByUser,
    cronjobRunnableByUser,
    prepareAgent: () =>
      new Promise<void>((go) => {
        current = { ...current!, stage: "prepare", go };
      }),
    enqueueToAgent: (agentId: string, sender: WebhookSender) => {
      if (rooms[agentId as Agent] === null)
        return { ok: false, code: "agent not found" };
      if (!agentTakes) return { ok: false, code: "queue_full" };
      happened("agent", agentId, sender.kind === "webhook");
      return { ok: true };
    },
    startCronjobRun: (id: string, webhook: { webhookId: string }) => {
      happened("job", id, webhook?.webhookId === HOOK);
      return { runId: "run" };
    },
  } as never);
let ingress = createIngress();

const change = (allowed: boolean, make: () => void) => {
  if (!up || !allowed || changes === MAX_CHANGES) return;
  const before = JSON.stringify([
    roles,
    grants,
    rooms,
    managers,
    jobs,
    deleting,
    disk.files,
  ]);
  make();
  if (
    JSON.stringify([
      roles,
      grants,
      rooms,
      managers,
      jobs,
      deleting,
      disk.files,
    ]) !== before
  )
    changes = changes + 1;
};

// The hook's own changes, as webhooks.update and webhooks.delete make them; the owner must reach the target.
export const retarget = (target: Target) =>
  change(EDIT, () => {
    const hook = registry.get(HOOK);
    if (!hook) return;
    const reach = target.startsWith("a")
      ? agentReachableByUser(hook.userId, target)
      : cronjobRunnableByUser(hook.userId!, target);
    if (reach === "ok")
      registry.update(HOOK, { ...hook, target: targetOf(target) });
  });
export const toggle = () =>
  change(EDIT, () => {
    const hook = registry.get(HOOK);
    if (hook) registry.update(HOOK, { ...hook, enabled: !hook.enabled });
  });
export const remove = () => change(EDIT, () => registry.remove(HOOK));

// Olga and Ben read the secret as office owners, Ana as the hook's owner.
export const readSecret = (who: "olga" | "ben" | "ana") =>
  change(SECRET && holders.length < 3, () => {
    if (
      !passes(who, "and(userScope,webhookOwnerOrOfficeOwner(id))") ||
      !registry.get(HOOK)
    )
      return;
    const entry = {
      who,
      secret: registry.readSecret(HOOK)!,
      officeRead: registry.get(HOOK)!.userId !== who,
    };
    if (
      holders.some(
        (h) =>
          h.who === who &&
          h.secret === entry.secret &&
          h.officeRead === entry.officeRead,
      )
    )
      return;
    holders = [...holders, entry];
    changes = changes + 1;
  });
export const rotate = (who: "olga" | "ana" | "a1") =>
  change(SECRET && holders.length < 3, () => {
    if (
      !passes(
        who,
        "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))",
      )
    )
      return;
    const secret = registry.rotateSecret(HOOK);
    if (secret)
      holders = [
        ...holders,
        {
          who,
          secret,
          officeRead: who === "olga" && registry.get(HOOK)!.userId !== who,
        },
      ];
  });

export const setGrant = (room: "r1" | "r2", on: boolean) =>
  change(ROOMS, () => {
    grants = on
      ? grants.includes(room)
        ? grants
        : [...grants, room].sort()
      : grants.filter((r) => r !== room);
  });
export const moveAgent = (agent: Agent, room: "r1" | "r2") =>
  change(ROOMS, () => {
    if (rooms[agent] !== null) rooms = { ...rooms, [agent]: room };
  });
export const killAgent = (agent: Agent) =>
  change(ROOMS, () => {
    rooms = { ...rooms, [agent]: null };
  });
export const demote = () =>
  change(MANAGER, () => {
    if (roles.ben === "owner") roles = { ...roles, ben: "member" };
  });

const moveManager = (agent: Agent, to: Member) => {
  const from = managers[agent];
  managers = { ...managers, [agent]: to };
  moves.moveMadeHooks(agent, from, { id: to, name: to });
};
export const setManager = (to: "olga" | "ben") =>
  change(MANAGER && deleting === "none", () => {
    if (rooms.a1 !== null && managers.a1 !== to && isAlive(to))
      moveManager("a1", to);
  });

// Ana's delete (server/office-users-routes.ts): her records turn off, her agents move to Olga, then the rest passes.
export const deleteStarts = () =>
  change(DELETE && deleting === "none", () => {
    if (roles.ana === "gone") return;
    deleting = "agents";
    passed = {
      webhookIds: registry
        .list()
        .filter((hook) => hook.userId === "ana")
        .map((hook) => hook.id),
      cronjobIds: jobs
        .filter((job) => job.userId === "ana")
        .map((job) => job.id),
    };
    moves.turnOffMemberRecords(ANA, passed);
  });
export const deleteMovesAgent = () =>
  change(deleting === "agents", () => {
    if (managers.a1 === "ana") moveManager("a1", "olga");
  });
export const deleteEnds = () =>
  change(deleting === "agents" && managers.a1 !== "ana", () => {
    moves.passMemberRecordsToHeir(ANA, passed, {
      id: "olga",
      name: "olga",
    } as never);
    roles = { ...roles, ana: "gone" };
    deleting = "none";
  });

export const sign = (holder: 0 | 1 | 2, body: "1" | "2") => {
  const key = holders[holder];
  if (!key || sent.length === MAX_SENT || (body === "2" && BODIES === 1))
    return;
  const request = {
    body,
    secret: key.secret,
    signer: key.who,
    officeRead: key.officeRead,
    hadRights: hasRights(key.who),
  };
  if (
    sent.some(
      (r) =>
        r.body === body &&
        r.secret === key.secret &&
        r.signer === key.who &&
        r.hadRights === request.hadRights,
    )
  )
    return;
  sent = [...sent, request];
};

const hex = (secret: string, body: string) => {
  const bytes = [
    ...[...secret.replace(/_+$/, "")].map((c) => c.charCodeAt(0)),
    0,
    ...[...body].map((c) => c.charCodeAt(0)),
  ];
  return [...bytes, ...new Array(32 - bytes.length).fill(0)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};
const HEADERS = (request: Request_, text: string): Record<string, string> => ({
  "x-hub-signature-256": "sha256=" + hex(request.secret, text),
  "x-github-event": "e",
  "x-github-delivery": "d",
  "content-type": "application/json",
});

// Work of the server on one delivery: what it says while it works goes to that delivery.
const keep = (slot: Slot) => {
  deliveries = deliveries.map((old, index) => (index === slot ? current : old));
  current = null;
};
export const arrive = (slot: Slot, which: Slot) => {
  const request = sent[which];
  if (
    !up ||
    !request ||
    slot >= SLOTS ||
    deliveries[slot] ||
    arrivals === MAX_ARRIVALS
  )
    return;
  const hook = registry.get(HOOK);
  if (!hook?.enabled) return;
  arrivals = arrivals + 1;
  const text = `{"b":${request.body}}`;
  const bytes = new Uint8Array([...text].map((c) => c.charCodeAt(0)));
  const headers = HEADERS(request, text);
  let reads = 0;
  const reader: Reader = {
    read: () => {
      reads = reads + 1;
      if (reads > 1) return Promise.resolve({ done: true });
      return new Promise((go) => {
        current = {
          request,
          stage: "body",
          forged: false,
          go: () => go({ done: false, value: bytes }),
        };
      });
    },
    cancel: () => Promise.resolve(),
  };
  const post = {
    method: "POST",
    headers: { get: (name: string) => headers[name] ?? null },
    body: { getReader: () => reader },
  };
  void ingress.handle(post as never, HOOK).then(() => {
    // The answer went out: the slot is free, unless the server died.
    if (current?.request === request) current = null;
  });
  keep(slot);
};

const proceed = async (slot: Slot, stage: "body" | "prepare") => {
  const delivery = deliveries[slot];
  if (!delivery || delivery.stage !== stage) return false;
  current = {
    ...delivery,
    forged:
      stage === "body"
        ? delivery.request.secret !== registry.readSecret(HOOK)
        : delivery.forged,
  };
  const before = current;
  delivery.go();
  // Every step up to the next wait of the server.
  for (let i = 0; i < 12; i++) await Promise.resolve();
  if (current === before) current = null;
  return true;
};
export const bodyArrives = async (slot: Slot) => {
  if (up && (await proceed(slot, "body"))) keep(slot);
};
export const agentReady = async (slot: Slot, takes: boolean) => {
  if (!up) return;
  agentTakes = takes;
  if (await proceed(slot, "prepare")) keep(slot);
  agentTakes = true;
};

const stop = () => {
  crashes = crashes + 1;
  up = false;
  deliveries = [null, null];
  current = null;
};
export const crash = () => {
  if (up && crashes < CRASHES && deliveries.some((d) => d !== null)) stop();
};
// The run started, and the server dies before it writes the row.
export const runAndCrash = async (slot: Slot) => {
  const delivery = deliveries[slot];
  if (!up || crashes === CRASHES || !delivery) return;
  const { body } = delivery.request;
  const before = runs[body] ?? 0;
  // The claim's row is one write; the row of the outcome is the next one.
  disk.left = delivery.stage === "body" ? 1 : 0;
  await proceed(slot, delivery.stage);
  disk.left = -1;
  if ((runs[body] ?? 0) > before)
    cuts = { ...cuts, [body]: (cuts[body] ?? 0) + 1 };
  stop();
};
export const boot = () => {
  if (up) return;
  ingress = createIngress();
  ingress.recover();
  up = true;
};

export const onlyCurrentTarget = (): boolean => !faults.otherTarget;
export const ownerRightsAtDispatch = (): boolean => !faults.ownerRights;
export const markedOutside = (): boolean => !faults.mark;
export const noDeadTarget = (): boolean => !faults.dead;
export const noForgedRun = (): boolean => !faults.forged;
export const noFormerHolder = (): boolean => !faults.former;
export const noFormerHolderStrict = (): boolean => !faults.formerStrict;
export const replayOnce = (): boolean =>
  Object.entries(runs).every(([body, count]) => count <= 1 + (cuts[body] ?? 0));
