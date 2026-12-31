// The small parts that the app's own screens are made of.

import type { MessageKey, ParamsFor } from "../../shared/i18n/translate.ts";

// The build ships no other key (mobile/build.ts).
export type MobileKey = Extract<MessageKey, `mobile.${string}`>;

export type MobileT = <K extends MobileKey>(
  key: K,
  ...params: ParamsFor<K>
) => string;

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]>,
): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), props);
}

export function line(text: string, role?: "status" | "alert"): HTMLElement {
  const p = element("p", { textContent: text });
  if (role) p.setAttribute("role", role);
  return p;
}

export function button(
  action: string,
  text: string,
  press: () => void,
): HTMLButtonElement {
  const made = element("button", { type: "button", textContent: text });
  made.dataset.action = action;
  made.addEventListener("click", press);
  return made;
}

// A link that the phone's browser opens. This page never goes there itself.
export function outsideLink(
  action: string,
  text: string,
  url: string,
  openOutside: (url: string) => void,
): HTMLAnchorElement {
  const made = element("a", { href: url, textContent: text });
  made.dataset.action = action;
  made.addEventListener("click", (event) => {
    event.preventDefault();
    openOutside(url);
  });
  return made;
}
