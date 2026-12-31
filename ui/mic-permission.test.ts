// Which problem a failed getUserMedia is in our phone app (task 49e075ad). In a
// browser: log-view/LogView.mic-permission.dom.test.tsx.

import { afterEach, expect, it } from "bun:test";
import { micProblemOf } from "./mic-permission.ts";
import { ANDROID_ISOMUX_APP, IOS_UA } from "./test-support/ios-browsers.ts";

const realNavigator = globalThis.navigator;
const setNavigator = (value: unknown) =>
  Object.defineProperty(globalThis, "navigator", { configurable: true, value });
afterEach(() => setNavigator(realNavigator));

for (const [phone, userAgent, vendor] of [
  ["iPhone", IOS_UA.isomuxApp, "Apple Computer, Inc."],
  ["Android", ANDROID_ISOMUX_APP, "Google Inc."],
] as const) {
  it(`names the app's own setting after a refusal in our app on ${phone}, and no other error`, async () => {
    // Whatever the web view says of the site, the next press asks again.
    for (const state of ["prompt", "denied"]) {
      setNavigator({
        userAgent,
        vendor,
        permissions: { query: async () => ({ state }) },
      });
      const problems = [];
      for (const name of [
        "NotAllowedError",
        "SecurityError",
        "NotFoundError",
        "NotReadableError",
      ])
        problems.push(await micProblemOf(name));
      expect([state, problems]).toEqual([
        state,
        ["refusedInApp", "refusedInApp", "noMicrophone", "failed"],
      ]);
    }
  });
}
