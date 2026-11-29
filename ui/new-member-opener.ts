// Create member on an unknown-email card (task 3be8a01f part 4): App
// provides the opener, which opens Settings -> Members -> New member with
// only the email filled in, and Create then mails that address a sign-in
// link. With no opener the card draws no Create member button.

import { createContext } from "react";

export const NewMemberOpener = createContext<((email: string) => void) | null>(
  null,
);

// Add to member on an unknown-email card (task d65799fb): App provides the
// opener, which opens Settings on that member with the address in their
// sign-in email field, unsaved. With no opener the card draws no picker.
export const MemberEmailOpener = createContext<
  ((userId: string, email: string) => void) | null
>(null);
