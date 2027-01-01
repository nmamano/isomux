// Notifications in our phone app: the page's side (internal-docs/
// mobile-apps.md, section 7, "Notifications on and off"). The app keeps the
// registration, the office the member's list of devices, and this file brings
// the two together.

import { apiFetch } from "./api.ts";
import {
  askNotifications,
  dropQuestion,
  onShellHello,
  shellTakesNow,
  tellNotifications,
  type NotificationsAnswer,
} from "./app-channel.ts";
import { getDevice } from "./device-settings.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";
import { pushDeviceId } from "../shared/web-push.ts";
import type {
  PushDevice,
  PushDeviceReq,
  PushDevicesRes,
  PushPhoneReq,
} from "../shared/contract-shapes.ts";
import type { SessionContext } from "../shared/types.ts";

export type AppMember = Pick<SessionContext, "userId" | "username">;

export interface PushHere {
  data: PushDevicesRes;
  // This device in the member's list, or null when it is off.
  id: string | null;
  // The person refused, and only the phone's or the browser's settings change
  // that.
  blocked: boolean;
}

export type NoAddress = "no-answer" | "no-google" | "refused";
export type TurnedOn = "on" | "dismissed" | "blocked" | NoAddress;

// "state" asks the person nothing, so its answer comes at once or never.
const STATE_TIMEOUT_MS = 10_000;

const pathOf = ({ username }: AppMember) =>
  `/api/users/${encodeURIComponent(username)}/push-devices`;

// In whose list this phone is, and as which device. Another address of the
// phone may take that place with no press of the member.
const NOTE_KEY = "isomux-app-push";
interface Note {
  userId: string;
  id: string;
  // Of an iPhone: where our server wakes it, as the office has it.
  address?: string;
}

function readNote(): Note | null {
  try {
    const note = JSON.parse(
      localStorage.getItem(NOTE_KEY) ?? "null",
    ) as Partial<Note> | null;
    return typeof note?.userId === "string" && typeof note.id === "string"
      ? { userId: note.userId, id: note.id, address: note.address }
      : null;
  } catch {
    return null;
  }
}

function writeNote(note: Note | null): void {
  try {
    if (note) localStorage.setItem(NOTE_KEY, JSON.stringify(note));
    else localStorage.removeItem(NOTE_KEY);
  } catch {
    // Without it, a new address turns the phone off.
  }
}

// One piece of work at a time: two would both change the same device.
let last: Promise<unknown> = Promise.resolve();
// The look that has not started yet: who asks meanwhile gets the same.
let waiting: { userId: string; look: Promise<PushHere> } | null = null;
// Counts the sign-outs that started. Work of before one takes no new step.
let signOuts = 0;

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => {});
  return next;
}

// Whether this phone gets the member's notifications. When the phone has a new
// address, it also changes the old one for it. A look that a sign-out cuts
// short starts again behind it: it then says how the phone is after a refusal,
// and fails when the session is over.
export function lookAtAppPush(member: AppMember): Promise<PushHere> {
  if (waiting?.userId === member.userId) return waiting.look;
  const started = signOuts;
  const mine = {
    userId: member.userId,
    look: inTurn(() => {
      if (waiting === mine) waiting = null;
      return look(member, () => started !== signOuts);
    }).then((here) => here ?? lookAtAppPush(member)),
  };
  waiting = mine;
  return mine.look;
}

// Null: a sign-out cut it short.
async function look(
  member: AppMember,
  isCut: () => boolean,
): Promise<PushHere | null> {
  if (isCut()) return null;
  const path = pathOf(member);
  const data = await apiFetch<PushDevicesRes>("GET", path);
  const off: PushHere = { data, id: null, blocked: false };
  if (isCut()) return null;
  // The app forgets its registration when it hears another key.
  if (!data.publicKey) return off;
  const answer = await askNotifications(
    "state",
    data.publicKey,
    STATE_TIMEOUT_MS,
  );
  if (isCut()) return null;
  const blocked = answer?.state === "denied";
  const device = answer && hereOf(answer);
  if (!device) return { ...off, blocked };
  const id = await idOf(device);
  if (isCut()) return null;
  let { devices } = data;
  const listed = devices.find((d) => d.id === id);
  if (
    listed &&
    ("secretHash" in device
      ? isNewAddress(device, listed)
      : // An entry from before the office knew what holds it.
        listed.kind === undefined)
  ) {
    try {
      const saved = await save(path, device);
      devices = devices.map((d) => (d === listed ? saved : d));
    } catch {
      // The next look tries again, and the phone still asks by itself.
      return { data, id: blocked ? null : id, blocked };
    }
    if (isCut()) return null;
  }
  if (!listed) {
    const note = readNote();
    if (note?.userId !== member.userId || note.id === id) {
      // Another member is signed in now, or this one removed the phone, or the
      // office dropped a dead address. The app must not keep it: it would show
      // the messages of the member before, or give the dead address again.
      turnOffAppPush(data.publicKey);
      return { ...off, blocked };
    }
    try {
      devices = [...devices, await save(path, device)];
    } catch {
      // The note stays, so the next look tries again.
      return { ...off, blocked };
    }
    if (isCut()) return null;
  }
  devices = await settle(member, id, devices, addressOf(device));
  return {
    data: { ...data, devices },
    id: blocked ? null : id,
    blocked,
  };
}

// The device is in the list: takes out the one that it replaces, then notes it.
async function settle(
  member: AppMember,
  id: string,
  devices: PushDevice[],
  address: string | undefined,
): Promise<PushDevice[]> {
  const note = readNote();
  if (
    note?.userId === member.userId &&
    note.id !== id &&
    devices.some((d) => d.id === note.id)
  ) {
    try {
      await removeDevice(pathOf(member), note.id);
    } catch {
      // The old note stays, so the next look tries again.
      return devices;
    }
    devices = devices.filter((d) => d.id !== note.id);
  }
  writeNote({ userId: member.userId, id, address });
  return devices;
}

// This phone, as the app describes it: Android by its address at Google, an
// iPhone by the secret that it asks this office with.
type Here = PushDeviceReq | PushPhoneReq;

const hereOf = ({ device, phone }: NotificationsAnswer): Here | null =>
  phone ?? device ?? null;

const idOf = (here: Here) =>
  pushDeviceId("secretHash" in here ? here.secretHash : here.endpoint);

const addressOf = (here: Here) =>
  "secretHash" in here ? here.address : undefined;

// The office has another address of this iPhone, or none, and we have one.
const isNewAddress = ({ address }: PushPhoneReq, listed: PushDevice) =>
  address !== undefined &&
  (listed.noAddress === true || readNote()?.address !== address);

function save(path: string, here: Here): Promise<PushDevice> {
  return apiFetch<PushDevice>(
    "POST",
    "secretHash" in here ? "/api/me/push-phone" : path,
    {
      ...here,
      label: getDevice() ?? here.label,
      ...("secretHash" in here ? {} : { kind: "app" }),
    },
  );
}

function removeDevice(path: string, id: string): Promise<void> {
  return apiFetch<void>("DELETE", `${path}/${encodeURIComponent(id)}`);
}

// The person pressed the button.
export function turnOnAppPush(
  member: AppMember,
  { publicKey, devices }: PushDevicesRes,
): Promise<TurnedOn> {
  const started = signOuts;
  return inTurn(async () => {
    if (started !== signOuts) return "dismissed";
    const answer = await askNotifications("on", publicKey);
    if (answer?.state === "denied") return "blocked";
    if (answer?.state === "failed") return whyNot(answer);
    const here = answer && hereOf(answer);
    if (answer?.state !== "on" || !here || started !== signOuts)
      return "dismissed";
    const saved = await save(pathOf(member), here);
    if (started === signOuts)
      await settle(member, saved.id, devices, addressOf(here));
    return "on";
  });
}

function whyNot({ reason }: NotificationsAnswer): NoAddress {
  return reason === "no-google" || reason === "refused" ? reason : "no-answer";
}

// The app deletes its registration. The caller takes the device out of the
// member's list. Any key does.
export function turnOffAppPush(publicKey: string): void {
  writeNote(null);
  tellNotifications("off", publicKey);
}

export interface AppSignOut {
  // This phone in the member's list. It can hold an old address too: a new one
  // that did not reach the office leaves it there.
  ids: ReadonlySet<string>;
  // Settles when `ids` is complete, or at giveUp().
  found: Promise<void>;
  giveUp(): void;
  // The office answered, or never will.
  end(): void;
}

// A sign-out starts: finds this phone in the member's list. Looks and presses
// from now on wait for end(), or they could save an address that the sign-out
// does not name.
export function startAppSignOut(member: AppMember): AppSignOut {
  signOuts++;
  // What runs now ends without its answer.
  dropQuestion();
  const ids = new Set<string>();
  const addNoted = () => {
    const note = readNote();
    if (note?.userId === member.userId) ids.add(note.id);
  };
  addNoted();
  let isGivenUp = false;
  let setFound = () => {};
  const found = new Promise<void>((done) => (setFound = done));
  let end = () => {};
  const ended = new Promise<void>((done) => (end = done));

  const find = async () => {
    // The work before this one can have changed it.
    addNoted();
    const { publicKey } = await apiFetch<PushDevicesRes>("GET", pathOf(member));
    if (!publicKey || isGivenUp) return;
    const answer = await askNotifications("state", publicKey, STATE_TIMEOUT_MS);
    const here = answer && hereOf(answer);
    if (here) ids.add(await idOf(here));
  };
  void inTurn(async () => {
    if (!isGivenUp)
      void find()
        .catch(() => {})
        .then(setFound);
    await found;
    await ended;
  });

  return {
    ids,
    found,
    giveUp() {
      isGivenUp = true;
      dropQuestion();
      setFound();
    },
    end,
  };
}

// Looks now and at each hello of the app, which it says again when the phone
// has a new address. Returns the end of it.
export function keepAppPush(member: AppMember): () => void {
  const lookNow = () => {
    if (shellTakesNow("notifications")) lookAtAppPush(member).catch(() => {});
  };
  lookNow();
  return onShellHello(lookNow);
}

resetBetweenTestFiles(() => {
  last = Promise.resolve();
  waiting = null;
  signOuts = 0;
});
