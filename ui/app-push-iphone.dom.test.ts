// Notifications in our iPhone app, the page's side (task 49e075ad): what is not
// as on Android (app-push.dom.test.ts). The app has a secret for the office in
// place of an address at Google, and beside it an address where our server wakes
// the phone, which can be missing, change, or die in the office.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import type { SignOutReq } from "../shared/contract-shapes.ts";

setUpDomTestFile();

const { ANA, signOutError } = await import("./test-support/app-push.ts");
const { appShell } = await import("./test-support/app-shell.ts");
const { openAppChannel } = await import("./app-channel.ts");
const { lookAtAppPush, turnOnAppPush } = await import("./app-push.ts");
const { signOutHere } = await import("./push-subscription.ts");
const { ApiError, setApiShim } = await import("./api.ts");
const { runTestFileResets } = await import("./test-file-resets.ts");
const { pushDeviceId } = await import("../shared/web-push.ts");

const LIST = "/api/users/ana/push-devices";
const SAVE = "/api/me/push-phone";
// The app's hash of its secret, and where our server wakes the phone.
let phone: { secretHash: string; address?: string } | null;
// The office's row of this phone.
let row: { id: string; address?: string } | null;
let calls: string[];
let isDown: boolean;
let isRefused: boolean;

beforeEach(() => {
  runTestFileResets();
  localStorage.clear();
  phone = row = null;
  calls = [];
  isDown = isRefused = false;
  const shell = appShell(["notifications"], ({ type, want }) => {
    if (type !== "notifications") return;
    if (want === "off") phone = null;
    if (want === "off") return;
    if (want === "on") phone ??= { secretHash: "hash", address: "a" };
    const answer = phone
      ? { state: "on", phone: { ...phone, label: "iPhone" } }
      : { state: "off" };
    queueMicrotask(() => shell.say({ type: "notifications", want, ...answer }));
  });
  const listed = () => ({
    id: row!.id,
    label: "iPhone",
    createdAt: 1,
    ...(row!.address ? {} : { noAddress: true }),
  });
  setApiShim(async (method, path, body) => {
    if (method === "GET" && path === LIST)
      return { publicKey: "key", devices: row ? [listed()] : [] };
    calls.push(`${method} ${path}`);
    if (isDown) throw new ApiError(503, "down", "down");
    if (method === "POST" && path === SAVE) {
      const { secretHash, address } = body as NonNullable<typeof phone>;
      row = { id: await pushDeviceId(secretHash), address };
      return listed();
    }
    if (method === "DELETE" && path === "/api/sessions/current") {
      if (isRefused) throw signOutError("refused")!;
      const { pushDevices = [] } = (body ?? {}) as SignOutReq;
      if (row && pushDevices.includes(row.id)) row = null;
      return undefined;
    }
    throw new ApiError(404, "not_found", path);
  });
  openAppChannel();
});
afterEach(() => {
  localStorage.clear();
  delete window.isomuxApp;
});
afterAll(() => setApiShim(null));

const press = () => turnOnAppPush(ANA, { publicKey: "key", devices: [] });
const lookId = async () => (await lookAtAppPush(ANA)).id;
const saves = () => calls.splice(0).filter((call) => call === `POST ${SAVE}`);

it("a press saves the phone by its secret's hash, and a sign-out takes it out unless the office refuses", async () => {
  expect(await press()).toBe("on");
  expect(row).toEqual({ id: await pushDeviceId("hash"), address: "a" });
  expect(await lookId()).toBe(row!.id);
  expect(calls).toEqual([`POST ${SAVE}`]);
  // The page lost its own note.
  localStorage.clear();
  isRefused = true;
  expect(await signOutHere(ANA)).toMatchObject({ ok: false, isOffHere: false });
  expect(await lookId()).toBe(row!.id);
  isRefused = false;
  localStorage.clear();
  expect(await signOutHere(ANA)).toEqual({ ok: true });
  expect([row, phone]).toEqual([null, null]);
});

it("the office gets the address when it has another one or none, and else nothing", async () => {
  // Apple gave none at the press.
  phone = { secretHash: "hash" };
  await press();
  saves();
  const id = row!.id;
  const looks = async () => [await lookId(), saves().length, row!.address];
  expect(await looks()).toEqual([id, 0, undefined]);
  phone.address = "late";
  expect(await looks()).toEqual([id, 1, "late"]);
  expect(await looks()).toEqual([id, 0, "late"]);
  // A new one after 7 days.
  phone.address = "new";
  expect(await looks()).toEqual([id, 1, "new"]);
  expect(await looks()).toEqual([id, 0, "new"]);
  // Our server called it dead: the same one again.
  delete row!.address;
  expect(await looks()).toEqual([id, 1, "new"]);
  expect(await looks()).toEqual([id, 0, "new"]);
});

it("a new address that the office did not take goes in the next time, and the phone stays on", async () => {
  await press();
  saves();
  phone!.address = "new";
  isDown = true;
  expect(await lookId()).toBe(row!.id);
  expect(row!.address).toBe("a");
  isDown = false;
  expect(await lookId()).toBe(row!.id);
  expect(row!.address).toBe("new");
});
