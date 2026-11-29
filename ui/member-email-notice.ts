// A one-shot hand-off to a member's email section: from the New member form
// when the member was created but the email the owner typed was not saved
// (task 3be8a01f part 3), and from Add to member on an unknown-email card
// (task d65799fb). The section opens with that address in its field, unsaved,
// and the reason under it when there is one.

export type MemberEmailNotice = { email: string; error?: string };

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
