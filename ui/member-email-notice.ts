// A one-shot hand-off from the New member form to the new member's email
// section (task 3be8a01f part 3): the member was created, but the email the
// owner typed was not saved. The section opens with that address in its
// field and the reason under it.

export interface MemberEmailNotice {
  email: string;
  error: string;
}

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
