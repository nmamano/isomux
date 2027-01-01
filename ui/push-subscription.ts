// This browser's Web Push subscription for the pager
// (ui/components/PushDevicesBlock.tsx, server/web-push-*.ts).

import { ApiError, apiFetch } from "./api.ts";
import { shellTakesNow } from "./app-channel.ts";
import {
  startAppSignOut,
  turnOffAppPush,
  type AppMember,
  type AppSignOut,
} from "./app-push.ts";
import type { SignOutReq } from "../shared/contract-shapes.ts";
import { isIsomuxApp } from "../shared/in-app-view.ts";
import { base64UrlDecode, pushDeviceId } from "../shared/web-push.ts";

// The longest a sign-out waits to find this device, and to turn it off.
export const FORGET_DEVICE_TIMEOUT_MS = 3000;
// The longest it waits for the office.
const SIGN_OUT_TIMEOUT_MS = 10_000;

export type PushSupport = "ok" | "ios-install" | "unsupported";

export interface PushEnv {
  hasPush: boolean;
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  standalone: boolean;
}

export function readPushEnv(): PushEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    hasPush:
      window.isSecureContext &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window,
    userAgent: nav.userAgent,
    platform: nav.platform,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standalone:
      nav.standalone === true ||
      window.matchMedia?.("(display-mode: standalone)").matches === true,
  };
}

// iPadOS reports itself as a Mac; the touch points tell them apart.
export function isIos(
  env: Pick<PushEnv, "userAgent" | "platform" | "maxTouchPoints">,
): boolean {
  return (
    /iPad|iPhone|iPod/.test(env.userAgent) ||
    (env.platform === "MacIntel" && env.maxTouchPoints > 1)
  );
}

// iOS offers Web Push only to a site opened from the Home Screen. Our phone
// app has its own notifications (ui/app-push.ts), and none in an old version.
export function pushSupport(env: PushEnv): PushSupport {
  if (isIsomuxApp(env.userAgent)) return "unsupported";
  if (isIos(env) && !env.standalone) return "ios-install";
  return env.hasPush ? "ok" : "unsupported";
}

// A name for the device list when the member gave this device none.
export function guessDeviceLabel(env: PushEnv): string {
  if (/iPhone/.test(env.userAgent)) return "iPhone";
  if (isIos(env)) return "iPad";
  if (/Android/.test(env.userAgent)) return "Android";
  if (/Mac/.test(env.platform)) return "Mac";
  if (/Win/.test(env.platform)) return "Windows";
  if (/Linux/.test(env.platform)) return "Linux";
  return "";
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const bytes = new Uint8Array(a);
  return bytes.length === b.length && bytes.every((x, i) => x === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.ready;
}

// The id of this browser's subscription for this office's key, or null.
// A subscription made with another key (the office made new keys) counts
// as none.
export async function currentDeviceId(
  publicKey: string,
): Promise<string | null> {
  const key = base64UrlDecode(publicKey);
  if (!key) return null;
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub || !sameKey(sub.options.applicationServerKey, key)) return null;
  return pushDeviceId(sub.endpoint);
}

export async function subscribe(
  publicKey: string,
): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } }> {
  const key = base64UrlDecode(publicKey);
  if (!key) throw new Error("bad key");
  const manager = (await registration()).pushManager;
  const old = await manager.getSubscription();
  if (old && !sameKey(old.options.applicationServerKey, key)) {
    await old.unsubscribe();
  }
  const sub = await manager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  const json = sub.toJSON();
  return {
    endpoint: sub.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
  };
}

export async function unsubscribe(): Promise<void> {
  const sub = await (await registration()).pushManager.getSubscription();
  await sub?.unsubscribe();
}

// After a device was turned off elsewhere on the page (an ask's card): ends
// this browser's subscription when it is that device. Never throws.
export async function unsubscribeIfDevice(
  deviceId: string,
  publicKey: string,
): Promise<void> {
  try {
    if (pushSupport(readPushEnv()) !== "ok") return;
    if ((await currentDeviceId(publicKey)) === deviceId) await unsubscribe();
  } catch (err) {
    console.error("[push] this browser kept its subscription:", err);
  }
}

// How a sign-out ended. isOffHere: it failed, and this device's notifications,
// which were on, are off now.
export type SignOutEnd =
  { ok: true } | { ok: false; error: unknown; isOffHere: boolean };

// Ends this session, and with it the member's notifications on this device. One
// request does both at the office, so a refusal changes nothing. With no clear
// answer the session may be over: this device then turns them off itself, or
// its lock screen could still show a message for the member. Never throws.
export async function signOutHere(
  member: AppMember | null,
): Promise<SignOutEnd> {
  const inApp = shellTakesNow("notifications");
  const app = inApp && member ? startAppSignOut(member) : null;
  try {
    const ids = app
      ? await appIds(app)
      : inApp
        ? []
        : ((await inTime(browserIds())) ?? []);
    const turnOff = async () => {
      if (!inApp) return (await inTime(unsubscribeHere())) ?? false;
      // Any key deletes the registration.
      turnOffAppPush("");
      return true;
    };
    try {
      await apiFetch<void>(
        "DELETE",
        "/api/sessions/current",
        ids.length > 0
          ? ({ pushDevices: ids } satisfies SignOutReq)
          : undefined,
        { signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS) },
      );
    } catch (error) {
      if (isRefusal(error)) return { ok: false, error, isOffHere: false };
      const isOff = await turnOff();
      const isOver = error instanceof ApiError && error.status === 401;
      return {
        ok: false,
        error,
        isOffHere: isOff && !isOver && ids.length > 0,
      };
    }
    await turnOff();
    return { ok: true };
  } finally {
    app?.end();
  }
}

// The office itself said no, so the session goes on. The page of a proxy before
// it says nothing about the session.
const isRefusal = (error: unknown) =>
  error instanceof ApiError &&
  error.status !== 401 &&
  (error.locked || error.detail !== undefined);

async function appIds(app: AppSignOut): Promise<string[]> {
  await inTime(app.found);
  app.giveUp();
  return [...app.ids];
}

async function subscriptionHere(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
    return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager?.getSubscription()) ?? null;
}

async function browserIds(): Promise<string[]> {
  const sub = await subscriptionHere();
  return sub ? [await pushDeviceId(sub.endpoint)] : [];
}

const unsubscribeHere = async () =>
  (await (await subscriptionHere())?.unsubscribe()) ?? false;

// Null when it fails or takes longer than FORGET_DEVICE_TIMEOUT_MS.
async function inTime<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), FORGET_DEVICE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}
