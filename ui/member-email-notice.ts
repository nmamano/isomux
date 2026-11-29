// A one-shot hand-off from the New member form to the new member's email
// section (task 3be8a01f part 3): the member was created, but the email the
// owner typed was not saved. The section opens with that address in its
// field and the reason under it. Or, from an unknown-email card, the line
// that says whether the sign-in mail went.

// "unsaved": the email was not saved; the field opens with `email` and the
// reason. "notMailed" (part 4, Create member from an unknown-email card):
// the email was saved but the sign-in mail was not sent; the reason points
// to the member's sign-in link button. "mailed" (task bf9d3b4c): the sign-in
// mail went out; `text` names the address the server mailed.
export type MemberEmailNotice =
  | { kind: "unsaved"; email: string; error: string }
  | { kind: "notMailed"; error: string }
  | { kind: "mailed"; text: string };

const notices = new Map<string, MemberEmailNotice>();

export function setMemberEmailNotice(
  username: string,
  notice: MemberEmailNotice,
): void {
  notices.set(username, notice);
}

// The notice for this member, once.
export function takeMemberEmailNotice(
  username: string,
): MemberEmailNotice | null {
  const notice = notices.get(username) ?? null;
  notices.delete(username);
  return notice;
}
