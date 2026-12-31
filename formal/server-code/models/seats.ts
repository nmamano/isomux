// Enterprise seats: the real serial seat chain of server/enterprise-seats.ts with its files, on the real member records, against a small
// seat service that counts as recordSeats of control-plane/enterprise.ts does.
// The TLA+ original is formal/members/Members.tla, models MembersSeats and MembersBox.
import { createEnterpriseSeats } from "../../../server/enterprise-seats.ts";
import {
  claimUser,
  createMember,
  deleteUserById,
  getUserByName,
  listUsers,
  restoreUserRecord,
} from "../../../server/users.ts";
import { disk } from "../stand-ins/fs.ts";

// The configuration.
const TWO_ACCOUNTS: boolean = false;
const MAX_STEPS: number = 7;
const MAX_REQUESTS: number = 2; // creates, deletes and restores
const MAX_QUEUED: number = 2;
const SEATS: number = 2;
const OTHER_OFFICES: boolean = true;
const SETTINGS: boolean = false; // the box on and off, and a paste
const LOST_ANSWERS: boolean = false; // the service counts the office, and its answer does not arrive

type Account = "A" | "B";
type Name = "m1" | "m2";
type Outcome = "ok" | "lost" | "badSecret" | "rateLimit" | "answerLost";
type Call = {
  account: Account;
  members: number;
  add: boolean;
  answer: (response: unknown) => void;
  fail: (error: Error) => void;
};
const SECRET = "/state/secrets/enterprise-seats.key";
const LEAVING = "/state/secrets/enterprise-seats-leaving.json";
const secretOf = (account: Account) => `secret-${account}`;

claimUser("olga", { role: "owner" });
const count = () => listUsers().length;
let steps = 0;
let requests = 0;
let queued = 0;
let call: Call | null = null;
let removed: Record<Name, any> = { m1: null, m2: null };
// The service: this office's count per account (-1: no row), the seats, and the other offices' members.
let counted: Record<Account, number> = { A: 1, B: -1 };
let seats: Record<Account, number> = { A: SEATS, B: SEATS };
let others = 0;
let lastOk = true;
let gap = false; // members changed with no secret file since the last ok call
let excused: Record<Account, boolean> = { A: false, B: false }; // the count that only IT can take away
let granted: number | null = null; // the members that the last ok call with add=true sent
let itRemoved: Record<Account, boolean> = { A: false, B: false };
let faults = { past: false };
let seen = {
  full: false,
  unreachable: false,
  noSecret: false,
  locked: false,
  retried: false,
  race: false,
};

const fetchImpl = (
  _url: string,
  init: { headers: { Authorization: string }; body: string },
) =>
  new Promise((answer, fail) => {
    const { members, add } = JSON.parse(init.body);
    granted = null;
    call = {
      account: init.headers.Authorization.endsWith("A") ? "A" : "B",
      members,
      add,
      answer,
      fail,
    };
  });
const createSeats = () =>
  createEnterpriseSeats({
    stateRoot: "/state",
    countMembers: count,
    installKind: "release" as never,
    publicOrigin: () => null,
    fetchImpl: fetchImpl as never,
    now: () => 1,
  });
// The office starts connected to account A.
disk.files = {
  ...disk.files,
  "/state/enterprise-seats.json": JSON.stringify({
    enabled: true,
    officeId: "0".repeat(32),
    accepted: {
      company: "c",
      kind: "standard",
      seats: SEATS,
      inUse: 1,
      offices: 1,
      checkedAt: 1,
    },
    problem: null,
  }),
  [SECRET]: secretOf("A"),
};
let chain = createSeats();
const accountNow = (): Account | null =>
  (disk.files[SECRET]?.slice(-1) as Account | undefined) ?? null;
const isOn = () => chain.view().enabled;
const isConnected = () => isOn() && chain.view().connected !== null;
const oldAccounts = (): Account[] =>
  JSON.parse(disk.files[LEAVING] ?? "[]").map((old: { secret: string }) =>
    old.secret.slice(-1),
  );

const step = (allowed: boolean, make: () => void) => {
  if (steps === MAX_STEPS || !allowed) return;
  steps = steps + 1;
  make();
};
const enqueue = (work: Promise<unknown>) => {
  queued = queued + 1;
  if (queued > 1 && call) seen = { ...seen, race: true };
  void work.then(() => {
    queued = queued - 1;
  });
};
const changed = () => {
  if (isOn() && accountNow() === null) gap = true;
};
// The add of users.create and users.restore (server/office-users-routes.ts): a failed one gives the seat back.
const addMember = (name: Name, make: () => { ok: boolean }) =>
  enqueue(
    chain
      .takeSeat(() => {
        const before = count();
        const made = make();
        if (made.ok && granted !== null && before + 1 > granted)
          faults = { ...faults, past: true };
        granted = null;
        if (made.ok) {
          removed = { ...removed, [name]: null };
          changed();
          if (isConnected() && accountNow() === null)
            seen = { ...seen, noSecret: true };
        }
        return made;
      })
      .then((seat) => {
        if (!seat.ok && seat.reason === "secret_needed")
          seen = { ...seen, locked: true };
        if (seat.ok && !(seat.value as { ok: boolean }).ok) chain.release();
      }),
  );
export const create = (name: Name) =>
  step(
    requests < MAX_REQUESTS &&
      queued < MAX_QUEUED &&
      !getUserByName(name) &&
      !removed[name],
    () => {
      requests = requests + 1;
      addMember(name, () => createMember(name, { role: "member" }));
    },
  );
export const restore = (name: Name) =>
  step(
    requests < MAX_REQUESTS &&
      queued < MAX_QUEUED &&
      removed[name] !== null &&
      !getUserByName(name),
    () => {
      requests = requests + 1;
      const record = removed[name];
      addMember(name, () => restoreUserRecord(record));
    },
  );
export const remove = (name: Name) =>
  step(
    requests < MAX_REQUESTS &&
      getUserByName(name) !== undefined &&
      getUserByName(name) !== null,
    () => {
      requests = requests + 1;
      const record = getUserByName(name)!;
      removed = { ...removed, [name]: record };
      deleteUserById(record.id);
      changed();
      chain.release();
    },
  );

export const turnOn = () =>
  step(SETTINGS && queued < MAX_QUEUED && !isOn(), () =>
    enqueue(chain.setEnabled(true)),
  );
export const turnOff = () =>
  step(SETTINGS && queued < MAX_QUEUED && isOn(), () =>
    enqueue(chain.setEnabled(false)),
  );
export const paste = (account: Account) =>
  step(
    SETTINGS && queued < MAX_QUEUED && (TWO_ACCOUNTS || account === "A"),
    () => enqueue(chain.pasteSecret(secretOf(account))),
  );
export const checkIn = () =>
  step(
    queued < MAX_QUEUED &&
      ((isConnected() && accountNow() !== null) || oldAccounts().length > 0),
    () => enqueue(chain.checkIn()),
  );

// The service answers, or the call does not get through.
export const answer = (outcome: Outcome) =>
  step(call !== null && (outcome !== "answerLost" || LOST_ANSWERS), () => {
    const { account, members, add, answer: reply, fail } = call!;
    call = null;
    if (outcome === "badSecret" && members === 0)
      excused = { ...excused, [account]: counted[account] > 0 };
    if (
      outcome === "lost" ||
      outcome === "badSecret" ||
      outcome === "rateLimit"
    ) {
      lastOk = false;
      if (outcome === "lost") {
        seen = { ...seen, unreachable: true };
        fail(new Error("no answer"));
      } else
        reply({
          status: outcome === "badSecret" ? 401 : 429,
          json: async () => ({}),
        });
      return;
    }
    if (add && others + members > seats[account]) {
      seen = { ...seen, full: true };
      reply({
        status: 409,
        json: async () => ({ seats: seats[account], inUse: others }),
      });
      return;
    }
    if (members === 0 && oldAccounts().includes(account))
      seen = { ...seen, retried: true };
    counted = { ...counted, [account]: members };
    seats = { ...seats, [account]: Math.max(seats[account], others + members) };
    excused = { ...excused, [account]: false };
    itRemoved = { ...itRemoved, [account]: false };
    if (outcome === "answerLost") {
      lastOk = false;
      fail(new Error("no answer"));
      return;
    }
    lastOk = true;
    gap = false;
    granted = add ? members : null;
    reply({
      status: 200,
      json: async () => ({
        company: "c",
        kind: "standard",
        seats: seats[account],
        inUse: others + members,
        offices: 1,
      }),
    });
  });

export const otherOffices = (members: 0 | 1) =>
  step(
    OTHER_OFFICES &&
      others !== members &&
      members + Math.max(counted.A, 0) <= seats.A,
    () => {
      others = members;
    },
  );
export const itRemoves = (account: Account) =>
  step(counted[account] >= 0, () => {
    counted = { ...counted, [account]: -1 };
    itRemoved = { ...itRemoved, [account]: true };
    excused = { ...excused, [account]: false };
  });
// A restart that finds no secret file.
export const loseSecretFile = () =>
  step(
    queued === 0 && call === null && isConnected() && accountNow() !== null,
    () => {
      const account = accountNow()!;
      const { [SECRET]: _gone, ...files } = disk.files;
      disk.files = files;
      excused = { ...excused, [account]: true };
      chain = createSeats();
    },
  );

const idle = () => call === null;
export const countedOnce = (): boolean => {
  const account = accountNow();
  return (
    !idle() ||
    !isConnected() ||
    account === null ||
    !lastOk ||
    gap ||
    itRemoved[account] ||
    counted[account] === count()
  );
};
export const countedOnceOff = (): boolean =>
  !idle() ||
  (["A", "B"] as Account[]).every(
    (account) =>
      (isOn() && account === accountNow()) ||
      counted[account] <= 0 ||
      oldAccounts().includes(account) ||
      excused[account],
  );
export const leavingOnlyOld = (): boolean =>
  !idle() || accountNow() === null || !oldAccounts().includes(accountNow()!);
export const noAddPastSeats = (): boolean => !faults.past;
