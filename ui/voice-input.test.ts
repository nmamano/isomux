// What a browser's recognizer says of a language (task 23c85c8c). The answers in
// the table are measured ones, except where a row says so.

import { afterEach, expect, it } from "bun:test";
import { recognizerModel } from "./voice-input.ts";
import { ANDROID_ISOMUX_APP } from "./test-support/ios-browsers.ts";

const realNavigator = globalThis.navigator;
const setNavigator = (value: unknown) =>
  Object.defineProperty(globalThis, "navigator", { configurable: true, value });
afterEach(() => setNavigator(realNavigator));

it("only a recognizer that has a language nowhere is missing, and a doubt takes no mic away", async () => {
  const answers = (remote: string, local: string) => ({
    available: async (options: { langs: string[]; processLocally: boolean }) =>
      options.langs.join() !== "ca-ES"
        ? "unavailable"
        : options.processLocally
          ? local
          : remote,
  });
  const none = answers("unavailable", "unavailable");
  for (const [name, recognizer, userAgent, model] of [
    ["Safari", {}, "", "ready"],
    ["Chrome", answers("available", "unavailable"), "", "ready"],
    ["Firefox", answers("unavailable", "downloadable"), "", "download"],
    // Not measured.
    ["a download runs", answers("unavailable", "downloading"), "", "download"],
    ["after it", answers("unavailable", "available"), "", "ready"],
    ["no model", none, "", "missing"],
    // There the app's hello says if the recognizer works.
    ["no model, in our app", none, ANDROID_ISOMUX_APP, "ready"],
    [
      "a rejection",
      { available: () => Promise.reject(new Error("x")) },
      "",
      "ready",
    ],
    [
      "a throw",
      {
        available() {
          throw new Error("x");
        },
      },
      "",
      "ready",
    ],
  ] as const) {
    setNavigator({ userAgent });
    const said = await recognizerModel(
      recognizer as unknown as SpeechRecognitionConstructor,
      "ca-ES",
    );
    expect([name, said]).toEqual([name, model]);
  }
});
