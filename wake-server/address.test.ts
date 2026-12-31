import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { expect, it } from "bun:test";
import { addressKey, openAddress } from "./address.ts";
import { sealAddress } from "./seal.ts";

const hex = (text: string) => Buffer.from(text, "hex");

// The seal is written by hand, and the app has Apple's own code for it. This is a case of
// the standard's test vectors (RFC 9180; github.com/cfrg/draft-irtf-cfrg-hpke, mode 0,
// kem 16, kdf 1, aead 2): seal.ts cannot show a fault that it shares with address.ts.
it("opens a message of the standard's test vectors, and none that was changed", () => {
  const point =
    "04abc7e49a4c6b3566d77d0304addc6ed0e98512ffccf505e6a8e3eb25c685136f853148544876de76c0f2ef99cdc3a05ccf5ded7860c7c021238f9e2073d2356c";
  const part = (from: number) =>
    hex(point)
      .subarray(from, from + 32)
      .toString("base64url");
  const pem = createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: hex(
        "317f915db7bc629c48fe765587897e01e282d3e8445f79f27f65d031a88082b2",
      ).toString("base64url"),
      x: part(1),
      y: part(33),
    },
  }).export({ type: "pkcs8", format: "pem" });
  const enc = hex(
    "04c06b4f6bebc7bb495cb797ab753f911aff80aefb86fd8b6fcc35525f3ab5f03e0b21bd31a86c6048af3cb2d98e0d3bf01da5cc4c39ff5370d331a4f1f7d5a4e0",
  );
  const sealed = hex(
    "58c61a45059d0c5704560e9d88b564a8b63f1364b8d1fcb3c4c6ddc1d291742465e902cd216f8908da49f8f96f",
  );
  const info = hex("4f6465206f6e2061204772656369616e2055726e");
  const extra = hex("436f756e742d30");
  const key = addressKey(pem as string);
  expect(key.open(enc, sealed, info, extra)?.toString()).toBe(
    "Beauty is truth, truth beauty",
  );
  expect(key.open(enc, sealed, info, Buffer.from("Count-1"))).toBeNull();
  expect(key.open(enc, sealed, Buffer.from("other"), extra)).toBeNull();
  const noPoint = Buffer.from(enc);
  noPoint[64] ^= 1;
  expect(key.open(noPoint, sealed, info, extra)).toBeNull();
});

it("gives what the app sealed, and nothing for any other text", () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const own = pair.publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-65);
  const key = addressKey(
    pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  );
  const keys = new Map([
    ["1", key],
    ["12", key],
  ]);
  const phone = "00ff".repeat(16);
  const good = sealAddress(own, "1", { phone, lastDay: 20_818 });
  expect(openAddress(good, keys)).toEqual({ phone, lastDay: 20_818 });
  // The longest that fits.
  const long = "ab".repeat(125);
  const longest = sealAddress(own, "12", { phone: long, lastDay: 65_535 });
  expect(openAddress(longest, keys)).toEqual({ phone: long, lastDay: 65_535 });
  // An office could tell a phone by the length.
  expect(longest.length - "12".length).toBe(good.length - "1".length);

  const rest = good.slice(2);
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(rest.at(-1)!);
  // The same bytes, with other spare bits: each spelling would have its own limit.
  const respelled = good.slice(0, -1) + alphabet[last + 1];
  expect(Buffer.from(respelled.slice(2), "base64url")).toEqual(
    Buffer.from(rest, "base64url"),
  );
  const other = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ type: "spki", format: "der" })
    .subarray(-65);
  for (const [what, text] of [
    ["another spelling", respelled],
    ["padding", `${good}=`],
    ["a new line", `${good}\n`],
    ["the number of another key", `12.${rest}`],
    ["a number that is not there", `2.${rest}`],
    ["a zero before the number", `01.${rest}`],
    ["a name of every object", `constructor.${rest}`],
    ["one byte less", good.slice(0, -2)],
    ["one byte more", `${good}AA`],
    [
      "a changed byte",
      `1.${rest.slice(0, 150)}${rest[150] === "A" ? "B" : "A"}${rest.slice(151)}`,
    ],
    ["another key", sealAddress(other, "1", { phone, lastDay: 1 })],
    ["no phone inside", sealAddress(own, "1", { phone: "", lastDay: 1 })],
    [
      "a phone longer than the space",
      sealAddress(own, "1", { phone: "ab".repeat(126), lastDay: 1 }),
    ],
    ["nothing", ""],
  ])
    expect([what, openAddress(text, keys)]).toEqual([what, null]);
});
