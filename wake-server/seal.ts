// How the app seals a wake address (address.ts), for the tests of this server.
import { createCipheriv, createECDH } from "node:crypto";
import { hpkeKeys, INFO, INSIDE } from "./address.ts";

export function sealAddress(
  /** The public half of the key, 65 bytes. */
  publicKey: Uint8Array,
  number: string,
  { phone, lastDay }: { phone: string; lastDay: number },
): string {
  const mine = createECDH("prime256v1");
  const enc = mine.generateKeys();
  const { key, nonce } = hpkeKeys(
    mine.computeSecret(publicKey),
    enc,
    publicKey,
    Buffer.from(INFO),
  );
  const inside = Buffer.alloc(INSIDE);
  inside.writeUInt16BE(lastDay, 0);
  inside[2] = phone.length / 2;
  inside.write(phone, 3, "hex");
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(number));
  const sealed = Buffer.concat([
    enc,
    cipher.update(inside),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${number}.${sealed.toString("base64url")}`;
}
