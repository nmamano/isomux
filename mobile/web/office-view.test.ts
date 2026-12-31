// Capacitor only logs a call of a method that the plugin does not have: the page
// gets no answer, and what waits for one waits forever (task 49e075ad).

import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const names = (file: string, method: RegExp) => {
  const source = readFileSync(join(import.meta.dir, "..", file), "utf8");
  return [...source.matchAll(method)].map((match) => match[1]!);
};

const called = names(
  "web/main.ts",
  /nativePromise\(\s*"OfficeView",\s*"(\w+)"/g,
);

for (const [phone, file, method] of [
  [
    "iPhone",
    "ios/App/App/OfficeViewPlugin.swift",
    /CAPPluginMethod\(name: "(\w+)"/g,
  ],
  [
    "Android",
    "android/app/src/main/java/com/isomux/app/OfficeViewPlugin.java",
    /@PluginMethod\s+public void (\w+)\(/g,
  ],
] as const) {
  it(`has each method that the page calls, on ${phone}`, () => {
    expect(called).toContain("open");
    const missing = called.filter(
      (name) => !names(file, method).includes(name),
    );
    expect(missing).toEqual([]);
  });
}
