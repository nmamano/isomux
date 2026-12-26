// The member that a first sign-in makes: who becomes one, their name, and what
// they get. rules.ts says when, and add-member.ts gives them the account in the
// same step.

import {
  confirmMemberEmail,
  addressHash,
  setMemberEmail,
} from "../mail/member-emails.ts";
import { normalizeEmail } from "../../shared/member-email.ts";
import { createMember, isValidMemberName } from "../users.ts";
import type { CompanyIdentity } from "./provider.ts";
import { decideNewcomer, type CompanyRules, type Who } from "./rules.ts";
import { loadCompanySignIn } from "./settings.ts";

const MAX_NAME = 64;

// The name in the office: of the `name` claim, else of the email before the @.
// Null when neither leaves a name that a member can have. Also what whoHolds
// compares for the same name.
export function memberNameOf({ name, email }: CompanyIdentity): string | null {
  return usable(name) ?? usable(email?.replace(/@[^@]*$/, ""));
}
function usable(raw: string | null | undefined): string | null {
  const text = (raw ?? "").normalize("NFC").replaceAll("\u2019", "'");
  // A member name has no combining marks, and without its vowel signs a name
  // is another one.
  if (/\p{M}/u.test(text)) return null;
  let name = text
    .replace(/[^\p{L}\p{N}._'-]+/gu, " ")
    .trim()
    .slice(0, MAX_NAME);
  // The cut went through a letter of two units.
  if (!name.isWellFormed()) name = name.slice(0, -1);
  name = name.trimEnd();
  return /[\p{L}\p{N}]/u.test(name) && isValidMemberName(name) ? name : null;
}

// Nobody holds the account. Asked before the seat, and again in the step that
// makes the member. A person without a name is one for the owners.
export function newcomer({
  identity,
  who,
  rules,
}: {
  identity: CompanyIdentity;
  who: Who;
  rules: CompanyRules;
}): { do: "make"; name: string } | { do: "ask-owners" } {
  const name = memberNameOf(identity);
  return name !== null && decideNewcomer({ who, rules }) === "make"
    ? { do: "make", name }
    : { do: "ask-owners" };
}

interface Office {
  // The open rooms.
  rooms(): string[];
  // Tells the open pages who the members are.
  membersChanged(): void;
}
let office: Office | null = null;
// office-users-routes.ts gives the office's.
export function setNewMemberOffice(next: Office): void {
  office = next;
}

// Writes the member's record and returns their id: a member, never an owner,
// with what the owners chose for new members. A person of the owners group gets
// no rooms, and hears of every room, as a new owner does; group-roles.ts then
// gives the role and drops the access level, so a stop between the two never
// leaves a member with full access. Caller holds the auth mutex.
export function makeCompanyMember(
  name: string,
  inOwnersGroup: boolean,
): string {
  const settings = loadCompanySignIn();
  if (settings === "unreadable" || !office) throw new Error("not ready");
  const open = office.rooms();
  const { rooms, pack } = settings.newMembers;
  const made = createMember(name, {
    role: "member",
    allowedRooms: inOwnersGroup ? [] : open.filter((id) => rooms.includes(id)),
    ...(inOwnersGroup ? { notifRooms: open } : {}),
    ...(pack ? { pack } : {}),
  });
  if (!made.ok) throw new Error(made.code);
  return made.user.id;
}

// Once the account is saved: the address that the provider verified is the
// member's sign-in address, which finds them again at another provider. An
// address that another member has stays theirs. Never throws.
export function keepVerifiedAddress(
  userId: string,
  { email, emailVerified }: CompanyIdentity,
): void {
  const address = emailVerified && email ? normalizeEmail(email) : null;
  if (!address) return;
  try {
    // Refused when another member has it, and then there is none to confirm.
    setMemberEmail(userId, address);
    confirmMemberEmail(userId, addressHash(address));
  } catch {
    console.error("[company-sign-in] a new member's address was not saved");
  }
}

// After the step, as after users.create. Never throws.
export function tellNewMember(): void {
  try {
    office?.membersChanged();
  } catch (err) {
    console.error("[company-sign-in] what follows a new member failed:", err);
  }
}
