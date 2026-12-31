// Company sign-in (task ab6183d8, internal-docs/company-sign-in-design.md):
// members sign in with their company account over OpenID Connect.

import type { MemberPack } from "../pack-fit.ts";

// Why the provider or its answer was refused. The provider's own text goes to
// owners only: a test result, the settings page, the list of paused members
// and the audit log.
export type CompanySignInReason =
  // The issuer, or an address its document names, does not answer.
  | "unreachable"
  // The issuer's document names another issuer, or an address with no TLS.
  | "bad_issuer"
  // The client ID or the client secret is wrong or expired.
  | "bad_client"
  // The provider refused the person (access_denied).
  | "not_assigned"
  | "no_refresh_token"
  | "refresh_failed"
  // The refresh named other groups than the sign-in, or none.
  | "groups_differ"
  // Entra sent its marker in place of the groups.
  | "too_many_groups"
  // Google: the account is not in the company's domain.
  | "wrong_domain"
  // The ID token failed a check (signature, issuer, audience, nonce, times).
  | "bad_token"
  // Any other error of the provider.
  | "provider_error";

// Why the office cannot check a member.
export type CompanyCheckFailure =
  | CompanySignInReason
  // The answer names another account.
  | "other_account"
  // The switch is on, and the client secret or the Public URL is gone.
  | "no_provider"
  // The refresh token is of an earlier client: only a new sign-in helps.
  | "earlier_client";

export interface CompanyProviderWire {
  issuer: string;
  clientId: string;
  secretSet: boolean;
  // The company's Google Workspace domain; null for other issuers.
  domain: string | null;
  // The claim that holds the groups.
  groupsClaim: string;
  // The day on which the client secret ends, "YYYY-MM-DD", as the owner entered
  // it. Null: none, and always for Google.
  secretEndsOn: string | null;
}

export type CompanySignInBlockerWire =
  | "public_url_needed"
  | "provider_needed"
  // No passed test of exactly the draft's values; or it passed with too many
  // groups to name, and the owner chose groups since.
  | "test_needed"
  // Nobody chose yet who may come in.
  | "groups_needed";

// The last test the calling browser session ran, only while the office has
// exactly the values it tested.
export type CompanySignInTestWire =
  | {
      ok: true;
      at: number;
      name: string | null;
      email: string | null;
      emailVerified: boolean;
      // As a check sees them. "too-many": Entra sent its marker.
      groups: string[] | "too-many";
      // What the groups that are saved now make of this person; null while
      // nobody chose them.
      entry: "owner" | "member" | "not_in_group" | "too_many_groups" | null;
      // The tested account is connected to the caller.
      connected: boolean;
      // "Connect this account to me": the id for companyAccount.confirm, or
      // null once it is used or 10 minutes old.
      offer: string | null;
    }
  | {
      ok: false;
      at: number;
      reason: CompanySignInReason;
      // The provider's error text, plain, at most 300 characters.
      detail: string | null;
    };

// Which file the office cannot read (or misses): who has which account and who
// is paused, or the provider's values. The detail `damaged` of the 503
// "records_unreadable" that GET /api/company-sign-in answers then.
export interface CompanyDamageWire {
  records: boolean;
  settings: boolean;
}

// POST /api/company-sign-in/start-empty: exactly what the page said is lost,
// at least one. The answer is the 409 "changed" when it is not that any more.
export interface CompanyStartEmptyReq {
  records?: true;
  settings?: true;
}

// What a member who is signed in must do about company sign-in. `at`: when they
// are paused, unless they do it.
export type CompanyNoticeWire =
  // The provider ends their sign-in within 30 days, or it is of an earlier
  // client of the same provider.
  | { kind: "sign-in-again"; at: number }
  // Their account is of an earlier provider.
  | { kind: "connect-again"; at: number }
  // An owner who connected the account of a test: its client is not live yet.
  | { kind: "take-new-values"; at: number }
  // To an owner whose session came from the admin socket: nobody else gets in.
  | { kind: "records-damaged" };

// Who may come in with a company account, and what a new member gets. The groups
// are of the draft, or of the live provider without one, and of its groups
// claim; autoMembers and newMembers are of the office, and always live.
export interface CompanyAccessWire {
  // Of all these values. A save sends it back.
  version: string;
  // False: the owner did not choose the groups yet.
  chosen: boolean;
  // Null: everyone the provider lets in.
  allowedGroups: string[] | null;
  // Null: owners are managed in the office.
  ownersGroup: string | null;
  // The first sign-in makes the member.
  autoMembers: boolean;
  // `pack` null: full access.
  newMembers: { rooms: string[]; pack: MemberPack | null };
}

// PUT /api/company-sign-in/access. 409 "changed": the version is not the one of
// now. 409 "changes_access": the detail `changes` says what it does to the
// members, and the request must bring it back in `confirm`.
export type CompanyAccessReq = Omit<CompanyAccessWire, "chosen"> & {
  confirm?: CompanyAccessChangeWire;
};

// How many connected members a change concerns, within 15 minutes.
export interface CompanyAccessChangeWire {
  // They lose the office.
  refused: number;
  // They are owners and become members.
  owners: number;
  // They become owners.
  newOwners: number;
  // The office does not know their groups, and the change can cost them access.
  unknown: number;
  // What happens to the caller; null: nothing.
  you: "out" | "member" | "unknown" | null;
}

// GET /api/company-sign-in
export interface CompanySignInWire {
  enabled: boolean;
  // On, with a provider and a configured Public URL: the wall shows the link.
  live: boolean;
  // The address IT registers at the provider; null with no Public URL.
  redirectUri: string | null;
  // What sign-ins use now, and the saved values that are not live yet.
  provider: CompanyProviderWire | null;
  draft: CompanyProviderWire | null;
  // What stops the draft (or the live provider) from going live now.
  blockers: CompanySignInBlockerWire[];
  test: CompanySignInTestWire | null;
  access: CompanyAccessWire;
  // "Only company accounts": no sign-in link and no email code for a member
  // without the mark. Off whenever `enabled` is false.
  onlyCompany: boolean;
  // The open members with no company account and no mark. The switch goes on only
  // when there are none; after that they sign in at the provider, or get the mark.
  withoutAccount: CompanyMemberWire[];
  // The members with the mark "Signs in without a company account".
  marked: (CompanyMemberWire & {
    // The mark covers a refusal, which is back when an owner takes it away.
    refused: boolean;
  })[];
  // The name of the owner who is out of the owners group and stays one, because
  // no other owner can come in.
  keptOwner: string | null;
  // The office can be part of an Enterprise Contract, and its setting is off.
  enterpriseHint: boolean;
  onHold: CompanyOnHoldWire;
  failing: CompanyFailingWire | null;
}

export interface CompanyMemberWire {
  username: string;
  owner: boolean;
}

// PUT /api/company-sign-in/only-company. 409 "not_on": company sign-in is off.
// 409 "members_without_account": the detail `members` names them.
export interface CompanyOnlyCompanyReq {
  on: boolean;
}

// The members who are on hold while the switch is on; while it is off, who
// would be if it went on now.
export interface CompanyOnHoldWire {
  members: number;
  // Of these, the ones whom no check can help: the office has no refresh token
  // of theirs for this client, so they sign in again.
  signInAgain: number;
  // Whether the caller is one of them, and what ends it.
  you: "check" | "sign-in" | null;
}

// The members whom the office cannot check now, and who are not refused.
export interface CompanyFailingWire {
  // The gravest one, with its text of the provider.
  reason: CompanyCheckFailure;
  detail: string | null;
  members: number;
  since: number;
  // When the next of them is paused; null when all of them are.
  pausesAt: number | null;
}

// GET /api/company-sign-in/waiting: the people whom the provider and the groups
// let in, and whom an owner must look at first. The newest try first. Empty
// while company sign-in is off.
export interface CompanyWaitingRes {
  people: CompanyWaitingPersonWire[];
  // More people came than the list can hold.
  more: boolean;
}
export type CompanyWaitingWhy =
  // Nobody is like them: new people do not become members by themselves, or the
  // office can make no name of theirs.
  | "new"
  // `member` has that name, or that address.
  | "same-name"
  | "same-email"
  // An owner removed the member who had this account: `member` is that one, for
  // the 30 days. After them it is a member of now who is like them, or null.
  | "removed";
export interface CompanyWaitingPersonWire {
  id: string;
  // As the provider names them.
  name: string | null;
  email: string | null;
  groups: string[] | "too-many";
  // Their last try.
  at: number;
  why: CompanyWaitingWhy;
  member: string | null;
  // Whether the account can go to `member`, or bring `member` back.
  connect: boolean;
  restore: boolean;
  // The name for a new member; empty when there is none or it is taken.
  newName: string;
}
// POST /api/company-sign-in/waiting/:id. `why` and `member` as the page showed
// them: 409 "changed" when they are others now. Answers the list after it.
export type CompanyWaitingReq = Pick<
  CompanyWaitingPersonWire,
  "why" | "member"
> &
  ({ do: "connect" | "restore" | "dismiss" } | { do: "create"; name: string });

export type CompanyPauseCause =
  // The provider refused the member, or their groups do not let them in.
  | "provider"
  | "groups"
  // On hold: no good answer for 24 hours, or no refresh token of theirs.
  | "not_checked"
  | "sign_in_again";

// GET /api/company-sign-in/paused: the members who are paused now, the refused
// ones first.
export interface CompanyPausedRes {
  members: CompanyPausedMemberWire[];
}
export interface CompanyPausedMemberWire {
  username: string;
  owner: boolean;
  // Refused: Remove member is offered. False: on hold.
  refused: boolean;
  since: number | null;
  cause: CompanyPauseCause;
  detail: string | null;
  // What is on, and is off (schedules, webhooks) or waits until the pause ends.
  waits: { schedules: number; webhooks: number; scheduledMessages: number };
}

// PUT /api/company-sign-in: saves the draft. A request without a secret keeps
// the stored one, only while the issuer and the client ID stay the same.
export interface CompanySignInReq {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  domain?: string | null;
  groupsClaim?: string;
  // Absent: a kept secret keeps its day, and a new one has none.
  secretEndsOn?: string | null;
}
// The same route: drops the draft, and the live values stay.
export interface CompanySignInDropDraftReq {
  draft: null;
}

// PUT /api/company-sign-in/enabled: true makes the tested draft live. 409
// "changes_access" as for the access, only for what the office knows.
export interface CompanySignInEnabledReq {
  enabled: boolean;
  confirm?: CompanyAccessChangeWire;
}

// POST /api/company-sign-in/test and
// POST /api/users/:username/company-account/connect: the browser opens `url`.
export interface CompanySignInStartRes {
  url: string;
}

// GET /api/users/:username/company-account
export interface CompanyAccountRes {
  // Company sign-in is on: a member can connect an account.
  available: boolean;
  connected: boolean;
  email: string | null;
  connectedAt: number | null;
  // The account is of an earlier provider: the member connects the new one.
  earlier: boolean;
  // The account that waits for the click, only in the session that brought it
  // and for 10 minutes.
  offered: {
    id: string;
    name: string | null;
    email: string | null;
    // The member is an owner, and the owners group makes them a member within 15
    // minutes of the click.
    losesOwner: boolean;
  } | null;
  // The mark "Signs in without a company account"; null: none. `refused`: it
  // covers a refusal, which is back when an owner takes the mark away.
  marked: { refused: boolean } | null;
  // A refusal of the provider or the groups pauses the member now. False with
  // the mark, which covers it.
  refused: boolean;
  // No sign-in link and no email code signs the member in now.
  linksOff: boolean;
  // "Only company accounts" is on: without the mark, linksOff would be true.
  onlyCompany: boolean;
  // The owners group decides the role: PATCH /api/users/:username answers a
  // change of it with 409 "role_by_group".
  roleByGroup: boolean;
}

// POST /api/users/:username/company-account/confirm: `offered.id`, so the
// click connects the account that the page showed.
export interface CompanyAccountConfirmReq {
  offer: string;
}
