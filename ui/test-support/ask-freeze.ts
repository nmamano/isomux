// The ask card's freeze (data-ask-frozen, inert), shared by the DOM tests of
// a pending Rewrite and of an action that runs (task 895baf2a). As scalars,
// never DOM nodes in an assertion: the count of frozen wrappers, and for each
// control whether every element it matches sits inside an inert one.
// The banner on top (task 30e1bf46) as one string of its facts: a running
// action shows the heading alone, outside the freeze, with no rewrite or rule
// marker and no buttons.

import { en } from "../../shared/i18n/en.ts";

export type Controls = Record<string, string>;

// The answer controls of an open ask, and its action block.
export const CARD_CONTROLS: Controls = {
  tags: "[data-ask-tag]",
  reply: "[data-ask-reply-input]",
  action: "[data-ask-action]",
};

type Look = Record<string, number | string>;

function bannerLook(card: HTMLElement): string {
  const banners = [...card.querySelectorAll("[data-ask-updating]")];
  if (banners.length === 0) return "none";
  const b = banners[0];
  const has = (attr: string) => b.hasAttribute(attr);
  return [
    `count=${banners.length}`,
    has("data-ask-action-running") ? "action" : "no-action",
    `role=${b.getAttribute("role")}`,
    card.firstElementChild === b ? "first" : "not-first",
    b.closest("[inert]") === null ? "live" : "inert",
    ...[
      "data-ask-simplify-pending",
      "data-ask-rule-pending",
      "data-ask-update-stalled",
    ].filter(has),
    `buttons=${b.querySelectorAll("button").length}`,
    b.textContent === en["asks.update.updating"]
      ? "heading-only"
      : "other-text",
  ].join(" ");
}

const ACTION_BANNER =
  "count=1 action role=status first live buttons=0 heading-only";

export function freezeLook(
  card: HTMLElement,
  controls: Controls = CARD_CONTROLS,
): Look {
  const look: Look = {
    frozen: card.querySelectorAll("[data-ask-frozen]").length,
    banner: bannerLook(card),
  };
  for (const [name, sel] of Object.entries(controls)) {
    const els = [...card.querySelectorAll(sel)];
    const inert = els.filter((el) => el.closest("[inert]") !== null).length;
    look[name] =
      els.length === 0
        ? "none"
        : inert === els.length
          ? "inert"
          : inert === 0
            ? "live"
            : "mixed";
  }
  return look;
}

const each = (controls: Controls, state: "inert" | "live") =>
  Object.fromEntries(Object.keys(controls).map((k) => [k, state]));

// Every control present and inside the one frozen wrapper, under the action
// banner.
export const frozenLook = (controls: Controls = CARD_CONTROLS): Look => ({
  frozen: 1,
  banner: ACTION_BANNER,
  ...each(controls, "inert"),
});

// Every control present and usable, with no banner.
export const liveLook = (controls: Controls = CARD_CONTROLS): Look => ({
  frozen: 0,
  banner: "none",
  ...each(controls, "live"),
});
