// The office's outgoing mail account (task 3be8a01f): SMTP to a mail account
// the owner already has. Kept in ~/.isomux/mail/settings.json (mode 0600),
// never in an environment agents get; every read the UI gets masks the
// password.

import { existsSync, readFileSync, rmSync } from "fs";
import { isIP } from "net";
import { join } from "path";
import { MAIL_DIR, ensureMailDir } from "./member-emails.ts";
import { atomicWriteFileSync } from "../persistence.ts";
import { normalizeEmail } from "../../shared/member-email.ts";
import type {
  MailRelayReq,
  MailSettingsReq,
  MailSettingsWire,
  MailTls,
} from "../../shared/contract-shapes.ts";

export const MAIL_SETTINGS_FILE = join(MAIL_DIR, "settings.json");

// The owner's own mail account. A file written before part 6 has no mode and
// reads as this.
export interface SmtpMailSettings {
  mode: "smtp";
  host: string;
  port: number;
  tls: MailTls;
  user: string;
  password: string;
  from: string;
  preset: string | null;
}

// Hosted Isomux's mail relay (task 3be8a01f part 6): the office's relay key
// only. Offered only on a Hosted office.
export interface RelayMailSettings {
  mode: "relay";
  key: string;
}

export type MailSettings = SmtpMailSettings | RelayMailSettings;

// A relay key as cloud.isomux.com makes it: "imr_" and 32 random bytes in
// base64url. A shorter paste is a mis-paste.
export const MAIL_RELAY_KEY_SHAPE = /^imr_[A-Za-z0-9_-]{43}$/;

export type SaveMailSettingsResult =
  | { ok: true; settings: MailSettings }
  | { ok: false; code: "invalid_request"; message: string };

// True only for a host that is a loopback IP literal (127.0.0.0/8, ::1) or
// exactly "localhost": plaintext SMTP is allowed only there. A name such as
// "127.example.com" is not loopback: the test is on the parsed address, never
// on a string prefix.
export function isLoopbackSmtpHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (h === "localhost") return true;
  const kind = isIP(h);
  if (kind === 4) return h.split(".")[0] === "127";
  if (kind === 6) return h === "::1" || h === "0:0:0:0:0:0:0:1";
  return false;
}

const TLS_MODES: readonly MailTls[] = ["implicit", "starttls", "none"];

// An smtp file, with or without the mode field (a file from before part 6 has
// none).
function isSmtpSettings(v: unknown): v is Omit<SmtpMailSettings, "mode"> {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    (s.mode === undefined || s.mode === "smtp") &&
    typeof s.host === "string" &&
    typeof s.port === "number" &&
    TLS_MODES.includes(s.tls as MailTls) &&
    typeof s.user === "string" &&
    typeof s.password === "string" &&
    typeof s.from === "string" &&
    (s.preset === null || typeof s.preset === "string")
  );
}

function isRelaySettings(v: unknown): v is RelayMailSettings {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    s.mode === "relay" &&
    typeof s.key === "string" &&
    MAIL_RELAY_KEY_SHAPE.test(s.key)
  );
}

/** The settings a mail/settings.json text holds, or null when it does not
 *  read as mail settings. */
export function parseMailSettings(text: string): MailSettings | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (isRelaySettings(parsed)) return { mode: "relay", key: parsed.key };
  return isSmtpSettings(parsed) ? { ...parsed, mode: "smtp" } : null;
}

export function loadMailSettings(): MailSettings | null {
  if (!existsSync(MAIL_SETTINGS_FILE)) return null;
  let settings: MailSettings | null = null;
  try {
    settings = parseMailSettings(readFileSync(MAIL_SETTINGS_FILE, "utf8"));
  } catch {
    // Unreadable: logged below.
  }
  // The file name only: the file holds the password.
  if (!settings) console.error("[mail] could not read mail/settings.json");
  return settings;
}

const refuse = (message: string): SaveMailSettingsResult => ({
  ok: false,
  code: "invalid_request",
  message,
});

// Validate and save. A request without a password keeps the stored one, and
// one without a key keeps the stored key, each only from a file of the same
// mode. A relay request on a self-hosted office (`hosted` false) is refused.
export function saveMailSettings(
  req: MailSettingsReq,
  opts: { hosted: boolean } = { hosted: false },
): SaveMailSettingsResult {
  const read = readMailSettings(req, opts);
  if (read.ok) write(read.settings);
  return read;
}

// The settings that a save of this request would store, or its refusal. Saves
// nothing.
export function readMailSettings(
  req: MailSettingsReq,
  opts: { hosted: boolean },
): SaveMailSettingsResult {
  if (req.mode === "relay") return readRelay(req, opts.hosted);
  if (req.mode !== undefined && req.mode !== "smtp")
    return refuse("Choose how the office sends mail.");
  const host = typeof req.host === "string" ? req.host.trim() : "";
  if (!host || /[\s/]/.test(host)) return refuse("Enter the SMTP server.");
  const port = req.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return refuse("Enter a port from 1 to 65535.");
  if (!TLS_MODES.includes(req.tls)) return refuse("Choose a TLS mode.");
  if (req.tls === "none" && !isLoopbackSmtpHost(host))
    return refuse(
      "Without TLS, Isomux sends mail only to a server on this machine.",
    );
  const user = typeof req.user === "string" ? req.user.trim() : "";
  if (!user || /[\r\n]/.test(user)) return refuse("Enter the user name.");
  const from = normalizeEmail(typeof req.from === "string" ? req.from : "");
  if (!from) return refuse("Enter one email address for From.");
  const typed = typeof req.password === "string" ? req.password : "";
  if (/[\r\n]/.test(typed)) return refuse("The password has a line break.");
  const stored = loadMailSettings();
  const password =
    typed || (stored?.mode === "smtp" ? stored.password : "") || "";
  if (!password) return refuse("Enter the password.");
  const preset =
    typeof req.preset === "string" && req.preset.length <= 32
      ? req.preset
      : null;
  const settings: MailSettings = {
    mode: "smtp",
    host,
    port,
    tls: req.tls,
    user,
    password,
    from,
    preset,
  };
  return { ok: true, settings };
}

// The relay key only. A save with no key keeps a stored relay key.
function readRelay(req: MailRelayReq, hosted: boolean): SaveMailSettingsResult {
  if (!hosted) return refuse("The mail relay is only for Hosted offices.");
  const typed = typeof req.key === "string" ? req.key.trim() : "";
  const stored = loadMailSettings();
  const key = typed || (stored?.mode === "relay" ? stored.key : "");
  if (!key) return refuse("Paste the mail relay key.");
  if (!MAIL_RELAY_KEY_SHAPE.test(key))
    return refuse(
      "That is not a whole mail relay key. Copy it again from your office's page on the Hosted Isomux dashboard.",
    );
  return { ok: true, settings: { mode: "relay", key } };
}

function write(settings: MailSettings): void {
  ensureMailDir();
  atomicWriteFileSync(
    MAIL_SETTINGS_FILE,
    JSON.stringify(settings, null, 2),
    0o600,
  );
}

// Whether there is a file, readable or not.
export const mailSettingsStored = (): boolean => existsSync(MAIL_SETTINGS_FILE);

export function clearMailSettings(): void {
  rmSync(MAIL_SETTINGS_FILE, { force: true });
}

// The masked view: never the password or the relay key.
export function toMailSettingsWire(
  s: MailSettings | null,
  lastError: { message: string; at: number } | null = null,
  relayAvailable = false,
): MailSettingsWire {
  const smtp = s?.mode === "smtp" ? s : null;
  return {
    configured: s !== null,
    mode: s?.mode ?? null,
    relayAvailable,
    keySet: s?.mode === "relay" && !!s.key,
    host: smtp?.host ?? null,
    port: smtp?.port ?? null,
    tls: smtp?.tls ?? null,
    user: smtp?.user ?? null,
    from: smtp?.from ?? null,
    preset: smtp?.preset ?? null,
    passwordSet: !!smtp?.password,
    lastError,
  };
}

// Settings live only on disk; nothing to reset. Kept so the harness resets
// every mail module the same way.
export function _testResetMailSettings(): void {}
