// The ask card's freeze (data-ask-frozen, inert), shared by the DOM tests of
// a pending Rewrite and of an action that runs (task 895baf2a). As scalars,
// never DOM nodes in an assertion: the count of frozen wrappers, and for each
// control whether every element it matches sits inside an inert one.

export type Controls = Record<string, string>;

// The answer controls of an open ask, and its action block.
export const CARD_CONTROLS: Controls = {
  tags: "[data-ask-tag]",
  reply: "[data-ask-reply-input]",
  action: "[data-ask-action]",
};

type Look = Record<string, number | "none" | "inert" | "live" | "mixed">;

export function freezeLook(
  card: HTMLElement,
  controls: Controls = CARD_CONTROLS,
): Look {
  const look: Look = {
    frozen: card.querySelectorAll("[data-ask-frozen]").length,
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

// Every control present and inside the one frozen wrapper.
export const frozenLook = (controls: Controls = CARD_CONTROLS): Look => ({
  frozen: 1,
  ...each(controls, "inert"),
});

// Every control present and usable.
export const liveLook = (controls: Controls = CARD_CONTROLS): Look => ({
  frozen: 0,
  ...each(controls, "live"),
});
