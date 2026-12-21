// Member email, mail settings and email sign-in request and wire shapes.
// Re-exported by shared/contract-shapes.ts.

// Member sign-in email (task 3be8a01f). Human-only routes (invite:manage).
// GET /api/users/:username/email - the member or an office owner.
export interface MemberEmailRes {
  email: string | null;
  confirmed: boolean;
}
// PUT /api/users/:username/email - an office owner.
export interface MemberEmailReq {
  email: string;
}
export interface MemberEmailSetRes extends MemberEmailRes {
  // "confirm": a confirm link went to the address. "none": no mail (a member
  // who never signed in, or the same confirmed address again).
  mailed: "confirm" | "none";
}

// The office's mail account (task 3be8a01f): GET/PUT/DELETE /api/mail-settings.
export type MailTls = "implicit" | "starttls" | "none";
// "smtp": the owner's own mail account. "relay": Hosted Isomux's mail relay
// (part 6), offered only on a Hosted office.
export type MailMode = "smtp" | "relay";
export interface MailSettingsWire {
  configured: boolean;
  // null when nothing is set up.
  mode: MailMode | null;
  // This office may use the relay (a Hosted office).
  relayAvailable: boolean;
  // A relay key is stored. The key itself is never sent.
  keySet: boolean;
  host: string | null;
  port: number | null;
  tls: MailTls | null;
  user: string | null;
  from: string | null;
  preset: string | null;
  passwordSet: boolean;
  lastError: { message: string; at: number } | null;
}
// A body with no mode is the owner's own account (smtp), as before part 6.
export type MailSettingsReq = MailSmtpReq | MailRelayReq;
export interface MailRelayReq {
  mode: "relay";
  // Absent or empty keeps the stored key (only when the stored mode is relay).
  key?: string;
}
export interface MailSmtpReq {
  mode?: "smtp";
  host: string;
  port: number;
  tls: MailTls;
  user: string;
  // Absent or empty keeps the stored password.
  password?: string;
  from: string;
  preset?: string | null;
}
// POST /api/mail-settings/test - mails the caller's own address.
export interface MailTestRes {
  sentTo: string;
  // The mail carried the caller's confirm link (their address was unconfirmed).
  confirm: boolean;
}

// The office switch for email sign-in (task 3be8a01f part 3):
// GET/PUT /api/email-sign-in.
export type EmailSignInBlockerWire =
  "mail_not_set_up" | "public_url_needed" | "own_email_unconfirmed";
export interface EmailSignInWire {
  enabled: boolean;
  // On, mail set up and the Public URL configured: the wall shows the field.
  live: boolean;
  // What stops the caller from turning it on now (empty: nothing).
  blockers: EmailSignInBlockerWire[];
  // Tell owners about unknown emails (part 4).
  notifyUnknown: boolean;
}
// Each field is optional; a field left out keeps its stored value.
export interface EmailSignInReq {
  enabled?: boolean;
  notifyUnknown?: boolean;
}
// POST /api/users/:username/email/sign-in-link (part 4) - an office owner
// mails a member who never signed in the office address, where they sign in
// with their email and a code (task c87cb819). No body.
export interface MemberSignInLinkRes {
  sentTo: string;
}
// GET /api/unknown-email-cards/:askId (part 4) - the address of an
// unknown-email card, for an owner the card is for. Human only: no ask wire
// carries it.
export interface UnknownEmailCardRes {
  address: string;
}
