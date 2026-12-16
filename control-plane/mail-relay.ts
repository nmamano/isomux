// Hosted Isomux's mail relay (task 3be8a01f part 6; design in
// internal-docs/member-email-sign-in-design.md, "Hosted").
//
// A Hosted office with no mail account of its own sends its sign-in mails
// here, with its relay key as its only credential. It sends only {to, kind,
// memberName, officeName, token, language}. The relay renders the mail from
// its own copy of the office's templates (mail-relay-templates.ts) and builds
// the link from the office's own hostname (the instance row), never from the
// request. So a key can do no more than mail its own office's address or /i/
// link to an address, up to MAIL_RELAY_DAILY_CAP a day (and all offices together up to
// MAIL_RELAY_TOTAL_DAILY_CAP: the relay shares the Resend account's free-plan
// quota of 100 a day with cloud sign-in).
//
// Keys: random, "imr_" + 32 bytes base64url; only the sha256 is stored
// (mail_relay_keys), at most one active per office. The account owner makes
// one on the office page (makeMailRelayKey, which revokes the one before); an
// operator revokes from the CLI (revokeMailRelayKeys). The provisioner issues
// one for a new box in the installer's first step (issueMailRelayKey).

import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { officeStillServed } from "./office-served.ts";
import {
  RELAY_LANGUAGES,
  RELAY_NEUTRAL_NAMES,
  RELAY_TEMPLATES,
  type RelayLanguage,
} from "./mail-relay-templates.ts";
import type { InstanceRow, Store } from "./store.ts";

/** Every key starts with this, so a paste is recognisable. */
export const MAIL_RELAY_KEY_PREFIX = "imr_";
/** A key: the prefix and 32 random bytes in base64url. */
export const MAIL_RELAY_KEY_SHAPE = /^imr_[A-Za-z0-9_-]{43}$/;
/** Mails one office may send through the relay per UTC day. */
export const MAIL_RELAY_DAILY_CAP = 20;
/** Mails all offices together may send through the relay per UTC day (the
 * sum of mail_relay_days for the day). */
export const MAIL_RELAY_TOTAL_DAILY_CAP = 50;
/** Longest member or office name the body may carry. */
export const MAIL_RELAY_FIELD_MAX = 100;
/** Longest name the mail shows, after sanitizeRelayName. */
export const MAIL_RELAY_NAME_MAX = 60;
/** The relay's kinds. "email-code" is the office's sign-in mail: the code
 * only (task c87cb819). "invite-code" is the office's invite: the office
 * address, where the person signs in with their email and a code. "email" and
 * "invite" are the link mails of offices from before task c87cb819. */
export const MAIL_RELAY_KINDS = [
  "email",
  "email-code",
  "confirm",
  "notice",
  "test",
  "invite",
  "invite-code",
] as const;
export type MailRelayKind = (typeof MAIL_RELAY_KINDS)[number];
/** The kinds that carry a token. The others must not have one. An
 * "email-code" mail shows only the code derived from its token. */
export const MAIL_RELAY_LINK_KINDS: readonly MailRelayKind[] = [
  "email",
  "email-code",
  "confirm",
  "invite",
];
/** The relay's copy of the office's emailCodeOf (server/mail/email-code.ts),
 * held equal by a drift test: the code of an "email-code" mail. */
export function relayEmailCodeOf(token: string): string {
  const mac = createHmac("sha256", Buffer.from(token, "utf8"))
    .update("isomux email sign-in code v1")
    .digest();
  return (mac.readBigUInt64BE(0) % 10_000_000_000n)
    .toString()
    .padStart(10, "0");
}
/** An office's /i/ token: 32 bytes in base64url. */
export const MAIL_RELAY_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** The office host suffix a link may use: exactly one label under it. */
export const MAIL_RELAY_OFFICE_DOMAIN = "isomux.app";

/** A body that passed checkRelayBody. Names are raw (at most
 * MAIL_RELAY_FIELD_MAX); renderRelayMail sanitizes them. */
export interface RelayMailRequest {
  to: string;
  kind: MailRelayKind;
  memberName: string;
  officeName: string;
  token: string | null;
  language: RelayLanguage;
}

/** One mail as the relay sends it. */
export interface RelayMail {
  to: string;
  /** The display name of From: the sanitized office name, or "Isomux". */
  fromName: string;
  subject: string;
  text: string;
}

/** Sends one rendered mail (the Resend call in the web tier). Throws or
 * returns false on a failure. */
export type RelaySender = (mail: RelayMail) => Promise<boolean>;

export type RelayResult =
  | { ok: true }
  | {
      ok: false;
      reason: "bad_key" | "bad_request" | "daily_cap" | "send_failed";
    };

export type MakeKeyResult =
  { ok: true; key: string } | { ok: false; reason: "not_found" };

/**
 * The office's normalizeEmail (shared/member-email.ts), copied: the control
 * plane may not import shared/. A drift test runs both on one fixture set.
 */
export function normalizeRelayEmail(raw: string): string | null {
  const s = raw.trim().normalize("NFC");
  if (!s || /\s/.test(s)) return null;
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@") || at === s.length - 1) return null;
  const local = s.slice(0, at).toLowerCase();
  if (!/^[\x21-\x7e]+$/.test(local) || /[<>()[\]\\,;:"]/.test(local))
    return null;
  const domain = toAsciiDomain(s.slice(at + 1).toLowerCase());
  if (!domain) return null;
  const email = `${local}@${domain}`;
  return email.length <= MAX_EMAIL_LENGTH ? email : null;
}

const MAX_EMAIL_LENGTH = 254;

function toAsciiDomain(domain: string): string | null {
  if (/[/:?#[\]\\%@]/.test(domain)) return null;
  let ascii: string;
  try {
    ascii = new URL(`http://${domain}/`).hostname;
  } catch {
    return null;
  }
  if (ascii !== ascii.toLowerCase()) return null;
  const labels = ascii.split(".");
  if (
    labels.some(
      (l) => l.length === 0 || l.length > 63 || !/^[a-z0-9-]+$/.test(l),
    )
  )
    return null;
  return ascii;
}

/**
 * A name as the mail shows it: only letters (\p{L}), marks (\p{M}), digits
 * (\p{N}), space and - ' & _ , ( ) are kept; every other character becomes a
 * space (so "evil.example/login" is "evil example login", no link); spaces
 * collapsed, trimmed, cut to MAIL_RELAY_NAME_MAX. "" when nothing is left
 * (the caller then uses the neutral word).
 */
export function sanitizeRelayName(raw: string): string {
  const kept = raw
    .replace(/[^\p{L}\p{M}\p{N} \-'&_,()]/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  // Cut by code point, so a cut never splits a surrogate pair.
  return Array.from(kept).slice(0, MAIL_RELAY_NAME_MAX).join("").trim();
}

const BODY_FIELDS = new Set([
  "to",
  "kind",
  "memberName",
  "officeName",
  "token",
  "language",
]);

function isName(v: unknown): v is string {
  return typeof v === "string" && v.length <= MAIL_RELAY_FIELD_MAX;
}

/**
 * The body as the relay accepts it, or null (400): `to` one address,
 * `kind` one of MAIL_RELAY_KINDS, `token` present and of
 * MAIL_RELAY_TOKEN_SHAPE exactly for the link kinds and absent for the
 * others, `language` a supported code or absent (English), both names
 * strings of at most MAIL_RELAY_FIELD_MAX characters. No other field.
 */
export function checkRelayBody(body: unknown): RelayMailRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => !BODY_FIELDS.has(k))) return null;
  const to = typeof b.to === "string" ? normalizeRelayEmail(b.to) : null;
  if (!to) return null;
  const kind = MAIL_RELAY_KINDS.find((k) => k === b.kind);
  if (!kind) return null;
  let token: string | null = null;
  if (MAIL_RELAY_LINK_KINDS.includes(kind)) {
    if (typeof b.token !== "string" || !MAIL_RELAY_TOKEN_SHAPE.test(b.token))
      return null;
    token = b.token;
  } else if (b.token !== undefined) return null;
  let language: RelayLanguage = "en";
  if (b.language !== undefined) {
    const found = RELAY_LANGUAGES.find((l) => l === b.language);
    if (!found) return null;
    language = found;
  }
  if (!isName(b.memberName) || !isName(b.officeName)) return null;
  return {
    to,
    kind,
    memberName: b.memberName,
    officeName: b.officeName,
    token,
    language,
  };
}

/**
 * The office address: https://<hostname>/, only when `hostname` is exactly
 * one label under MAIL_RELAY_OFFICE_DOMAIN (the control plane's copy of the
 * office's isHostedOfficeOrigin). Else null.
 */
export function relayOfficeAddress(hostname: string): string | null {
  const suffix = `.${MAIL_RELAY_OFFICE_DOMAIN}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return null;
  return `https://${hostname}/`;
}

/** The office link: https://<hostname>/i/<token>, for a hostname
 * relayOfficeAddress takes and a token of MAIL_RELAY_TOKEN_SHAPE. Else null. */
export function relayLink(hostname: string, token: string): string | null {
  const address = relayOfficeAddress(hostname);
  if (!address || !MAIL_RELAY_TOKEN_SHAPE.test(token)) return null;
  return `${address}i/${token}`;
}

/** The {link} of a checked request's mail from this hostname: the office
 * address for "invite-code", none for "email-code" (the code only), the /i/
 * link for the other token kinds, none for the rest. undefined when the
 * hostname (or the token) is not one a link may use. */
function relayLinkFor(
  req: RelayMailRequest,
  hostname: string,
): string | null | undefined {
  if (req.kind === "invite-code")
    return relayOfficeAddress(hostname) ?? undefined;
  if (req.token === null) return null;
  const link = relayLink(hostname, req.token);
  if (!link) return undefined;
  return req.kind === "email-code" ? null : link;
}

const PLACEHOLDER = /\{(\w+)\}/g;

/** The office's interpolate (shared/i18n/translate.ts): one pass, so a value
 * is never read as a placeholder. */
function fill(template: string, params: Record<string, string>): string {
  return template.replace(PLACEHOLDER, (match, name: string) =>
    name in params ? params[name] : match,
  );
}

/** The mail for a checked request: the template of its kind and language,
 * the sanitized names (the neutral word for an empty one), {address} = to,
 * {link} = `link`. */
export function renderRelayMail(
  req: RelayMailRequest,
  link: string | null,
): RelayMail {
  const neutral = RELAY_NEUTRAL_NAMES[req.language];
  const office = sanitizeRelayName(req.officeName);
  const member = sanitizeRelayName(req.memberName);
  const params = {
    office: office || neutral.office,
    member: member || neutral.member,
    address: req.to,
    link: link ?? "",
    // The relay derives the code: the office never sends it.
    code:
      req.kind === "email-code" && req.token !== null
        ? relayEmailCodeOf(req.token)
        : "",
  };
  const template = RELAY_TEMPLATES[req.language][req.kind];
  return {
    to: req.to,
    fromName: office || "Isomux",
    subject: fill(template.subject, params).replace(/[\r\n]+/g, " "),
    text: fill(template.body, params),
  };
}

const DAY_MS = 86_400_000;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The domain part of an address, for the log. */
function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1);
}

/** The office a key names, while Hosted still serves it, or null. */
async function officeForKey(
  store: Store,
  key: string,
): Promise<InstanceRow | null> {
  if (!MAIL_RELAY_KEY_SHAPE.test(key)) return null;
  const row = await store.sqlGet<{ instance_id: string }>(
    "select instance_id from mail_relay_keys where key_hash = $1 and status = 'active'",
    [sha256(key)],
  );
  return row ? officeStillServed(store, row.instance_id) : null;
}

/** The UTC day the relay-wide refusal was last logged in this process. */
let totalCapLoggedDay = -1;

/** Count one mail for the office today, unless a cap is reached: "total"
 * when all offices together sent MAIL_RELAY_TOTAL_DAILY_CAP today (nothing
 * is counted then), "office" at the office's own cap. The office's count is
 * one statement, so two calls at its last mail cannot both pass; the total is
 * read before it, so calls in flight together can pass it by a few. Rows of
 * older days stay (nothing in this build deletes) and never count. */
async function takeDailyMail(
  store: Store,
  instanceId: string,
): Promise<"taken" | "total" | "office"> {
  const day = Math.floor(store.now() / DAY_MS);
  const total = await store.sqlGet<{ total: number }>(
    "select coalesce(sum(count), 0)::int as total from mail_relay_days where day = $1",
    [day],
  );
  if ((total?.total ?? 0) >= MAIL_RELAY_TOTAL_DAILY_CAP) {
    if (totalCapLoggedDay !== day) {
      totalCapLoggedDay = day;
      console.error(
        `[mail-relay] relay-wide daily cap reached (${MAIL_RELAY_TOTAL_DAILY_CAP} mails today); refusing until 00:00 UTC`,
      );
    }
    return "total";
  }
  const row = await store.sqlGet<{ count: number }>(
    "insert into mail_relay_days (instance_id, day, count) values ($1, $2, 1) " +
      "on conflict (instance_id, day) do update set count = mail_relay_days.count + 1 " +
      "where mail_relay_days.count < $3 returning count",
    [instanceId, day, MAIL_RELAY_DAILY_CAP],
  );
  return row ? "taken" : "office";
}

/**
 * One relay call, after the route's limiters: the key (an active row whose
 * office is still served, the certificate renew route's test), then the body,
 * then the link or address from the instance hostname, then the daily caps (the
 * relay-wide one, then the office's, counted in mail_relay_days at
 * store.now()'s UTC day), then one send. A refused send still
 * counts against the cap. Logs the instance, the kind, the recipient's
 * domain and the outcome: never the key, the token or the full address.
 */
export async function relayMail(
  store: Store,
  key: string,
  body: unknown,
  send: RelaySender,
): Promise<RelayResult> {
  const office = await officeForKey(store, key);
  if (!office) return { ok: false, reason: "bad_key" };
  const req = checkRelayBody(body);
  if (!req) return { ok: false, reason: "bad_request" };
  const link = relayLinkFor(req, office.name);
  if (link === undefined) {
    console.error(
      `[mail-relay] ${office.id}: the office's hostname is not an office address; nothing sent`,
    );
    return { ok: false, reason: "bad_request" };
  }
  const taken = await takeDailyMail(store, office.id);
  if (taken !== "taken") {
    if (taken === "office")
      console.error(`[mail-relay] ${office.id}: daily cap reached`);
    return { ok: false, reason: "daily_cap" };
  }
  const mail = renderRelayMail(req, link);
  let sent = false;
  try {
    sent = await send(mail);
  } catch {
    sent = false;
  }
  const where = `${office.id} ${req.kind} to ${domainOf(req.to)}`;
  if (!sent) {
    console.error(`[mail-relay] ${where}: send failed`);
    return { ok: false, reason: "send_failed" };
  }
  console.log(`[mail-relay] ${where}: sent`);
  return { ok: true };
}

function auditKey(
  store: Store,
  actor: string,
  instanceId: string,
  action: "mail_relay.key_made" | "mail_relay.key_revoked",
): Promise<unknown> {
  return store.appendAudit({
    actor,
    instance_id: instanceId,
    action,
    target: instanceId,
    outcome: "succeeded",
    detail: null,
  });
}

/**
 * The account owner makes a new key for one of their offices: the one before
 * stops working. not_found when the account does not own the instance.
 * Audits mail_relay.key_made. The key is returned once and never stored.
 */
export async function makeMailRelayKey(
  store: Store,
  accountId: string,
  instanceId: string,
): Promise<MakeKeyResult> {
  return store.tx(async () => {
    const owned = await store.sqlGet<{ instance_id: string }>(
      "select instance_id from name_reservations where account_id = $1 and instance_id = $2",
      [accountId, instanceId],
    );
    if (!owned || !(await store.getInstance(instanceId)))
      return { ok: false, reason: "not_found" } as const;
    const key = await replaceMailRelayKey(store, instanceId);
    await auditKey(
      store,
      `account:${accountId}`,
      instanceId,
      "mail_relay.key_made",
    );
    return { ok: true, key } as const;
  });
}

/** The operator revokes an office's active key (the CLI). Audits
 * mail_relay.key_revoked when a key was revoked. Returns how many keys it
 * revoked (0 or 1). */
export async function revokeMailRelayKeys(
  store: Store,
  instanceId: string,
  by: string,
): Promise<number> {
  return store.tx(async () => {
    const rows = await store.sqlAll<{ id: string }>(
      "update mail_relay_keys set status = 'revoked', revoked_at = $2 " +
        "where instance_id = $1 and status = 'active' returning id",
      [instanceId, store.now()],
    );
    if (rows.length > 0)
      await auditKey(store, by, instanceId, "mail_relay.key_revoked");
    return rows.length;
  });
}

/**
 * Revoke the office's active key and store a new one; returns the raw key.
 * Not a transaction: the caller holds one (store.tx refuses nesting).
 * makeMailRelayKey and issueMailRelayKey both make their key here.
 */
export async function replaceMailRelayKey(
  store: Store,
  instanceId: string,
): Promise<string> {
  const now = store.now();
  await store.sqlRun(
    "update mail_relay_keys set status = 'revoked', revoked_at = $2 " +
      "where instance_id = $1 and status = 'active'",
    [instanceId, now],
  );
  const key = MAIL_RELAY_KEY_PREFIX + randomBytes(32).toString("base64url");
  await store.sqlRun(
    "insert into mail_relay_keys (id, instance_id, key_hash, status, created_at) " +
      "values ($1, $2, $3, 'active', $4)",
    [randomUUID(), instanceId, sha256(key), now],
  );
  return key;
}

/**
 * The provisioner's key for a new box (run_installer, phase ""), in the same
 * transaction as the box's certificate credential. Audits mail_relay.key_made
 * with actor "run-installer". The raw key is returned once and never stored.
 */
export async function issueMailRelayKey(
  store: Store,
  instanceId: string,
): Promise<string> {
  const key = await replaceMailRelayKey(store, instanceId);
  await auditKey(store, "run-installer", instanceId, "mail_relay.key_made");
  return key;
}
