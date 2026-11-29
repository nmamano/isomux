// Sending the office's mails (task 3be8a01f): fixed templates per kind,
// text/plain only, through nodemailer to the owner's SMTP account.

import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import { loadMailSettings, type MailSettings } from "./mail-settings.ts";
import { translatorForLanguage } from "../i18n.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";

export type MailKind = "confirm" | "notice" | "test" | "signIn" | "invite";

export interface MailVars {
  memberName: string;
  officeName: string;
  // The address the mail is about (the new address, in a notice).
  address?: string;
  // The confirm or sign-in link, built from the configured Public URL only.
  link?: string;
  language?: SupportedLanguageCode | null;
}

// What a test transport receives: the rendered mail and its inputs.
export interface OutgoingMail {
  kind: MailKind;
  to: string;
  vars: MailVars;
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
  settings: MailSettings,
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
  vars: MailVars,
): { subject: string; text: string } {
  const t = translatorForLanguage(vars.language).t;
  const params = {
    office: vars.officeName,
    member: vars.memberName,
    link: vars.link ?? "",
    address: vars.address ?? "",
  };
  const keys = MAIL_KEYS[kind];
  return {
    subject: t(keys.subject, params).replace(/[\r\n]+/g, " "),
    text: t(keys.body, params),
  };
}

type Transport = (mail: OutgoingMail, settings: MailSettings) => Promise<void>;

const nodemailerTransport: Transport = async (mail, settings) => {
  const transport = nodemailer.createTransport(
    buildTransportOptions(settings) as SMTPTransport.Options,
  );
  try {
    await transport.sendMail({
      from: { name: mail.vars.officeName, address: mail.from },
      to: mail.to,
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
  const e = err as { message?: unknown; responseCode?: unknown };
  let text = typeof e?.message === "string" ? e.message : String(err);
  if (
    typeof e?.responseCode === "number" &&
    !text.includes(String(e.responseCode))
  )
    text = `${e.responseCode} ${text}`;
  if (settings?.password) {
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
  let mail: OutgoingMail;
  try {
    mail = { kind, to, vars, from: settings.from, ...render(kind, vars) };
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

export function _testResetMailSend(): void {
  testTransport = null;
  lastError = null;
  failuresInARow = 0;
  onFailureStreak = () => {};
}
