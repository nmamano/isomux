// What the iPhone app and our server that wakes it (wake-server/) must agree on, checked
// with Apple's own tools, on a Mac:
//
//   bun mobile/test/ios-wake.ts <program of ios-wake.swift> <the built App.app>

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { addressKey, openAddress } from "../../wake-server/address.ts";
import { PUSH } from "../../wake-server/apple.ts";

const [seal, app] = process.argv.slice(2);

// Our server reads the address that the app sealed.
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const point = pair.publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-65);
const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const phone = "00ff".repeat(16);
const [given, own] = execFileSync(seal, [point.toString("base64"), phone], {
  encoding: "utf8",
}).split("\n");
assert.deepEqual(openAddress(given, new Map([["12", addressKey(pem)]])), {
  phone,
  lastDay: 20_818 + 35,
});

// Without a good key of its own, the app never asks our server, and says nothing of it.
assert.match(own, /^[1-9]\d*\.[\w-]{279}$/);

// iOS shows the title that the server names, before our code runs or in its place. It
// looks in the app, not in the extension.
const { aps } = JSON.parse(PUSH) as {
  aps: { alert: { "title-loc-key": string } };
};
const title = aps.alert["title-loc-key"];
const titles = ["en", "es", "ca", "zh-Hans"].map((language) => {
  const file = join(app, `${language}.lproj/Localizable.strings`);
  const texts = execFileSync("plutil", ["-convert", "json", "-o", "-", file], {
    encoding: "utf8",
  });
  return (JSON.parse(texts) as Record<string, string>)[title];
});
assert.ok(titles.every(Boolean), `no title: ${JSON.stringify(titles)}`);
assert.equal(new Set(titles).size, titles.length);
console.log("WAKE ok", titles);
