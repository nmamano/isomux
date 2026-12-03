// The harness switches back to real timers after a test that ends on fake
// timers, so a file needs no afterEach of its own for it (task 8fdaf6ed).
// This file has none on purpose.

import { expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./dom.ts";

setUpDomTestFile();

let wasFake = false;

it("a test that ends on fake timers", () => {
  jest.useFakeTimers();
  wasFake = jest.isFakeTimers();
});

it("is followed by a test on real timers", () => {
  // Enabling condition.
  expect(wasFake).toBe(true);
  expect(jest.isFakeTimers()).toBe(false);
});
