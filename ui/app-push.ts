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
}

function readNote(): Note | null {
  try {
    const note = JSON.parse(
      localStorage.getItem(NOTE_KEY) ?? "null",
    ) as Partial<Note> | null;
    return typeof note?.userId === "string" && typeof note.id === "string"
      ? { userId: note.userId, id: note.id }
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
// Counts the sign-outs. Work of before one takes no new step.
let signOuts = 0;

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => {});
  return next;
}

// Whether this phone gets the member's notifications. When the phone has a new
// address, it also changes the old one for it.
export function lookAtAppPush(member: AppMember): Promise<PushHere> {
  if (waiting?.userId === member.userId) return waiting.look;
  const started = signOuts;
  const mine = {
    userId: member.userId,
    look: inTurn(() => {
      if (waiting === mine) waiting = null;
      return look(member, () => started !== signOuts);
    }),
  };
  waiting = mine;
  return mine.look;
}

async function look(
  member: AppMember,
  signedOut: () => boolean,
): Promise<PushHere> {
  const path = pathOf(member);
  const data = await apiFetch<PushDevicesRes>("GET", path);
  const off: PushHere = { data, id: null, blocked: false };
  // The app forgets its registration when it hears another key.
  if (!data.publicKey || signedOut()) return off;
  const answer = await askNotifications(
    "state",
    data.publicKey,
    STATE_TIMEOUT_MS,
  );
  const blocked = answer?.state === "denied";
  const device = answer?.device;
  if (!device) return { ...off, blocked };
  const id = await pushDeviceId(device.endpoint);
  if (signedOut()) return off;
  let { devices } = data;
  if (!devices.some((d) => d.id === id)) {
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
    if (signedOut()) return off;
  }
  devices = await settle(member, id, devices);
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
  writeNote({ userId: member.userId, id });
  return devices;
}

function save(path: string, body: PushDeviceReq): Promise<PushDevice> {
  return apiFetch<PushDevice>("POST", path, {
    ...body,
    label: getDevice() ?? body.label,
  });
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
    if (answer?.state !== "on" || !answer.device || started !== signOuts)
      return "dismissed";
    const saved = await save(pathOf(member), answer.device);
    if (started === signOuts) await settle(member, saved.id, devices);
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

// Sign-out: takes this phone out of the member's list. The caller limits the
// time, and calls turnOffAppPush after it in any case.
export function removeAppDevice(member: AppMember): Promise<void> {
  signOuts++;
  // What runs now ends without its answer.
  dropQuestion();
  return inTurn(async () => {
    const path = pathOf(member);
    const { publicKey } = await apiFetch<PushDevicesRes>("GET", path);
    if (!publicKey) return;
    const answer = await askNotifications("state", publicKey, STATE_TIMEOUT_MS);
    const ids = new Set<string>();
    if (answer?.device) ids.add(await pushDeviceId(answer.device.endpoint));
    // A new address that did not reach the office leaves the old one there.
    const note = readNote();
    if (note?.userId === member.userId) ids.add(note.id);
    await Promise.all(
      [...ids].map((id) => removeDevice(path, id).catch(() => {})),
    );
  });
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
