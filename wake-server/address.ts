// The wake address: where Apple finds one phone, sealed by the app so that only this
// server can read it. An office keeps it as text it cannot open.
//
// "<number of the key>.<base64url of 65 + 128 + 16 bytes>"
//
// The seal is HPKE (RFC 9180, base mode, one message) with P-256, HKDF-SHA256 and
// AES-256-GCM: CryptoKit's P256_SHA256_AES_GCM_256. `info` is INFO, and the number of
// the key is the additional data. Inside, always 128 bytes: the last day (days since
// 1970, two bytes), the length of Apple's address (one byte), the address, then zeros.
// The app and the offices stay on old versions for years, so none of this may change.
import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
} from "node:crypto";

export const INFO = "isomux wake address 1";
export const INSIDE = 128;
const POINT = 65;
const TAG = 16;
const KEM = Buffer.from("KEM\x00\x10", "latin1");
const SUITE = Buffer.from("HPKE\x00\x10\x00\x01\x00\x02", "latin1");

const hmac = (key: Uint8Array, ...parts: (Uint8Array | string)[]) => {
  const mac = createHmac("sha256", key);
  for (const part of parts) mac.update(part);
  return mac.digest();
};
const NOTHING = Buffer.alloc(0);
const extract = (
  suite: Uint8Array,
  salt: Uint8Array,
  label: string,
  input: Uint8Array,
) => hmac(salt, "HPKE-v1", suite, label, input);
// One round of HKDF, so at most 32 bytes.
const expand = (
  suite: Uint8Array,
  key: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number,
) =>
  hmac(
    key,
    Buffer.from([0, length]),
    "HPKE-v1",
    suite,
    label,
    info,
    Buffer.from([1]),
  ).subarray(0, length);

/** The key and the nonce of a seal's first message (RFC 9180, 4.1 and 5.1). */
export function hpkeKeys(
  shared: Uint8Array,
  enc: Uint8Array,
  publicKey: Uint8Array,
  info: Uint8Array,
): { key: Buffer; nonce: Buffer } {
  const secret = expand(
    KEM,
    extract(KEM, NOTHING, "eae_prk", shared),
    "shared_secret",
    Buffer.concat([enc, publicKey]),
    32,
  );
  const context = Buffer.concat([
    Buffer.from([0]),
    extract(SUITE, NOTHING, "psk_id_hash", NOTHING),
    extract(SUITE, NOTHING, "info_hash", info),
  ]);
  const root = extract(SUITE, secret, "secret", NOTHING);
  return {
    key: expand(SUITE, root, "key", context, 32),
    nonce: expand(SUITE, root, "base_nonce", context, 12),
  };
}

export interface AddressKey {
  /** The message, or null when it was not sealed to this key. */
  open(
    enc: Uint8Array,
    sealed: Uint8Array,
    info: Uint8Array,
    extra: Uint8Array,
  ): Buffer | null;
}

export function addressKey(pem: string): AddressKey {
  const { crv, d, x, y } = createPrivateKey(pem).export({ format: "jwk" });
  if (crv !== "P-256" || !d || !x || !y)
    throw new Error("the key of the wake addresses is no P-256 key");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(d, "base64url"));
  const publicKey = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]);
  return {
    open(enc, sealed, info, extra) {
      try {
        const { key, nonce } = hpkeKeys(
          ecdh.computeSecret(enc),
          enc,
          publicKey,
          info,
        );
        const end = sealed.length - TAG;
        const cipher = createDecipheriv("aes-256-gcm", key, nonce, {
          authTagLength: TAG,
        });
        cipher.setAAD(extra);
        cipher.setAuthTag(sealed.subarray(end));
        return Buffer.concat([
          cipher.update(sealed.subarray(0, end)),
          cipher.final(),
        ]);
      } catch {
        // No point on the curve, or not sealed to this key.
        return null;
      }
    },
  };
}

export interface WakeAddress {
  /** Apple's address of the phone, in hex. */
  phone: string;
  /** The last day it is good for, in days since 1970 (UTC). */
  lastDay: number;
}

/** What is in a wake address, or null when this server did not get it whole. */
export function openAddress(
  text: string,
  keys: ReadonlyMap<string, AddressKey>,
): WakeAddress | null {
  const [, number, rest] =
    /^([1-9][0-9]{0,2})\.([A-Za-z0-9_-]+)$/.exec(text) ?? [];
  const key = number && keys.get(number);
  if (!key) return null;
  const bytes = Buffer.from(rest, "base64url");
  // One address has one text: else its other spellings would each get the full limit.
  if (
    bytes.length !== POINT + INSIDE + TAG ||
    bytes.toString("base64url") !== rest
  )
    return null;
  const inside = key.open(
    bytes.subarray(0, POINT),
    bytes.subarray(POINT),
    Buffer.from(INFO),
    Buffer.from(number),
  );
  if (!inside) return null;
  const length = inside[2];
  if (length === 0 || length > INSIDE - 3) return null;
  return {
    phone: inside.subarray(3, 3 + length).toString("hex"),
    lastDay: inside.readUInt16BE(0),
  };
}
