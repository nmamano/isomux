import type { BrowserDisplay } from "../shared/browser-extension-protocol";

// How the office names a member's browser or agent, and the sentence for an
// out-of-date store install. Only record-derived labels cross this seam. Never
// include page data.
export function browserDisplay(id: string, name: string): BrowserDisplay {
  return {
    id,
    name: name
      .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "")
      .slice(0, 100),
  };
}

// Only Chrome updates a store install, so no reader is told to update it.
export const storeOutdated = (names: string): string =>
  `The extension in ${names} is out of date; the Chrome Web Store updates it.`;
