// What the companion tells an agent in the detail or the error of an answer.
export const DRAG_DETAIL = {
  changed:
    "The window changed. Read it to check that the drag did what you wanted.",
  unchanged:
    "Nothing in the window changed: the app may not take a drag there.",
};

// After a click in a Mac popup that the driver sent.
export const POPUP_DETAIL = {
  closed: "The popup closed. Check the app's window to see what the click did.",
  // Chrome closes its list before it asks for Touch ID, and a new pick cancels
  // that prompt.
  picked:
    "The list closed. If you picked a login, check that it is in its field. If the field is empty, the browser may be waiting for the member to confirm with Touch ID or their password: ask them, then check the field again. Pick again only if they see no prompt, because a new pick cancels it.",
  changed: "The popup is still open and changed. Read it again.",
  open: "The popup is still open and looks the same. Check the app's window to see what the click did.",
  picture:
    "The list is still open and only its picture changed: the click may have done nothing. Check the app's window.",
  unchecked:
    "The popup could not be checked after the click. Check the app's window to see what the click did.",
};
export const CLICK_IGNORED =
  "The list is still open and nothing in it changed: the click did nothing. Read the list again and try once more.";
export const POINTER_OVER_LIST =
  "The member's mouse pointer is over the list, so the app may ignore the click: ask the member to move it away.";

export const pagesDetail = (count: number) =>
  count === 1
    ? "1 web page in a tab behind the shown one is left out."
    : `${count} web pages in tabs behind the shown one are left out.`;

export const NO_PAGE_DETAIL =
  "The shown web page could not be read. Take a screenshot and use x and y.";

export const SELECT_UNCHECKED =
  "The option was sent, but the dropdown could not be read back. Read the window to check it.";

// Where a click or a drag by element cannot go.
export const OUT_OF_VIEW =
  "The middle of that element is out of view. Scroll it into view, then read the window again. If a screenshot shows it, use its x and y.";
export const NO_POSITION =
  "That element has no position. If a screenshot shows it, use its x and y.";

// A click on a field out of view is refused, and the keys would then empty
// another field. Type at x,y clicks there first, which takes a selection
// away: so delete.
export const REPLACE_WITH_KEYS =
  "scroll the field into view, click in it, press ctrl+a, press delete, then type at its x and y.";
export const FIELD_DETAIL = {
  shows: "The field shows the text.",
  replaced: "The field shows the text. It replaced the old text.",
  unchecked:
    "The text was sent and replaces what the field had, but the field could not be read back. Check it with a screenshot.",
  editor: `The text is in, but this is a rich editor and the page may not have noticed it. Check that the page reacted. If not, raise the window, ${REPLACE_WITH_KEYS}`,
};
export const KEYS_SENT =
  "The keys were sent, but nothing checked them. Read the window to see what they did.";
