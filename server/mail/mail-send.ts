// Sending the office's mails (task 3be8a01f): fixed templates per kind,
// text/plain only, through nodemailer to the owner's SMTP account, or (part 6,
// Hosted only) through Hosted Isomux's mail relay, which renders the same
// templates itself from the fields the office sends.

import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import {
  loadMailSettings,
  type MailSettings,
  type RelayMailSettings,
  type SmtpMailSettings,
} from "./mail-settings.ts";
import { buildPublicOrigin } from "../auth.ts";
import { translatorForLanguage } from "../i18n.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";

export type MailKind = "confirm" | "notice" | "test" | "signIn" | "invite";

export interface MailVars {
  memberName: string;
  officeName: string;
  // The address the mail is about (the new address, in a notice).
  address?: string;
  // The raw /i/ token of a confirm link, or of a wall sign-in row. Over
  // SMTP a confirm link is built here from the configured Public URL only;
  // the relay gets the token and builds the link from the office's Hosted
  // origin. A sign-in mail carries only the code derived from the token
  // (the relay derives it again), never the link.
  token?: string;
  // The code of a wall sign-in mail (server/mail/email-code.ts).
  code?: string;
  language?: SupportedLanguageCode | null;
}

// What a test transport receives: the rendered mail and its inputs.
export interface OutgoingMail {
  kind: MailKind;
  to: string;
  // The caller's vars and the link the mail carries (smtpLink).
  vars: MailVars & { link?: string };
  from: string;
  subject: string;
  text: string;
}

export type SendResult = { ok: true } | { ok: false; error: string };

// Short, so a route that waits on a send answers well inside the office's
// request time limit (120 s), with the error.
const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 15_000;
const MAX_ERROR_LENGTH = 1000;
const FAILURES_BEFORE_PAGE = 3;

// nodemailer's SMTP options for these settings: implicit TLS (secure),
// STARTTLS required, or plaintext to a loopback host only; the certificate is
// always verified; connection, greeting and socket timeouts are short.
export function buildTransportOptions(
  settings: SmtpMailSettings,
): Record<string, unknown> {
  const base = {
    host: settings.host,
    port: settings.port,
    auth: { user: settings.user, pass: settings.password },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  };
  switch (settings.tls) {
    case "implicit":
      return { ...base, secure: true, tls: { rejectUnauthorized: true } };
    case "starttls":
      return {
        ...base,
        secure: false,
        requireTLS: true,
        tls: { rejectUnauthorized: true },
      };
    case "none":
      return { ...base, secure: false };
  }
}

const MAIL_KEYS = {
  confirm: { subject: "mail.confirm.subject", body: "mail.confirm.body" },
  notice: { subject: "mail.notice.subject", body: "mail.notice.body" },
  test: { subject: "mail.test.subject", body: "mail.test.body" },
  signIn: { subject: "mail.signIn.subject", body: "mail.signIn.body" },
  invite: { subject: "mail.invite.subject", body: "mail.invite.body" },
} as const;

function render(
  kind: MailKind,
  vars: MailVars & { link?: string },
): { subject: string; text: string } {
  const t = translatorForLanguage(vars.language).t;
  const params = {
    office: vars.officeName,
    member: vars.memberName,
    link: vars.link ?? "",
    address: vars.address ?? "",
    code: vars.code ?? "",
  };
  const keys = MAIL_KEYS[kind];
  return {
    subject: t(keys.subject, params).replace(/[\r\n]+/g, " "),
    text: t(keys.body, params),
  };
}

type Transport = (
  mail: OutgoingMail,
  settings: SmtpMailSettings,
) => Promise<void>;

// nodemailer refuses a local part that starts with a dot unless it is quoted.
// Our address rule accepts one, so quote it here.
function quoteLeadingDot(address: string): string {
  if (!address.startsWith(".")) return address;
  const at = address.indexOf("@");
  return `"${address.slice(0, at)}"${address.slice(at)}`;
}

const nodemailerTransport: Transport = async (mail, settings) => {
  const transport = nodemailer.createTransport(
    buildTransportOptions(settings) as SMTPTransport.Options,
  );
  try {
    await transport.sendMail({
      from: { name: mail.vars.officeName, address: quoteLeadingDot(mail.from) },
      to: quoteLeadingDot(mail.to),
      subject: mail.subject,
      text: mail.text,
    });
  } finally {
    transport.close();
  }
};

let testTransport: ((mail: OutgoingMail) => Promise<void>) | null = null;
let lastError: { message: string; at: number } | null = null;
let failuresInARow = 0;
let onFailureStreak: (message: string) => void = () => {};

// One line for the owner: the SMTP code and text, never the password (also
// not in the forms an AUTH exchange carries it), no CR/LF, capped.
function cleanError(err: unknown, settings: MailSettings | null): string {
  if (settings?.mode === "relay") return "The mail was not sent.";
  const e = err as { message?: unknown; responseCode?: unknown };
  let text = typeof e?.message === "string" ? e.message : String(err);
  if (
    typeof e?.responseCode === "number" &&
    !text.includes(String(e.responseCode))
  )
    text = `${e.responseCode} ${text}`;
  if (settings?.mode === "smtp" && settings.password) {
    const secrets = [
      settings.password,
      Buffer.from(settings.password).toString("base64"),
      Buffer.from(`\0${settings.user}\0${settings.password}`).toString(
        "base64",
      ),
    ];
    for (const secret of secrets) text = text.split(secret).join("***");
  }
  text = text.replace(/[\r\n]+/g, " ").trim() || "The mail was not sent.";
  return text.length > MAX_ERROR_LENGTH
    ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`
    : text;
}

function recordFailure(message: string): void {
  lastError = { message, at: Date.now() };
  failuresInARow++;
  if (failuresInARow === FAILURES_BEFORE_PAGE) {
    try {
      onFailureStreak(message);
    } catch {
      console.error("[mail] the failed-mail page could not be opened");
    }
  }
}

// The {link} of an SMTP mail: the confirm link, the office address in an
// invite (the person signs in there with their email and a code), nothing
// in the others. The sign-in mail never carries its row's link.
function smtpLink(kind: MailKind, vars: MailVars): string | undefined {
  const origin = buildPublicOrigin().origin;
  if (kind === "invite") return `${origin}/`;
  if (kind === "confirm" && vars.token !== undefined)
    return `${origin}/i/${vars.token}`;
  return undefined;
}

// Render and send one mail. Never throws: a failure (no mail set up, SMTP
// error, timeout) is returned, recorded as the last error, and counted; at 3
// failures in a row the owners get one page.
export async function sendMail(
  kind: MailKind,
  to: string,
  vars: MailVars,
): Promise<SendResult> {
  const settings = loadMailSettings();
  if (!settings) return { ok: false, error: "Mail is not set up." };
  if (settings.mode === "relay") return relaySend(kind, to, vars, settings);
  let mail: OutgoingMail;
  try {
    const withLink = { ...vars, link: smtpLink(kind, vars) };
    mail = {
      kind,
      to,
      vars: withLink,
      from: settings.from,
      ...render(kind, withLink),
    };
  } catch (err) {
    const error = cleanError(err, settings);
    recordFailure(error);
    return { ok: false, error };
  }
  try {
    if (testTransport) await testTransport(mail);
    else await nodemailerTransport(mail, settings);
  } catch (err) {
    const error = cleanError(err, settings);
    recordFailure(error);
    console.error(`[mail] a ${kind} mail was not sent: ${error}`);
    return { ok: false, error };
  }
  failuresInARow = 0;
  lastError = null;
  return { ok: true };
}

// The last send error, with length capped and CR/LF stripped, or null.
export function mailLastError(): { message: string; at: number } | null {
  return lastError ? { ...lastError } : null;
}

// Called once when 3 sends in a row have failed; again only after a success.
export function setOnMailFailureStreak(cb: (message: string) => void): void {
  onFailureStreak = cb;
}

// Replace the SMTP send in tests: `fn` gets each rendered mail and throws to
// simulate a failure. null restores nodemailer.
export function setMailTransportForTest(
  fn: ((mail: OutgoingMail) => Promise<void>) | null,
): void {
  testTransport = fn;
}

// Hosted Isomux's mail relay (part 6). The office sends only these fields;
// the relay renders the mail from its own copy of the templates.
export const MAIL_RELAY_URL = "https://cloud.isomux.com/api/mail/v1/send";
// Covers the body read too. Inside the office's request time limit.
export const MAIL_RELAY_TIMEOUT_MS = 15_000;

// The relay's name for each office kind. The wall's sign-in mail is
// "email-code": the relay derives the code from the token and puts no link
// in it. The invite is "invite-code": no token, and the relay links to the
// office's own address. A refusal is a failed send, with no second try
// under another kind.
export const RELAY_KIND: Record<MailKind, string> = {
  signIn: "email-code",
  confirm: "confirm",
  notice: "notice",
  test: "test",
  invite: "invite-code",
};

// The body of one relay call: never a link, never the key.
export interface RelayBody {
  to: string;
  kind: string;
  memberName: string;
  officeName: string;
  token?: string;
  language?: SupportedLanguageCode;
}

// The owner's line for each relay answer that is not 200.
export const RELAY_ERRORS = {
  refused: "The mail relay refused this mail.",
  badKey:
    "The mail relay key was refused. Make a new key on your office's page on the Hosted Isomux dashboard.",
  dailyCap:
    "The mail relay's daily limit is reached. It resets at midnight UTC.",
  noAnswer: "The mail relay did not answer.",
} as const;

let relayUrl = MAIL_RELAY_URL;
let relayFetch: typeof fetch | null = null;
let relayTimeoutMs = MAIL_RELAY_TIMEOUT_MS;

// One relay call: Bearer key, no redirect followed, the deadline covers the
// body read. 400 -> refused, 401 -> badKey, 429 -> dailyCap, anything else
// (a 3xx, a 5xx, no answer in time) -> noAnswer. The result goes through the
// same failure count and last error as an SMTP send.
async function relaySend(
  kind: MailKind,
  to: string,
  vars: MailVars,
  settings: RelayMailSettings,
): Promise<SendResult> {
  const body: RelayBody = {
    to,
    kind: RELAY_KIND[kind],
    memberName: vars.memberName,
    officeName: vars.officeName,
    ...(vars.token !== undefined ? { token: vars.token } : {}),
    ...(vars.language ? { language: vars.language } : {}),
  };
  const error = await relayCall(settings.key, body);
  if (error) {
    recordFailure(error);
    console.error(`[mail] a ${kind} mail was not sent: ${error}`);
    return { ok: false, error };
  }
  failuresInARow = 0;
  lastError = null;
  return { ok: true };
}

// One POST to the relay; null when it answered 200, else the owner's line.
// Never throws, and never puts the key or the relay's text in the line.
async function relayCall(key: string, body: RelayBody): Promise<string | null> {
  const signal = AbortSignal.timeout(relayTimeoutMs);
  // The deadline covers the body read too.
  const deadline = new Promise<string>((resolve) =>
    signal.addEventListener("abort", () => resolve(RELAY_ERRORS.noAnswer), {
      once: true,
    }),
  );
  const call = async (): Promise<string | null> => {
    const res = await (relayFetch ?? fetch)(relayUrl, {
      method: "POST",
      redirect: "manual",
      signal,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    await res.text();
    switch (res.status) {
      case 200:
        return null;
      case 400:
        return RELAY_ERRORS.refused;
      case 401:
        return RELAY_ERRORS.badKey;
      case 429:
        return RELAY_ERRORS.dailyCap;
      default:
        return RELAY_ERRORS.noAnswer;
    }
  };
  try {
    return await Promise.race([call(), deadline]);
  } catch {
    return RELAY_ERRORS.noAnswer;
  }
}

// Point the relay at a test server: `url` and `fetchImpl` replace the real
// ones, `timeoutMs` the deadline. null restores them.
export function setMailRelayForTest(
  seam: { url?: string; fetchImpl?: typeof fetch; timeoutMs?: number } | null,
): void {
  relayUrl = seam?.url ?? MAIL_RELAY_URL;
  relayFetch = seam?.fetchImpl ?? null;
  relayTimeoutMs = seam?.timeoutMs ?? MAIL_RELAY_TIMEOUT_MS;
}

export function _testResetMailSend(): void {
  setMailRelayForTest(null);
  testTransport = null;
  lastError = null;
  failuresInARow = 0;
  onFailureStreak = () => {};
}
