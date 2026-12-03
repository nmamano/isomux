// A test that ends on fake timers must not break 0 ms timeouts for the tests
// after it (task 8fdaf6ed). happy-dom groups all 0 ms timeouts of a window
// into one native timer, and a native timer made on fake timers never fires
// after jest.useRealTimers(). React's cleanup after each test (the harness's,
// and in the first DOM file of a process also the one @testing-library/react
// registers) runs before the file's own afterEach(() => jest.useRealTimers()),
// so a 0 ms timeout made while React unmounts, or one the test never advanced,
// opened a group that never fired, and every later 0 ms timeout of the window
// joined it.

import { afterEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { useEffect } = await import("react");

// As the files that use fake timers do.
afterEach(() => {
  jest.useRealTimers();
});

let unmountTimerOnFakeTimers: boolean | null = null;
let unmountTimerFired = false;

function SchedulesOnUnmount() {
  useEffect(
    () => () => {
      unmountTimerOnFakeTimers = jest.isFakeTimers();
      setTimeout(() => {
        unmountTimerFired = true;
      }, 0);
    },
    [],
  );
  return null;
}

/** Whether a 0 ms timeout fires before a real 200 ms sleep ends. */
function zeroDelayFires(): Promise<boolean> {
  return Promise.race([
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 0)),
    Bun.sleep(200).then(() => false),
  ]);
}

it("a test that ends on fake timers and schedules a 0 ms timeout as it unmounts", async () => {
  // No 0 ms group is open from before this test.
  expect(await zeroDelayFires()).toBe(true);
  jest.useFakeTimers();
  render(<SchedulesOnUnmount />);
  // The harness unmounts it after this test.
});

it("does not stop 0 ms timeouts in the next test", async () => {
  // Enabling condition: the unmount timeout was made on fake timers.
  expect(unmountTimerOnFakeTimers).toBe(true);
  expect(jest.isFakeTimers()).toBe(false);
  expect(await zeroDelayFires()).toBe(true);
  // The harness ran the timeout that was due, not dropped it.
  expect(unmountTimerFired).toBe(true);
});

let bodyTimerOnFakeTimers: boolean | null = null;
let bodyTimerFired = false;

it("a test that ends on fake timers with a 0 ms timeout it never advanced", async () => {
  expect(await zeroDelayFires()).toBe(true);
  jest.useFakeTimers();
  bodyTimerOnFakeTimers = jest.isFakeTimers();
  setTimeout(() => {
    bodyTimerFired = true;
  }, 0);
});

it("does not stop 0 ms timeouts in the next test either", async () => {
  // Enabling condition: the body timeout was made on fake timers.
  expect(bodyTimerOnFakeTimers).toBe(true);
  expect(await zeroDelayFires()).toBe(true);
  expect(bodyTimerFired).toBe(true);
});
