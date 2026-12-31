// Company sign-in (task ab6183d8), for the server and the settings page.

export const GOOGLE_ISSUER = "https://accounts.google.com";

// From this long before the day on which the client secret ends, the settings
// page says it, and the owners have a card. The day starts in UTC.
export const SECRET_ENDS_SOON_MS = 30 * 24 * 60 * 60 * 1000;

// While this is false, the routes answer 404, the wall shows no link, and no
// page draws or asks anything. The constant and its test override go away with
// part 5 (internal-docs/company-sign-in-design.md).
export const COMPANY_SIGN_IN_READY: boolean = true;

let override: boolean | null = null;

export function companySignInReady(): boolean {
  return override ?? COMPANY_SIGN_IN_READY;
}

export function _testSetCompanySignInReady(ready: boolean | null): void {
  override = ready;
}

// The most lines that a list of the owners (an Inbox card, or in Settings)
// holds while it reads: they fill the scrolling list.
export const COMPANY_LINES_MAX = 10;

// Whether the line of a person who waits has a button for a member (Connect,
// Restore).
export const waitingLineHasButton = ({
  member,
  connect,
  restore,
}: {
  member: string | null;
  connect: boolean;
  restore: boolean;
}): boolean => member !== null && (connect || restore);
