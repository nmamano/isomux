// Sign-in links: make, look up, extend, list and take back.
import type {
  UserRole,
  UserRecord,
  InviteWire,
  InviteKind,
} from "../../shared/types.ts";
import {
  addressHash,
  confirmMemberEmail,
  getMemberEmail,
} from "../mail/member-emails.ts";
import {
  companyAccountsUnreadable,
  companyLetsLink,
  companyStanding,
} from "../company-sign-in/accounts.ts";
import {
  codeBindings,
  dropCodeBindings,
  emailCodeOf,
} from "../mail/email-code.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import { lowercaseKey } from "../../shared/identity.ts";
import { getUserById, getUserByName, hasOwner } from "../users.ts";
import { isSessionHashLive } from "./sessions.ts";
import {
  ensureLoaded,
  hashOf,
  INVITE_TTL_MS,
  invites,
  madeByAdminSocket,
  mutate,
  onInviteConsumedHook,
  persistInvites,
  randomToken,
  type RevokeResult,
  safeHashEq,
  type StoredInvite,
} from "./state.ts";

// A sign-in link always targets a member that already exists: accepting it
// never creates a member (members are created by users.create). A mint
// replaces the member's prior outstanding link OF THE SAME KIND, so each
// member has at most one live link per kind (task 3be8a01f): a link asked
// for on the sign-in wall cannot kill the member's New device or owner link.
export interface MintOptions {
  userId: string;
  // Required, so every caller states which of the member's links it replaces.
  kind: InviteKind;
  addressHash?: string;
  createdBy: string | null;
  // StoredInvite.createdById.
  createdById?: string | null;
  // Acceptance window. Server-side only, never taken from a client wire:
  // INVITE_TTL_MS for owner-issued links, SELF_INVITE_TTL_MS for self-invites,
  // 15min for the admin-socket owner-login.
  ttlMs: number;
  // The cookie session of the person who asked, or null when no session
  // asked (the admin socket, the email sign-in wall). Required, so every
  // caller states it. A request can finish after an admin revoke or a member
  // delete ended that session: the mint checks it again inside its mutex
  // section and refuses (CALLER_SIGNED_OUT).
  callerSessionIdHash: string | null;
  // Wall rows only: sha256 of the asking browser's pending cookie. The mint
  // then keeps the row's code binding in memory (codeBindings).
  pendingHash?: string;
}

export interface MintResult {
  ok: true;
  rawToken: string;
  invite: StoredInvite;
}
export interface MintErr {
  ok: false;
  error: string;
  code:
    | "USER_NOT_FOUND"
    | "CALLER_SIGNED_OUT"
    // The maker is no office owner now, and the link is for somebody else.
    | "NOT_AN_OWNER"
    | "COMPANY_ACCOUNT_ONLY"
    | "RECORDS_UNREADABLE";
}

type LinkMaker = Pick<StoredInvite, "createdBy" | "createdById">;
// A link of the admin socket always works (company-sign-in/rules.ts). Any other
// one needs its maker too (makerOpen).
export const letsLink = (
  row: Pick<StoredInvite, "userId" | "kind"> & LinkMaker,
) =>
  companyLetsLink(row.userId ?? null, row.kind, madeByAdminSocket(row)) &&
  makerOpen(row);
// The member who made the link; "gone" when they left the office. Null: the
// office or the admin socket made it, or nobody has the name of a row from
// before createdById, as after a rename.
function makerOf(row: LinkMaker): UserRecord | "gone" | null {
  if (row.createdById) return getUserById(row.createdById) ?? "gone";
  if (row.createdBy === null || madeByAdminSocket(row)) return null;
  return getUserByName(row.createdBy) ?? null;
}
// Whether the maker of a link for somebody else is no office owner now. They
// know its token, so with it they could come in as that person.
function makerIsNoOwner(
  row: LinkMaker & Pick<StoredInvite, "userId">,
): boolean {
  const maker = makerOf(row);
  if (maker === null) return false;
  return (
    maker === "gone" || (maker.id !== row.userId && maker.role !== "owner")
  );
}
// Whether company sign-in lets the maker in now.
function makerLetIn(row: LinkMaker): boolean {
  const maker = makerOf(row);
  if (maker === null) return true;
  return maker !== "gone" && companyStanding(maker.id) === "open";
}
const makerOpen = (row: LinkMaker & Pick<StoredInvite, "userId">) =>
  makerLetIn(row) && !makerIsNoOwner(row);

// Whether this person made the link, for themselves or for somebody else. A row
// from before createdById has only the name.
export function madeBy(
  row: LinkMaker,
  user: { id: string; name?: string },
): boolean {
  if (row.createdById) return row.createdById === user.id;
  if (row.createdBy === null || madeByAdminSocket(row)) return false;
  return (
    user.name !== undefined &&
    lowercaseKey(row.createdBy) === lowercaseKey(user.name)
  );
}

// True when an invite row signs in as `user`. Every such row carries a
// userId: the load binds legacy rows (loadInvitesFromDisk).
function inviteBelongsTo(v: StoredInvite, user: { id: string }): boolean {
  return v.userId === user.id;
}

// Insert a freshly built row, first removing `removeKeys` in the same
// mutation. A persist failure restores the pre-mint state. Caller holds the
// mutex.
export function insertInvite(invite: StoredInvite, removeKeys: string[]): void {
  const removed = removeKeys.map((k) => [k, invites!.get(k)!] as const);
  for (const k of removeKeys) invites!.delete(k);
  invites!.set(invite.tokenHash, invite);
  try {
    persistInvites();
  } catch (err) {
    invites!.delete(invite.tokenHash);
    for (const [k, v] of removed) invites!.set(k, v);
    throw err;
  }
  dropCodeBindings(removeKeys);
}

export async function mintInvite(
  opts: MintOptions,
): Promise<MintResult | MintErr> {
  return mutate(() => {
    ensureLoaded();
    const maker = {
      createdBy: opts.createdBy,
      createdById: opts.createdById ?? undefined,
    };
    // With no session, an agent or an API token of the maker asks.
    if (
      opts.callerSessionIdHash !== null
        ? !isSessionHashLive(opts.callerSessionIdHash)
        : !makerLetIn(maker)
    )
      return {
        ok: false,
        error: "unauthenticated",
        code: "CALLER_SIGNED_OUT",
      };
    // The caller can lose the role while the request runs.
    if (makerIsNoOwner({ userId: opts.userId, ...maker }))
      return {
        ok: false,
        error:
          "Only an office owner can make a sign-in link for somebody else.",
        code: "NOT_AN_OWNER",
      };
    const user = getUserById(opts.userId);
    if (!user)
      return { ok: false, error: "User not found.", code: "USER_NOT_FOUND" };
    // A confirm link is for every member: where it may not sign in, it only
    // confirms, in the member's own browser (peekInvite).
    if (
      opts.kind !== "confirm" &&
      !letsLink({ userId: user.id, kind: opts.kind, ...maker })
    )
      return companyAccountsUnreadable()
        ? {
            ok: false,
            error: "The office cannot read its company sign-in files.",
            code: "RECORDS_UNREADABLE",
          }
        : {
            ok: false,
            error: `${user.name} signs in only with their company account.`,
            code: "COMPANY_ACCOUNT_ONLY",
          };
    const now = Date.now();
    // Expired rows go too (task 1492af52): a replaced link left behind could
    // be extended back to life once the newer one is revoked.
    const prior: string[] = [];
    for (const [k, v] of invites!) {
      if (v.consumed || v.kind !== opts.kind) continue;
      if (inviteBelongsTo(v, user)) prior.push(k);
    }
    const { raw, hash, prefix } = randomToken();
    const invite: StoredInvite = {
      tokenHash: hash,
      tokenPrefix: prefix,
      kind: opts.kind,
      ...(opts.addressHash ? { addressHash: opts.addressHash } : {}),
      userId: user.id,
      username: user.name,
      role: user.role,
      createdBy: opts.createdBy,
      ...(opts.createdById ? { createdById: opts.createdById } : {}),
      createdAt: now,
      expiresAt: now + opts.ttlMs,
      consumed: false,
      consumedAt: null,
      bootstrap: false,
    };
    insertInvite(invite, prior);
    if (opts.pendingHash && opts.kind === "email")
      codeBindings.set(hash, {
        pendingHash: opts.pendingHash,
        codeHash: hashOf(emailCodeOf(raw)),
        wrongTries: 0,
      });
    return { ok: true, rawToken: raw, invite };
  });
}

// Remove every outstanding link of a member and every one that they made.
// users.delete calls it, so a link minted before the delete cannot sign in once
// the record is gone, and users.restore, so none comes back with the record.
export async function revokeInvitesForUser(user: {
  id: string;
  name: string;
}): Promise<number> {
  return mutate(() => removeInvitesOf(user));
}

// The body of revokeInvitesForUser. Caller holds the mutex. A persist
// failure restores the rows and throws. `connected`: the member has a company
// account now. What they made stays, and so does their confirm link, as it only
// confirms, and a link of the admin socket.
function removeInvitesOf(
  user: { id: string; name?: string },
  opts?: { connected: true },
): number {
  ensureLoaded();
  const removed: [string, StoredInvite][] = [];
  for (const [k, v] of invites!) {
    if (v.consumed) continue;
    const goes = opts?.connected
      ? inviteBelongsTo(v, user) &&
        v.kind !== "confirm" &&
        !madeByAdminSocket(v)
      : inviteBelongsTo(v, user) || madeBy(v, user);
    if (goes) removed.push([k, v]);
  }
  if (removed.length === 0) return 0;
  for (const [k] of removed) invites!.delete(k);
  try {
    persistInvites();
  } catch (err) {
    for (const [k, v] of removed) invites!.set(k, v);
    throw err;
  }
  dropCodeBindings(removed.map(([k]) => k));
  return removed.length;
}

// Look up an invite without consuming it. Used by GET /i/<token> so link
// previewers / chat unfurlers / browser prefetch don't burn the one-time
// invite - actual consumption happens on the subsequent POST.
export interface InvitePeek {
  language?: SupportedLanguageCode | null;
  newUser?: true;
  // The link signs in an owner-created member who has never signed in: the
  // accept page asks for their language.
  firstSignIn?: true;
  label?: string;
  needsName: boolean; // true for bootstrap or otherwise null-username invites
  // A confirm row: the page confirms this address. A signed-out browser
  // also signs in as the member; a browser signed in as the member only
  // confirms. `signsIn`: false for a member with a company account.
  confirm?: { address: string; signsIn: boolean };
  username: string | null;
  role: UserRole;
  bootstrap: boolean;
}
export function peekInvite(rawToken: string):
  | InvitePeek
  | {
      error: "not_found" | "consumed" | "expired" | "owner_exists";
      // Any error of a confirm row: its page never says invite.
      confirmLink?: true;
    } {
  ensureLoaded();
  if (!rawToken) return { error: "not_found" };
  const hash = hashOf(rawToken);
  const invite = invites!.get(hash);
  if (!invite) return { error: "not_found" };
  if (!safeHashEq(invite.tokenHash, hash)) return { error: "not_found" };
  // A wall row is never a link: no mail carries its token, and only its
  // code signs in (acceptEmailCode). Live, spent or expired, it reads as a
  // token no row holds.
  if (invite.kind === "email") return { error: "not_found" };
  const confirmFlag =
    invite.kind === "confirm" ? { confirmLink: true as const } : {};
  if (invite.consumed) return { error: "consumed", ...confirmFlag };
  if (invite.expiresAt < Date.now())
    return { error: "expired", ...confirmFlag };
  // Render the same stale-invite error the accept path would. peekInvite
  // doesn't take the mutex; acceptInvite is the authoritative gate. This
  // check is for UX, not safety.
  if (invite.bootstrap && hasOwner()) return { error: "owner_exists" };
  const target = inviteTarget(invite);
  if (target === "gone") return { error: "not_found", ...confirmFlag };
  const confirm = invite.kind === "confirm" ? confirmAddressOf(invite) : null;
  if (invite.kind === "confirm" && !confirm)
    return { error: "not_found", ...confirmFlag };
  // In a browser that is signed in as the member, a confirm link still
  // confirms.
  if (
    !addressStillHeld(invite) ||
    (invite.kind !== "confirm" && !letsLink(invite))
  )
    return { error: "not_found", ...confirmFlag };
  return {
    ...(confirm ? { confirm: { ...confirm, signsIn: letsLink(invite) } } : {}),
    ...(invite.language ? { language: invite.language } : {}),
    ...(invite.newUser ? { newUser: true as const } : {}),
    ...(target?.pendingSignIn ? { firstSignIn: true as const } : {}),
    ...(invite.label ? { label: invite.label } : {}),
    needsName: invite.username === null,
    username: target ? target.name : invite.username,
    role: invite.role,
    bootstrap: invite.bootstrap,
  };
}

// Whether accepting this invite would add a member: a live legacy new-member
// row (the same branch acceptInvite takes). The enterprise seat gate
// (server/enterprise-seats.ts) asks for a seat first only then.
export function inviteCreatesMember(rawToken: string): boolean {
  ensureLoaded();
  if (!rawToken) return false;
  const hash = hashOf(rawToken);
  const invite = invites!.get(hash);
  if (!invite || !safeHashEq(invite.tokenHash, hash)) return false;
  if (invite.consumed || invite.expiresAt < Date.now()) return false;
  return !invite.bootstrap && inviteTarget(invite) === null;
}

// The member an invite row signs in as, by id only. null for the rows that
// create a member at accept (legacy new-member and bootstrap invites). "gone"
// when the row can no longer sign anyone in: its member was deleted.
function inviteTarget(invite: StoredInvite): UserRecord | null | "gone" {
  if (invite.bootstrap || invite.newUser) return null;
  return getUserById(invite.userId) ?? "gone";
}

// The address a confirm row confirms, while the member still holds the
// address it was mailed to; null otherwise.
// A wall link (kind email) still works only while the member holds the
// address it was sent to, and that address is one the wall matches now:
// confirmed, or the member never signed in.
function emailLinkUsable(
  invite: StoredInvite,
  target: UserRecord | null | "gone",
): boolean {
  if (!target || target === "gone" || !confirmAddressOf(invite)) return false;
  const current = getMemberEmail(target.id);
  return !!current && (current.confirmedAt !== null || !!target.pendingSignIn);
}

// A row bound to an address (it carries an address hash) works only while
// its member still holds that address. A row with no hash is bound to none.
function addressStillHeld(invite: StoredInvite): boolean {
  return !invite.addressHash || confirmAddressOf(invite) !== null;
}

function confirmAddressOf(invite: StoredInvite): { address: string } | null {
  if (!invite.userId || !invite.addressHash) return null;
  const current = getMemberEmail(invite.userId);
  if (!current || addressHash(current.email) !== invite.addressHash)
    return null;
  return { address: current.email };
}

// Remove the member's unused rows that carry an address hash, of any kind
// (confirm, email, and an owner link mailed from Create member): a change or
// removal of the member's email kills them. Returns how many went.
export async function revokeAddressBoundInvites(
  userId: string,
): Promise<number> {
  return mutate(() => {
    ensureLoaded();
    const keys: string[] = [];
    for (const [k, v] of invites!)
      if (!v.consumed && v.userId === userId && v.addressHash) keys.push(k);
    if (keys.length > 0) removeInvites(keys);
    return keys.length;
  });
}

// POST /auth/accept on a confirm row in a browser signed in as its member
// (task 3be8a01f): makes no session. Confirms the member's address when
// sessionUserId is that member and the member still holds the address the
// link went to. A signed-out browser takes acceptInvite instead.
export type ConfirmEmailResult =
  | { ok: true; userId: string }
  | {
      ok: false;
      error:
        | "not_found"
        | "consumed"
        | "expired"
        | "not_signed_in"
        | "wrong_member"
        | "address_changed";
    };
export async function confirmEmailInvite(
  rawToken: string,
  sessionUserId: string | null,
): Promise<ConfirmEmailResult> {
  return mutate((): ConfirmEmailResult => {
    ensureLoaded();
    if (!rawToken) return { ok: false, error: "not_found" };
    const hash = hashOf(rawToken);
    const invite = invites!.get(hash);
    if (
      !invite ||
      !safeHashEq(invite.tokenHash, hash) ||
      invite.kind !== "confirm" ||
      !invite.userId ||
      !invite.addressHash
    )
      return { ok: false, error: "not_found" };
    if (invite.consumed) return { ok: false, error: "consumed" };
    if (invite.expiresAt < Date.now()) return { ok: false, error: "expired" };
    if (!getUserById(invite.userId)) return { ok: false, error: "not_found" };
    if (!sessionUserId) return { ok: false, error: "not_signed_in" };
    if (sessionUserId !== invite.userId)
      return { ok: false, error: "wrong_member" };
    if (!confirmAddressOf(invite))
      return { ok: false, error: "address_changed" };
    // Spend the link first (fail closed), then confirm; a failed confirm
    // gives the link back.
    const now = Date.now();
    invite.consumed = true;
    invite.consumedAt = now;
    try {
      persistInvites();
    } catch (err) {
      invite.consumed = false;
      invite.consumedAt = null;
      throw err;
    }
    let confirmed = false;
    try {
      confirmed = confirmMemberEmail(invite.userId, invite.addressHash);
    } finally {
      if (!confirmed) {
        invite.consumed = false;
        invite.consumedAt = null;
        persistInvites();
      }
    }
    if (!confirmed) return { ok: false, error: "address_changed" };
    try {
      onInviteConsumedHook();
    } catch (err) {
      console.error("[auth] onInviteConsumedHook threw:", err);
    }
    return { ok: true, userId: invite.userId };
  });
}

// Find at most two matching rows; if more than one matches the same display
// prefix we refuse to revoke either, so an extremely unlikely 8-char prefix
// collision can't silently target the wrong record. The owner UI surfaces
// the ambiguous outcome so they can copy a longer identifier (not yet
// exposed in V1; for now they'd see "ambiguous" and need to mint a new one
// or wait for natural expiry).
export async function revokeInviteByPrefix(
  prefix: string,
): Promise<RevokeResult> {
  return mutate(() => {
    ensureLoaded();
    const matches: string[] = [];
    for (const [k, v] of invites!) {
      if (v.tokenPrefix === prefix) matches.push(k);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return "not_found";
    if (matches.length > 1) return "ambiguous";
    const k = matches[0];
    removeInvites([k, ...olderUnconsumedKeys(invites!.get(k)!)]);
    return "ok";
  });
}

// Why an owner cannot extend a link (task 1492af52), or null when they can.
// "replaced": a newer link of the same member and kind exists, which only a
// file written before mints dropped expired rows can hold. "not_extendable":
// the row is not of kind owner (task 3be8a01f: only an owner's link is
// renewable, so a new kind never becomes renewable by accident), is consumed,
// a bootstrap or legacy new-member row, or its member is gone, or it was
// issued for less than INVITE_TTL_MS, or its maker is no office owner now
// (they know its token). A short window is deliberate (the
// admin socket's 15min owner login) and must not grow to 3 days; an extend
// only lengthens the window, so an extended link stays extendable. Live or
// expired does not matter.
function extendRefusal(v: StoredInvite): "replaced" | "not_extendable" | null {
  if (v.kind !== "owner") return "not_extendable";
  if (v.consumed || v.bootstrap || v.newUser) return "not_extendable";
  if (v.expiresAt - v.createdAt < INVITE_TTL_MS) return "not_extendable";
  if (!getUserById(v.userId)) return "not_extendable";
  if (makerIsNoOwner(v)) return "not_extendable";
  // Extending would bring back a link that no longer works.
  if (!addressStillHeld(v)) return "not_extendable";
  for (const other of invites!.values())
    if (
      other !== v &&
      other.userId === v.userId &&
      other.kind === v.kind &&
      other.createdAt > v.createdAt
    )
      return "replaced";
  return null;
}

// Keys of the member's unconsumed rows of the same kind made before `row`.
// Only a file written before task 1492af52 holds such rows; a revoke drops
// them with the newer link, so the older one does not become the member's
// newest link of that kind.
function olderUnconsumedKeys(row: StoredInvite): string[] {
  const keys: string[] = [];
  for (const [k, v] of invites!)
    if (
      v !== row &&
      !v.consumed &&
      v.userId === row.userId &&
      v.kind === row.kind &&
      v.createdAt < row.createdAt
    )
      keys.push(k);
  return keys;
}

// Remove `keys` in one mutation; a persist failure puts them back. Caller
// holds the mutex.
function removeInvites(keys: string[]): void {
  const removed = keys.map((k) => [k, invites!.get(k)!] as const);
  for (const k of keys) invites!.delete(k);
  try {
    persistInvites();
  } catch (err) {
    for (const [k, v] of removed) invites!.set(k, v);
    throw err;
  }
  dropCodeBindings(keys);
}

// The owner-list wire of a row: marked expired, and extendable when an owner
// can give it another INVITE_TTL_MS.
export function ownerInviteWire(v: StoredInvite, now = Date.now()): InviteWire {
  return {
    ...toInviteWire(v),
    ...(v.expiresAt < now ? { expired: true as const } : {}),
    ...(extendRefusal(v) === null ? { extendable: true as const } : {}),
  };
}

// Result of extendInvite (task 1492af52).
export type ExtendResult =
  | { ok: true; invite: StoredInvite }
  | {
      ok: false;
      // "forbidden": the caller is no office owner now.
      error:
        "forbidden" | "not_found" | "ambiguous" | "replaced" | "not_extendable";
    };

// Give an owner-made sign-in link another INVITE_TTL_MS from now, live or
// expired. The token and its URL stay the same. A live link never gets
// shorter.
export async function extendInvite(
  prefix: string,
  // The owner who extends it.
  by?: { id: string; name: string },
): Promise<ExtendResult> {
  return mutate((): ExtendResult => {
    ensureLoaded();
    // Else the link becomes theirs, and dies.
    if (by && getUserById(by.id)?.role !== "owner")
      return { ok: false, error: "forbidden" };
    const matches: StoredInvite[] = [];
    for (const v of invites!.values()) {
      if (v.tokenPrefix === prefix) matches.push(v);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return { ok: false, error: "not_found" };
    if (matches.length > 1) return { ok: false, error: "ambiguous" };
    const row = matches[0];
    const refusal = extendRefusal(row);
    if (refusal) return { ok: false, error: refusal };
    const prev = { ...row };
    row.expiresAt = Math.max(prev.expiresAt, Date.now() + INVITE_TTL_MS);
    // The link becomes theirs: a link works only while its maker is an owner
    // who is not paused (makerOpen). One of the admin socket always works, and
    // stays so.
    if (by && row.createdBy !== null && !madeByAdminSocket(row))
      Object.assign(row, { createdBy: by.name, createdById: by.id });
    try {
      persistInvites();
    } catch (err) {
      invites!.set(row.tokenHash, prev);
      throw err;
    }
    return { ok: true, invite: { ...row } };
  });
}

// The expired link a guest holds, when an owner can still extend it: what
// the expired-link page needs to offer the renewal request. null otherwise.
export interface InviteRenewal {
  tokenPrefix: string;
  userId: string;
  memberName: string;
  // The display name that made the link (StoredInvite.createdBy).
  createdBy: string | null;
}
export function expiredInviteRenewal(rawToken: string): InviteRenewal | null {
  ensureLoaded();
  if (!rawToken) return null;
  const hash = hashOf(rawToken);
  const row = invites!.get(hash);
  if (!row || !safeHashEq(row.tokenHash, hash)) return null;
  return renewalOf(row);
}

function renewalOf(row: StoredInvite): InviteRenewal | null {
  if (row.expiresAt >= Date.now() || extendRefusal(row)) return null;
  const member = getUserById(row.userId);
  if (!member) return null;
  return {
    tokenPrefix: row.tokenPrefix,
    userId: member.id,
    memberName: member.name,
    createdBy: row.createdBy,
  };
}

// Whether the link with this display prefix is still an expired link an
// owner can extend: an open renewal page for it stays open only then.
export function inviteRenewableByPrefix(prefix: string): boolean {
  ensureLoaded();
  let found: StoredInvite | null = null;
  for (const v of invites!.values()) {
    if (v.tokenPrefix !== prefix) continue;
    if (found) return false;
    found = v;
  }
  return !!found && renewalOf(found) !== null;
}

// Pure shape helper: StoredInvite → the InviteWire the owner/member UIs render.
// Exported so the isomux-office.ts invites seam builds the mint-response wire
// from ONE source of truth (the same helper listInvites/listInvitesForUser
// use) instead of duplicating the field list. Read-only - never widens mutation.
export function toInviteWire(v: StoredInvite): InviteWire {
  return {
    tokenPrefix: v.tokenPrefix,
    kind: v.kind,
    // Current name for id-bound rows, so a rename shows in the list at once.
    username: (v.userId && getUserById(v.userId)?.name) || v.username,
    ...(v.label ? { label: v.label } : {}),
    role: v.role,
    createdBy: v.createdBy,
    createdAt: v.createdAt,
    expiresAt: v.expiresAt,
    ...(v.bootstrap ? { bootstrap: true as const } : {}),
    ...(v.allowedRooms?.length ? { allowedRooms: [...v.allowedRooms] } : {}),
  };
}

// Whether an office owner sees the link: unused, and live or expired but
// still extendable (task 1492af52). The one row set of the owners' list, an
// agent's read of a member's links and the sign-in-link steps (task
// 8852553c).
function ownerSees(v: StoredInvite, now: number): boolean {
  if (v.consumed) return false;
  return v.expiresAt >= now || extendRefusal(v) === null;
}

export function listInvites(): InviteWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: InviteWire[] = [];
  for (const v of invites!.values())
    if (ownerSees(v, now)) result.push(ownerInviteWire(v, now));
  return result.sort((a, b) => b.createdAt - a.createdAt);
}

// A member's links an office owner sees (task 8852553c): unused, and live
// or expired but still extendable. The one row set of the agent read route,
// the sign-in-link-extend step and the sign-in-links-revoke step.
export function listOwnerInvitesForUserId(userId: string): InviteWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: InviteWire[] = [];
  for (const v of invites!.values())
    if (inviteBelongsTo(v, { id: userId }) && ownerSees(v, now))
      result.push(ownerInviteWire(v, now));
  return result.sort((a, b) => b.createdAt - a.createdAt);
}

// Self-scoped invite list for the member UI: the member's own outstanding
// links, by id.
export function listInvitesForUser(user: {
  id: string;
  name: string;
}): InviteWire[] {
  ensureLoaded();
  const now = Date.now();
  const result: InviteWire[] = [];
  for (const v of invites!.values()) {
    if (v.consumed) continue;
    if (v.expiresAt < now) continue;
    if (!inviteBelongsTo(v, user)) continue;
    result.push(toInviteWire(v));
  }
  return result.sort((a, b) => b.createdAt - a.createdAt);
}

// Scoped revoke: atomic find-check-delete inside one mutate() for the
// member self-revoke path. The non-scoped revokeInviteByPrefix would
// require a separate authorization read first, splitting the auth
// invariant across the mutex boundary; doing it all in one mutate keeps
// the check and the mutation atomic. Ambiguity is detected at the
// prefix level (so an astronomically unlikely collision between two
// outstanding invites refuses regardless of caller scope); a unique
// prefix that doesn't belong to the caller returns "not_found" so we
// don't reveal that another user holds that prefix.
export async function revokeOutstandingInviteByPrefixForUser(
  prefix: string,
  user: { id: string; name: string },
): Promise<RevokeResult> {
  return mutate(() => {
    ensureLoaded();
    const now = Date.now();
    const matches: string[] = [];
    for (const [k, v] of invites!) {
      if (v.tokenPrefix !== prefix) continue;
      // An expired link an owner can still extend is the member's to take
      // back too (task 8852553c).
      if (!ownerSees(v, now)) continue;
      matches.push(k);
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return "not_found";
    if (matches.length > 1) return "ambiguous";
    const k = matches[0];
    const row = invites!.get(k)!;
    if (!inviteBelongsTo(row, user)) return "not_found";
    removeInvites([k, ...olderUnconsumedKeys(row)]);
    return "ok";
  });
}

// In a list, not at the declaration: the word is part of the text that the
// models' fingerprints cover (formal/sources.ts).
export { removeInvitesOf, inviteTarget, emailLinkUsable, addressStillHeld };
