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

export interface PushHere {
  data: PushDevicesRes;
  // This device in the member's list, or null when it is off.
  id: string | null;
  // The person refused, and only the phone's or the browser's settings change
  // that.
  blocked: boolean;
}

export type TurnedOn = "on" | "dismissed" | "blocked" | "failed";

// "state" asks the person nothing, so its answer comes at once or never.
const STATE_TIMEOUT_MS = 10_000;

const pathOf = (username: string) =>
  `/api/users/${encodeURIComponent(username)}/push-devices`;

// One piece of work at a time: two would both swap the same device.
let last: Promise<unknown> = Promise.resolve();
// The look that has not started yet: who asks meanwhile gets the same.
let waiting: { username: string; look: Promise<PushHere> } | null = null;
// Counts the sign-outs. Work of before one takes no new step.
let signOuts = 0;

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => {});
  return next;
}

// Whether this phone gets the member's notifications. When the phone has a new
// address, it also changes the old one for it.
export function lookAtAppPush(username: string): Promise<PushHere> {
  if (waiting?.username === username) return waiting.look;
  const started = signOuts;
  const mine = {
    username,
    look: inTurn(() => {
      if (waiting === mine) waiting = null;
      return look(username, () => started !== signOuts);
    }),
  };
  waiting = mine;
  return mine.look;
}

async function look(
  username: string,
  signedOut: () => boolean,
): Promise<PushHere> {
  const path = pathOf(username);
  const data = await apiFetch<PushDevicesRes>("GET", path);
  const off: PushHere = { data, id: null, blocked: false };
  // The app forgets its registration when it hears another key.
  if (!data.publicKey || signedOut()) return off;
  const answer = await askNotifications(
    "state",
    data.publicKey,
    STATE_TIMEOUT_MS,
  );
  if (answer?.state === "denied") return { ...off, blocked: true };
  if (answer?.state !== "on" || !answer.device || signedOut()) return off;
  const { device, replaces } = answer;
  const id = await pushDeviceId(device.endpoint);
  const known = data.devices.find((d) => d.id === id);
  if (known) {
    if (known.ended) return off;
    if (answer.save && !signedOut()) tellNotifications("saved", data.publicKey);
    return { ...off, id };
  }
  // Not in the list and nothing to replace: the member removed it, or another
  // member is signed in now.
  if (!answer.save || !replaces) return off;
  let saved: PushDevice;
  try {
    saved = await save(path, { ...device, replaces });
  } catch {
    // Refused, or not reached: the app gives the same answer the next time.
    return off;
  }
  if (!signedOut()) tellNotifications("saved", data.publicKey);
  const devices = [...data.devices.filter((d) => d.id !== replaces), saved];
  return { data: { ...data, devices }, id, blocked: false };
}

function save(path: string, body: PushDeviceReq): Promise<PushDevice> {
  return apiFetch<PushDevice>("POST", path, {
    ...body,
    label: getDevice() ?? body.label,
  });
}

// The person pressed the button.
export function turnOnAppPush(
  username: string,
  { publicKey, devices }: PushDevicesRes,
): Promise<TurnedOn> {
  const started = signOuts;
  return inTurn(async () => {
    if (started !== signOuts) return "dismissed";
    let answer = await askNotifications("on", publicKey);
    let id = await idOf(answer);
    if (devices.some((d) => d.id === id && d.ended)) {
      // The app would give this dead address again.
      tellNotifications("off", publicKey);
      answer = await askNotifications("on", publicKey);
      id = await idOf(answer);
    }
    if (answer?.state === "denied") return "blocked";
    if (answer?.state === "failed") return "failed";
    if (!id || !answer?.device || started !== signOuts) return "dismissed";
    await save(pathOf(username), {
      ...answer.device,
      asked: true,
      ...(answer.replaces ? { replaces: answer.replaces } : {}),
    });
    if (started === signOuts) tellNotifications("saved", publicKey);
    return "on";
  });
}

async function idOf(answer: NotificationsAnswer | null) {
  return answer?.state === "on" && answer.device
    ? pushDeviceId(answer.device.endpoint)
    : null;
}

// Sign-out: takes this phone out of the member's list. The caller limits the
// time, and sends "off" to the app after it in any case.
export function removeAppDevice(username: string): Promise<void> {
  signOuts++;
  // What runs now ends without its answer.
  dropQuestion();
  return inTurn(async () => {
    const path = pathOf(username);
    const { publicKey } = await apiFetch<PushDevicesRes>("GET", path);
    if (!publicKey) return;
    const answer = await askNotifications("state", publicKey, STATE_TIMEOUT_MS);
    if (!answer?.device) return;
    const ids = [await pushDeviceId(answer.device.endpoint)];
    // A new address that did not reach the office leaves the old one there.
    if (answer.replaces) ids.push(answer.replaces);
    await Promise.all(
      ids.map((id) =>
        apiFetch<void>("DELETE", `${path}/${encodeURIComponent(id)}`).catch(
          () => {},
        ),
      ),
    );
  });
}

// Looks now and at each hello of the app, which it says again when the phone
// has a new address. Returns the end of it.
export function keepAppPush(username: string): () => void {
  const lookNow = () => {
    if (shellTakesNow("notifications")) lookAtAppPush(username).catch(() => {});
  };
  lookNow();
  return onShellHello(lookNow);
}

resetBetweenTestFiles(() => {
  last = Promise.resolve();
  waiting = null;
  signOuts = 0;
});
