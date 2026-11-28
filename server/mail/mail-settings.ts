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
  MailSettingsReq,
  MailSettingsWire,
  MailTls,
} from "../../shared/contract-shapes.ts";

export const MAIL_SETTINGS_FILE = join(MAIL_DIR, "settings.json");

export interface MailSettings {
  host: string;
  port: number;
  tls: MailTls;
  user: string;
  password: string;
  from: string;
  preset: string | null;
}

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

function isMailSettings(v: unknown): v is MailSettings {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.host === "string" &&
    typeof s.port === "number" &&
    TLS_MODES.includes(s.tls as MailTls) &&
    typeof s.user === "string" &&
    typeof s.password === "string" &&
    typeof s.from === "string" &&
    (s.preset === null || typeof s.preset === "string")
  );
}

export function loadMailSettings(): MailSettings | null {
  if (!existsSync(MAIL_SETTINGS_FILE)) return null;
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(MAIL_SETTINGS_FILE, "utf8"),
    );
    return isMailSettings(parsed) ? parsed : null;
  } catch {
    // The file name only: the file holds the password.
    console.error("[mail] could not read mail/settings.json");
    return null;
  }
}

const refuse = (message: string): SaveMailSettingsResult => ({
  ok: false,
  code: "invalid_request",
  message,
});

// Validate and save. A request without a password keeps the stored one.
export function saveMailSettings(req: MailSettingsReq): SaveMailSettingsResult {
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
  const password = typed || loadMailSettings()?.password || "";
  if (!password) return refuse("Enter the password.");
  const preset =
    typeof req.preset === "string" && req.preset.length <= 32
      ? req.preset
      : null;
  const settings: MailSettings = {
    host,
    port,
    tls: req.tls,
    user,
    password,
    from,
    preset,
  };
  ensureMailDir();
  atomicWriteFileSync(
    MAIL_SETTINGS_FILE,
    JSON.stringify(settings, null, 2),
    0o600,
  );
  return { ok: true, settings };
}

export function clearMailSettings(): void {
  rmSync(MAIL_SETTINGS_FILE, { force: true });
}

export function toMailSettingsWire(
  s: MailSettings | null,
  lastError: { message: string; at: number } | null = null,
): MailSettingsWire {
  return {
    configured: s !== null,
    host: s?.host ?? null,
    port: s?.port ?? null,
    tls: s?.tls ?? null,
    user: s?.user ?? null,
    from: s?.from ?? null,
    preset: s?.preset ?? null,
    passwordSet: !!s?.password,
    lastError,
  };
}

// Settings live only on disk; nothing to reset. Kept so the harness resets
// every mail module the same way.
export function _testResetMailSettings(): void {}
