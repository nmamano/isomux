// The code of a wall sign-in mail (task f483767d): 10 digits derived from the
// link token, so the mail, the /i/ page and the Hosted relay compute the same
// code and no plaintext code is stored. The code works only in the browser
// that asked (the pending cookie), for at most EMAIL_CODE_WRONG_TRIES wrong
// tries.

import { createHmac } from "crypto";

// Wrong tries that kill a code. The link in the same mail still works. The
// email-link limit allows at most 10 wall mails a day per address, so at most
// 50 wrong tries a day per address.
export const EMAIL_CODE_WRONG_TRIES = 5;

// The HMAC message. The Hosted relay has a copy (relayEmailCodeOf in
// control-plane/mail-relay.ts): a change here changes every relay mail.
const LABEL = "isomux email sign-in code v1";

// The code of a link token: 10 digits, leading zeros kept.
export function emailCodeOf(rawToken: string): string {
  const mac = createHmac("sha256", Buffer.from(rawToken, "utf8"))
    .update(LABEL)
    .digest();
  return (mac.readBigUInt64BE(0) % 10_000_000_000n)
    .toString()
    .padStart(10, "0");
}

// Digits joined by spaces or dashes on one line. A line break ends a run: the
// code is alone on its line in the mail, and the next line can start with a
// number.
const RUN = /\d(?:[ \t‐-―−-]*\d)*/g;

// The 10-digit code in what a person typed or pasted, or null. NFKC first, so
// the full-width digits of a Chinese or Japanese keyboard count. The first run
// of exactly 10 digits wins; a longer run is never cut to 10.
export function parseEmailCode(input: string): string | null {
  for (const run of input.normalize("NFKC").match(RUN) ?? []) {
    const digits = run.replace(/\D/g, "");
    if (digits.length === 10) return digits;
  }
  return null;
}

// The code binding of a wall row, by the row's token hash: sha256 of the
// asking browser's pending cookie, sha256 of the code, the wrong tries. In
// memory only: a 10-digit code's hash on disk gives the code to a reader of
// the file in minutes. A restart ends every pending code (the link still
// works). server/auth.ts drops an entry with its row on every path; a row
// with no entry takes no code.
export interface CodeBinding {
  pendingHash: string;
  codeHash: string;
  wrongTries: number;
}
export const codeBindings = new Map<string, CodeBinding>();
export function dropCodeBindings(keys: Iterable<string>): void {
  for (const k of keys) codeBindings.delete(k);
}
