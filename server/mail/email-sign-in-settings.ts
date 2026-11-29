// The office switch for email sign-in (task 3be8a01f part 3), and whether
// owners hear about unknown emails (part 4, absent = on), in
// ~/.isomux/mail/sign-in.json (mode 0600): in backups and office moves, as a
// live setting (office-config.json is read once at boot). Off by default.
//
// "Live" is checked on every request: the switch is on, mail is set up and
// the Public URL is the configured origin. If mail or the Public URL goes
// away later, the wall hides the email field and sends nothing, and the
// stored switch stays as it is.

import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { MAIL_DIR, ensureMailDir, getMemberEmail } from "./member-emails.ts";
import { loadMailSettings } from "./mail-settings.ts";
import { buildPublicOrigin } from "../auth.ts";
import { atomicWriteFileSync } from "../persistence.ts";

export const EMAIL_SIGN_IN_FILE = join(MAIL_DIR, "sign-in.json");

export interface EmailSignInSettings {
  enabled: boolean;
  // Tell owners about unknown emails (part 4): absent = on.
  notifyUnknown: boolean;
}

// Why the switch cannot turn on now, in the order the UI shows them.
export type EmailSignInBlocker =
  "mail_not_set_up" | "public_url_needed" | "own_email_unconfirmed";

// Read from disk each time: a small file, and no cache to go stale.
export function loadEmailSignIn(): EmailSignInSettings {
  if (!existsSync(EMAIL_SIGN_IN_FILE))
    return { enabled: false, notifyUnknown: true };
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(EMAIL_SIGN_IN_FILE, "utf8"),
    );
    const obj =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : {};
    return {
      enabled: obj.enabled === true,
      notifyUnknown: obj.notifyUnknown !== false,
    };
  } catch {
    console.error(
      "[mail] could not read mail/sign-in.json; email sign-in is off",
    );
    return { enabled: false, notifyUnknown: true };
  }
}

// Writes the settings; a field left out keeps its stored value. The caller
// checked the preconditions for a turn-on.
export function saveEmailSignIn(change: Partial<EmailSignInSettings>): void {
  const next = { ...loadEmailSignIn(), ...change };
  ensureMailDir();
  atomicWriteFileSync(
    EMAIL_SIGN_IN_FILE,
    JSON.stringify(
      { enabled: next.enabled, notifyUnknown: next.notifyUnknown },
      null,
      2,
    ),
    0o600,
  );
}

const publicUrlConfigured = () => buildPublicOrigin().source === "config";

// What stops a turn-on by this member now (empty: it can turn on).
export function emailSignInBlockers(userId: string): EmailSignInBlocker[] {
  const blockers: EmailSignInBlocker[] = [];
  if (!loadMailSettings()) blockers.push("mail_not_set_up");
  if (!publicUrlConfigured()) blockers.push("public_url_needed");
  if (getMemberEmail(userId)?.confirmedAt == null)
    blockers.push("own_email_unconfirmed");
  return blockers;
}

// The switch is on, mail is set up and the Public URL is configured.
export function emailSignInLive(): boolean {
  return (
    loadEmailSignIn().enabled && !!loadMailSettings() && publicUrlConfigured()
  );
}

export function _testResetEmailSignIn(): void {}
