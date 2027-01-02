// Sign out and this device's notifications (Lead ruling, b1054; task a55087ee).
//
// Pins: with notifications on in this browser, Sign out names this device in
// the request that ends the session, and unsubscribes it after the answer, so
// the lock screen stops showing the member's pages; a sign-out that the office
// refuses changes nothing; one with no answer may have ended the session, so it
// unsubscribes and the page says so; in our phone app the same, with the app in
// the browser's place (more: app-push.dom.test.ts).

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import type { SignOutAnswer } from "./test-support/app-push.ts";

setUpDomTestFile();

const { act, fireEvent, render, waitFor } =
  await import("@testing-library/react");
const { UserSettingsView } = await import("./components/UserSettingsView.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { NoConnectionError, setApiShim } = await import("./api.ts");
const { errorText } = await import("./error-text.ts");
const { createElement } = await import("react");
const { pushDeviceId } = await import("../shared/web-push.ts");
const { translatorFor } = await import("../shared/i18n/translate.ts");
const { settingsReportsApi } =
  await import("./test-support/settings-reports-fixture.ts");
const { appShell } = await import("./test-support/app-shell.ts");
const { ANA, signOutError } = await import("./test-support/app-push.ts");
const { openAppChannel } = await import("./app-channel.ts");
const { signOutHere } = await import("./push-subscription.ts");

const { t } = translatorFor("en");
const ENDPOINT = "https://web.push.apple.com/this-phone";
const DEVICE_ID = await pushDeviceId(ENDPOINT);
const SESSION = "DELETE /api/sessions/current";
const NAMED = [SESSION, { pushDevices: [DEVICE_ID] }];

// Each DELETE with its body, and what the browser or the app was told.
const events: unknown[] = [];
let answer: SignOutAnswer = "ok";
let hasSub = true;
let isStuck = false;

const shim: Parameters<typeof setApiShim>[0] = async (method, path, body) => {
  if (method === "DELETE") {
    events.push([`${method} ${path}`, body]);
    const error = signOutError(answer);
    if (error) throw error;
    return undefined;
  }
  if (path === "/api/users/Tester/push-devices")
    return { publicKey: "office-key", devices: [] };
  return settingsReportsApi(method, path, body);
};
afterAll(() => setApiShim(null));
afterEach(() => {
  delete window.isomuxApp;
});

beforeEach(() => {
  setApiShim(shim);
  events.length = 0;
  answer = "ok";
  hasSub = true;
  isStuck = false;
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: async () => ({
        pushManager: {
          getSubscription: async () =>
            hasSub
              ? {
                  endpoint: ENDPOINT,
                  unsubscribe: async () => {
                    events.push("unsubscribe");
                    if (isStuck) throw new Error("stuck");
                    return true;
                  },
                }
              : null,
        },
      }),
    },
  });
});

/** Presses Sign out with this answer of the office, and waits for the end.
 * Whether the page says why it failed, and that the notifications are off now. */
async function signOut(how: SignOutAnswer = "ok") {
  answer = how;
  events.length = 0;
  const view = render(
    onLanguage(
      null,
      createElement(UserSettingsView, {
        onSwitchUser: () => {},
        onClose: () => {},
      }),
    ),
  );
  const error = signOutError(how);
  const says = (text: string) => view.container.textContent!.includes(text);
  // The page speaks only after the last step. It says nothing after "ok": then
  // the last step is the unsubscribe, or the request with no subscription.
  const hasEnded = () =>
    error ? says(errorText(t, error)) : events.length >= (hasSub ? 2 : 1);
  try {
    const button = view
      .getAllByRole("button")
      .find((el) => el.textContent?.trim() === t("common.signOut"));
    expect(button).toBeDefined();
    // Sign out asks first (task c6589760): the first click only arms it.
    await act(async () => {
      fireEvent.click(button!);
    });
    expect(events).toEqual([]);
    await act(async () => {
      fireEvent.click(button!);
    });
    // With no end in time, the caller's expectations say what is missing.
    await waitFor(() => expect(hasEnded()).toBe(true), {
      timeout: 4000,
      interval: 5,
    }).catch(() => {});
    return {
      why: error !== null && says(errorText(t, error)),
      off: says(t("settings.signOutNotificationsOff")),
    };
  } finally {
    view.unmount();
  }
}

describe("sign out and this device's pushes", () => {
  it("names this device in the request that ends the session, and then unsubscribes it", async () => {
    expect(await signOut()).toEqual({ why: false, off: false });
    expect(events).toEqual([NAMED, "unsubscribe"]);
  });

  it("only ends the session when this browser has no subscription", async () => {
    hasSub = false;
    for (const how of ["ok", "unsent"] as const) {
      const said = await signOut(how);
      expect([how, said]).toEqual([how, { why: how !== "ok", off: false }]);
      expect([how, events]).toEqual([how, [[SESSION, undefined]]]);
    }
  });

  it("changes nothing when the office refuses", async () => {
    for (const how of ["refused", "locked"] as const) {
      const said = await signOut(how);
      expect([how, said]).toEqual([how, { why: true, off: false }]);
      expect([how, events]).toEqual([how, [NAMED]]);
    }
  });

  it("unsubscribes when the session is over or may be, and says so when the member may still be in", async () => {
    for (const [how, off] of [
      ["over", false],
      ["lost", true],
      ["proxy", true],
    ] as const) {
      const said = await signOut(how);
      expect([how, said]).toEqual([how, { why: true, off }]);
      expect([how, events]).toEqual([how, [NAMED, "unsubscribe"]]);
    }
  });

  it("does not say that the notifications are off when the browser cannot unsubscribe", async () => {
    isStuck = true;
    expect(await signOutHere(ANA)).toEqual({ ok: true });
    expect(events).toEqual([NAMED, "unsubscribe"]);
    expect(await signOut("lost")).toEqual({ why: true, off: false });
    expect(events).toEqual([NAMED, "unsubscribe"]);
  });

  // A dead network can hold a request for minutes, and the device rings on.
  it("gives up on an office that does not answer, and unsubscribes", async () => {
    setApiShim(null);
    const limit = new AbortController();
    const limits: number[] = [];
    const sent = Promise.withResolvers<RequestInit>();
    const silence = Promise.withResolvers<never>();
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return limit.signal;
    });
    const fetched = spyOn(globalThis, "fetch").mockImplementation(((
      path: string,
      init: RequestInit,
    ) => {
      events.push([`${init.method} ${path}`, JSON.parse(init.body as string)]);
      init.signal?.addEventListener("abort", () =>
        silence.reject(init.signal!.reason),
      );
      sent.resolve(init);
      return silence.promise;
    }) as unknown as typeof fetch);
    const out = signOutHere(ANA);
    try {
      // Or the end, of a sign-out that sends nothing.
      await Promise.race([sent.promise, out]);
      expect(events).toEqual([NAMED]);
      expect(limits).toHaveLength(1);
      expect(limits[0]).toBeLessThanOrEqual(15_000);
      limit.abort(new DOMException("too long", "TimeoutError"));
      expect((await sent.promise).signal?.aborted).toBe(true);
      const end = await out;
      expect(end).toMatchObject({ ok: false, isOffHere: true });
      expect(!end.ok && end.error instanceof NoConnectionError).toBe(true);
      expect(events).toEqual([NAMED, "unsubscribe"]);
    } finally {
      // A failed expectation must not leave the sign-out open for the next test.
      silence.promise.catch(() => {});
      silence.reject(new Error("the test ended"));
      await out;
      fetched.mockRestore();
      timeout.mockRestore();
    }
  });

  it("names a phone with our app, and tells the app after the answer", async () => {
    const shell = appShell(["notifications"], ({ type, want }) => {
      if (type !== "notifications") return;
      if (want === "off") events.push("app off");
      else
        shell.say({
          type,
          want,
          state: "on",
          device: { endpoint: ENDPOINT, keys: { p256dh: "P", auth: "A" } },
        });
    });
    openAppChannel();
    await signOut();
    expect(events).toEqual([NAMED, "app off"]);
  });
});
