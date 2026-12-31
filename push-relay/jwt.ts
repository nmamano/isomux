// Signs the tokens that Apple and Google ask for.
import { sign, type KeyObject } from "node:crypto";
import { base64UrlEncode } from "../shared/web-push.ts";

export function signJwt(
  alg: "ES256" | "RS256",
  kid: string,
  claims: Record<string, unknown>,
  key: KeyObject,
): string {
  const part = (value: unknown) =>
    base64UrlEncode(Buffer.from(JSON.stringify(value)));
  const text = `${part({ alg, kid, typ: "JWT" })}.${part(claims)}`;
  // dsaEncoding is for ES256 only: a JWT holds r || s. RSA ignores it.
  const signature = sign("sha256", Buffer.from(text), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `${text}.${base64UrlEncode(signature)}`;
}
