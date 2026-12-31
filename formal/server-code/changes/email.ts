// Mail: a mail goes into a list. The office has mail and a public address.
import type { Changes } from "../code.ts";
import { replaceFunction } from "../text.ts";
import { signin } from "./signin.ts";

export const email: Changes = {
  files: {
    ...signin.files,
    "server/mail/mail-send.ts": () => `
export const outbox = { mails: [] as { kind: string; to: string; token: string; code: string }[] };
export const sendMail = async (kind: string, to: string, vars: { token?: string; code?: string }) => {
  if (vars.token) outbox.mails = [...outbox.mails, { kind, to, token: vars.token, code: vars.code ?? "" }];
  return { ok: true };
};
export const mailLastError = () => null;
export const setOnMailFailureStreak = (_cb: (message: string) => void) => {};
export const MAIL_RELAY_URL = "";
`,
    "server/mail/mail-settings.ts": replaceFunction(
      "loadMailSettings",
      'export function loadMailSettings(): any {\n  return { mode: "relay", key: "k" };\n}',
    ),
    "server/public-origin.ts": replaceFunction(
      "buildPublicOrigin",
      'export function buildPublicOrigin(): any {\n  return { origin: "https://office.x", isHttps: true, source: "config" };\n}',
    ),
    // The owners' card about an address that no member holds is not in the model.
    "server/mail/unknown-email.ts": replaceFunction(
      "noteUnknownEmail",
      "export function noteUnknownEmail(_email: string, _stillCurrent: () => boolean): void {}",
    ),
    // One code for each token.
    "server/mail/email-code.ts": replaceFunction(
      "emailCodeOf",
      'export function emailCodeOf(rawToken: string): string {\n  return rawToken.replace(/_+$/, "").padStart(10, "0");\n}',
    ),
  },
};
