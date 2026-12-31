// The sealed address: everything the relay knows about a phone is inside it,
// so the relay stores nothing.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { base64UrlDecode, base64UrlEncode } from "../shared/web-push.ts";

export type Phone = "ios" | "android";

export type Registration = {
  phone: Phone;
  /** The phone's address at Apple or Google. Apple's in small letters. */
  token: string;
  /** The office's public push key: 65 bytes, base64url without padding. */
  key: string;
  /** The app's own id for the office. */
  id: string;
  /** Seconds since 1970. Nothing is refused by age today. */
  issuedAt: number;
};

export type Opened =
  | { ok: true; registration: Registration }
  /** unknown_key: sealed with a key that this relay does not have. */
  | { ok: false; reason: "malformed" | "unknown_key" };

export interface Sealer {
  /** base64url of: key id (8 bytes), nonce (12 bytes), ciphertext. */
  seal(registration: Registration): string;
  open(text: string): Opened;
}

const KEY_ID_BYTES = 8;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Made from the key itself: with a wrong key file, an address has an unknown
 * key and does not look broken.
 */
function sealKeyId(key: Uint8Array): Buffer {
  return createHash("sha256")
    .update("isomux push relay sealing key\0")
    .update(key)
    .digest()
    .subarray(0, KEY_ID_BYTES);
}

// Joined by spaces, which no field has. JSON would double a token of quote
// marks, and an office takes an address of at most 2,048 characters.
function pack({ phone, issuedAt, key, id, token }: Registration): string {
  return [phone, issuedAt, key, id, token].join(" ");
}

function unpack(text: string): Registration {
  const [phone, issuedAt, key, id, token] = text.split(" ");
  return { phone: phone as Phone, issuedAt: Number(issuedAt), key, id, token };
}

/** Seals with the first key and opens with all of them. Each has 32 bytes. */
export function createSealer(keys: readonly Uint8Array[]): Sealer {
  const byId = new Map(
    keys.map((key) => [sealKeyId(key).toString("hex"), key]),
  );
  const newest = keys[0];
  const newestId = sealKeyId(newest);
  return {
    seal(registration) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", newest, nonce);
      cipher.setAAD(newestId);
      return base64UrlEncode(
        Buffer.concat([
          newestId,
          nonce,
          cipher.update(pack(registration), "utf8"),
          cipher.final(),
          cipher.getAuthTag(),
        ]),
      );
    },
    open(text) {
      const bytes = base64UrlDecode(text);
      if (!bytes || bytes.length <= KEY_ID_BYTES + NONCE_BYTES + TAG_BYTES)
        return { ok: false, reason: "malformed" };
      const id = bytes.subarray(0, KEY_ID_BYTES);
      const key = byId.get(Buffer.from(id).toString("hex"));
      if (!key) return { ok: false, reason: "unknown_key" };
      const sealedAt = KEY_ID_BYTES + NONCE_BYTES;
      const cipher = createDecipheriv(
        "aes-256-gcm",
        key,
        bytes.subarray(KEY_ID_BYTES, sealedAt),
      );
      cipher.setAAD(id);
      cipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
      try {
        const plain = Buffer.concat([
          cipher.update(bytes.subarray(sealedAt, bytes.length - TAG_BYTES)),
          cipher.final(),
        ]);
        return { ok: true, registration: unpack(plain.toString("utf8")) };
      } catch {
        return { ok: false, reason: "malformed" };
      }
    },
  };
}
