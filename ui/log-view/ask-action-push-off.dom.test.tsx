// A push-device-off ask's card (task e45ae707): the member's devices whose
// name holds what the agent gave. One is picked for the member, of several
// they pick one, and Apply sends its id. When it is this browser, the card
// also ends the browser's own subscription, as the Notifications page
// does.
import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
const { pick: pickOne, pickValues } =
  await import("../test-support/ask-pick.ts");
const { en } = await import("../../shared/i18n/en.ts");
const { pushDeviceId, base64UrlDecode } =
  await import("../../shared/web-push.ts");

setShim(() => {});

const ID = "push0001";
const PATH = "/api/users/Morgan/push-devices";
const KEY =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/this-browser";
const THIS_ID = await pushDeviceId(ENDPOINT);

// This browser has a subscription, the device THIS_ID.
let unsubscribed = 0;
const sub = {
  endpoint: ENDPOINT,
  options: { applicationServerKey: base64UrlDecode(KEY)!.buffer },
  unsubscribe: async () => {
    unsubscribed++;
    return true;
  },
};
const FAKES: [object, string, unknown][] = [
  [window, "isSecureContext", true],
  [
    navigator,
    "serviceWorker",
    {
      ready: Promise.resolve({
        pushManager: { getSubscription: async () => sub },
      }),
    },
  ],
  [window, "PushManager", function PushManager() {}],
  [window, "Notification", { permission: "granted" }],
];
afterEach(() => {
  for (const [on, name] of FAKES) delete (on as Record<string, unknown>)[name];
});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

const device = (id: string, label: string) => ({ id, label, createdAt: 1 });
const PHONE = device("dev-phone", "Morgan's iPhone");
const PAD = device("dev-pad", "iPad");
const HERE = device(THIS_ID, "This Mac");

let posts: [path: string, body: unknown][] = [];
let gets: string[] = [];
let devices: () => unknown = () => [];
let runs: () => unknown = () => undefined;
beforeEach(() => {
  for (const [on, name, value] of FAKES)
    Object.defineProperty(on, name, { value, configurable: true });
  posts = [];
  gets = [];
  unsubscribed = 0;
  devices = () => [PHONE, PAD, HERE];
  runs = () => undefined;
  setApiShim(async (method, path, body) => {
    if (method !== "GET") {
      posts.push([`${method} ${path}`, body]);
      return runs();
    }
    gets.push(path);
    return path === PATH
      ? { publicKey: KEY, devices: await devices() }
      : undefined;
  });
});

const off = (name?: string) => ({
  kind: "push-device-off",
  ...(name === undefined ? {} : { device: name }),
});

// The card as Morgan (u1) sees it; `memberUserId` is who the ask is for.
async function card(step: Record<string, unknown>, memberUserId = "u1") {
  const m = await mount([{ ...memberAsk(ID, step), memberUserId } as never]);
  await act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      },
    } as never);
  });
  const block = () => m.block(ID)!;
  return {
    view: m.view,
    block,
    apply: () => m.apply(ID),
    choices: () => pickValues(block()),
    pick: (id: string) => act(async () => pickOne(block(), id)),
    none: () => block().querySelector("[data-ask-action-push-none]"),
  };
}
async function runTwice(apply: () => HTMLButtonElement | null) {
  await waitFor(() => expect(apply()!.disabled).toBe(false));
  await act(async () => {
    fireEvent.click(apply()!);
  });
  expect(posts.length).toBe(0);
  expect(apply()!.hasAttribute("data-ask-action-confirm")).toBe(true);
  await act(async () => {
    fireEvent.click(apply()!);
  });
}
const sent = (deviceId: string) => [
  [`POST /api/asks/${ID}/action`, { deviceId }],
];

it("one device that matches is picked for the member: Apply asks again, then sends its id; another device keeps this browser's subscription", async () => {
  const { view, block, apply } = await card(off("iphone"));
  await waitFor(() => expect(block().textContent).toContain("Morgan's iPhone"));
  expect(block().textContent).not.toContain("iPad");
  // The device is not this one: the name of this device's switch is wrong here.
  expect(block().textContent).not.toContain(en["push.settings.switch"]);
  await runTwice(apply);
  expect(posts).toEqual(sent("dev-phone") as never);
  await act(() => new Promise<void>((r) => setTimeout(r, 20)));
  expect(unsubscribed).toBe(0);
  view.unmount();
});

it("of several the member picks one; with no name every device is a choice", async () => {
  const { view, apply, choices, pick } = await card(off());
  await waitFor(() =>
    expect(choices()).toEqual(["dev-phone", "dev-pad", THIS_ID]),
  );
  expect(apply()!.disabled).toBe(true);
  await pick("dev-pad");
  await runTwice(apply);
  expect(posts).toEqual(sent("dev-pad") as never);
  view.unmount();
});

it("this browser: its own subscription ends after the run, and stays when the run fails", async () => {
  runs = () => {
    throw new ApiError(500, "internal", "No.");
  };
  const { view, block, apply } = await card(off("mac"));
  await runTwice(apply);
  expect(posts).toEqual(sent(THIS_ID) as never);
  await waitFor(() =>
    expect(block().querySelector('[role="alert"]') === null).toBe(false),
  );
  expect(unsubscribed).toBe(0);

  posts = [];
  runs = () => undefined;
  await runTwice(apply);
  await waitFor(() => expect(unsubscribed).toBe(1));
  expect(posts).toEqual(sent(THIS_ID) as never);
  view.unmount();
});

it("waits for the member's devices, and says when none matches", async () => {
  let arrive: (value: unknown) => void = () => {};
  devices = () => new Promise((resolve) => (arrive = resolve));
  const { view, apply, none } = await card(off("Nokia"));
  await waitFor(() => expect(gets).toContain(PATH));
  // Not read yet is not "none".
  expect(none() === null).toBe(true);
  expect(apply()?.disabled ?? true).toBe(true);
  await act(async () => arrive([PHONE]));
  await waitFor(() => expect(none() === null).toBe(false));
  expect(none()!.textContent).toContain("Nokia");
  expect(apply()?.disabled ?? true).toBe(true);
  view.unmount();
});

it("another member's ask reads none of the viewer's devices and has no button", async () => {
  const { view, block, apply, choices } = await card(off(), "u2");
  await act(() => new Promise<void>((r) => setTimeout(r, 20)));
  expect(block() === null).toBe(false);
  expect(gets.some((path) => path.endsWith("/push-devices"))).toBe(false);
  expect(choices()).toEqual([]);
  expect(apply() === null).toBe(true);
  view.unmount();
});
