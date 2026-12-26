// Company sign-in (task ab6183d8), for the server and the settings page.

export const GOOGLE_ISSUER = "https://accounts.google.com";

// From this long before the day on which the client secret ends, the settings
// page says it, and the owners have a card. The day starts in UTC.
export const SECRET_ENDS_SOON_MS = 30 * 24 * 60 * 60 * 1000;

// The feature stays hidden until its parts 1 and 2 are both in: a release
// between them would let people in and never out. While this is false, the
// routes answer 404, the wall shows no link, and no page draws or asks
// anything. The demo needs its own answers when it goes true.
export const COMPANY_SIGN_IN_READY: boolean = false;

let override: boolean | null = null;

export function companySignInReady(): boolean {
  return override ?? COMPANY_SIGN_IN_READY;
}

export function _testSetCompanySignInReady(ready: boolean | null): void {
  override = ready;
}
