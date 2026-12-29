// The deferred job behind the wall's email field (task 3be8a01f part 3):
// live check again, match, office day cap, mint an `email` row, send. Runs
// from the queue after the answer (email-sign-in-queue.ts).
//
// The wall matches a confirmed address of any member, and an unconfirmed
// address of a member who never signed in. An address no member holds goes
// to the owners' card (unknown-email.ts); anything else is dropped quietly.

import type { AskStore } from "../asks.ts";
import type { UserRecord } from "../../shared/types.ts";
import { mintInvite } from "../auth.ts";
import { companyAllows } from "../company-sign-in/accounts.ts";
import { emailCodeOf } from "./email-code.ts";
import { getUserById, listUsers } from "../users.ts";
import {
  addressHash,
  findMemberByEmail,
  getMemberEmail,
} from "./member-emails.ts";
import { sendMail } from "./mail-send.ts";
import { emailSignInLive } from "./email-sign-in-settings.ts";
import { officeDayCap, takeOfficeDayMail } from "./email-sign-in-limits.ts";
import { MAIL_OFFICE } from "./mail-failure-page.ts";
import { noteUnknownEmail } from "./unknown-email.ts";

export const EMAIL_LINK_TTL_MS = 15 * 60 * 1000;

const FALLBACK_OFFICE_NAME = "Isomux";
const CAP_PAGE_KEY = "mail:email-cap";

// The wall matches this member's address now. A member with a company account
// signs in only with it.
export function matchable(user: UserRecord): boolean {
  const e = getMemberEmail(user.id);
  return (
    !!e &&
    (e.confirmedAt !== null || !!user.pendingSignIn) &&
    companyAllows(user.id, "email-code")
  );
}

// Members whose address the wall can match.
export function matchableMemberCount(): number {
  return listUsers().filter(matchable).length;
}

export async function runEmailSignInJob(
  email: string,
  officeName: string | null,
  // sha256 of the asking browser's pending cookie (task f483767d): the
  // mail's code works only there. Required, so no caller mints a mail whose
  // code never works.
  pendingHash: string,
  // From the queue: false once the server stopped. Required, so no caller
  // can leave it out. No await runs between this check and the mint.
  stillCurrent: () => boolean,
): Promise<void> {
  if (!stillCurrent() || !emailSignInLive()) return;
  const userId = findMemberByEmail(email);
  // No member holds the address, confirmed or not: the owners' card (part 4).
  if (userId === null) {
    noteUnknownEmail(email, stillCurrent);
    return;
  }
  const member = getUserById(userId);
  if (!member || !matchable(member)) return;
  const taken = takeOfficeDayMail(matchableMemberCount());
  if (!taken.ok) {
    if (taken.firstToday)
      emailSignInCapReached(officeDayCap(matchableMemberCount()));
    return;
  }
  const minted = await mintInvite({
    userId: member.id,
    kind: "email",
    createdBy: null,
    ttlMs: EMAIL_LINK_TTL_MS,
    addressHash: addressHash(email),
    // The sign-in wall: nobody is signed in.
    callerSessionIdHash: null,
    pendingHash,
  });
  if (!minted.ok || !stillCurrent()) return;
  onEmailLinkMinted();
  // A failed send counts in the mail failure streak (mail-send.ts).
  await sendMail("signIn", email, {
    memberName: member.name,
    officeName: officeName || FALLBACK_OFFICE_NAME,
    token: minted.rawToken,
    code: emailCodeOf(minted.rawToken),
    language: member.language,
  });
}

// The owners' page when the office day cap is reached (once a day). Never
// throws: the job that reached the cap must not fail on it.
export function openEmailCapPage(
  store: AskStore | undefined,
  cap: number,
): void {
  if (!store) return;
  const prompt =
    `Email sign-in reached its daily limit\n\n` +
    `The office sent ${cap} sign-in emails in the last 24 hours and sends no more for now. ` +
    `Members can still sign in with sign-in links.`;
  for (const owner of listUsers().filter((u) => u.role === "owner")) {
    try {
      const source = {
        kind: "office" as const,
        feature: MAIL_OFFICE.feature,
        memberUserId: owner.id,
      };
      if (store.openPaged(source, CAP_PAGE_KEY)) continue;
      const made = store.create({
        agentId: "",
        memberUserId: owner.id,
        office: { ...MAIL_OFFICE },
        prompt,
        priority: "P1",
        page: { recipients: [owner.id], key: CAP_PAGE_KEY },
      });
      if (!made.ok)
        console.error(
          `[mail] email sign-in limit page not opened: ${made.code}`,
        );
    } catch {
      console.error("[mail] email sign-in limit page could not be opened");
    }
  }
}

let onCap: (cap: number) => void = () => {};
export function setOnEmailSignInCap(cb: (cap: number) => void): void {
  onCap = cb;
}
export function emailSignInCapReached(cap: number): void {
  try {
    onCap(cap);
  } catch {
    console.error("[mail] email sign-in limit hook threw");
  }
}

// The owners' invites lists changed (a wall link was minted).
let onMinted: () => void = () => {};
export function setOnEmailLinkMinted(cb: () => void): void {
  onMinted = cb;
}
function onEmailLinkMinted(): void {
  try {
    onMinted();
  } catch {
    console.error("[mail] email link hook threw");
  }
}
