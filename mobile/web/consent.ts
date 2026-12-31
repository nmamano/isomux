// The screen before the first office opens: who gets what the person sends
// there. The words for the microphone (mobile.consent.voice.*) stand in a
// dialog of the phone, because the office covers this page then.

import { button, element, line, outsideLink, type MobileT } from "./parts.ts";

export const PRIVACY_URL = "https://isomux.com/mobile-app-privacy";

export const CONSENT_KEY = "isomux-consent";

// Stored at Agree. A new number asks everyone again: use one when the words
// name a new receiver.
export const CONSENT_VERSION = "1";

type Store = Pick<Storage, "getItem" | "setItem">;

export interface ConsentOptions {
  storage: Store;
  // Opens a page in the phone's browser.
  openOutside: (url: string) => void;
  t: MobileT;
  agreed: () => void;
  declined: () => void;
}

export function hasConsent(storage: Pick<Storage, "getItem">): boolean {
  try {
    return storage.getItem(CONSENT_KEY) === CONSENT_VERSION;
  } catch {
    return false;
  }
}

// Draws the screen in `root`, with data-step "consent". The controls carry
// data-action: "agree", "decline", "privacy".
export function mountConsent(
  root: HTMLElement,
  { storage, openOutside, t, agreed, declined }: ConsentOptions,
): void {
  function agree(): void {
    try {
      storage.setItem(CONSENT_KEY, CONSENT_VERSION);
    } catch {
      // The phone keeps nothing: the app asks again at its next start.
    }
    agreed();
  }

  root.dataset.step = "consent";
  root.replaceChildren(
    element("h1", { textContent: t("mobile.consent.office.title") }),
    line(t("mobile.consent.office.server")),
    line(t("mobile.consent.office.companies")),
    outsideLink("privacy", t("mobile.privacy"), PRIVACY_URL, openOutside),
    button("agree", t("mobile.consent.agree"), agree),
    button("decline", t("mobile.consent.decline"), declined),
  );
}
