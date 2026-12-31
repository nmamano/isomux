// Mac, a Chromium browser: when a click by element on a text field of a web page
// goes out as a mouse click at its middle (task ad8d5ce2).
// internal-docs/computer-use.md, "Popup clicks on the Mac".
import type { AppIdentity } from "./grants";
import { around } from "./scroll-target";
import { LIST_ROW_ROLE, type Snapshot } from "./snapshot";

type Kinds = NonNullable<Snapshot["kinds"]>;
type Kind = Kinds extends Map<number, infer K> ? K : never;

// The words that Cua Driver knows a Chromium browser by on the Mac
// (type_text.rs, is_chromium_identity), as in the names of their apps.
const MAC_CHROMIUM = new Set([
  "chrome",
  "chromium",
  "brave",
  "edge",
  "vivaldi",
  "opera",
  "thorium",
]);
export const isMacChromium = ({ exeName }: AppIdentity) =>
  exeName.split(/[^a-z0-9]+/).some((word) => MAC_CHROMIUM.has(word));

// Mac: the fields of a web page that can have a list of saved logins.
const LOGIN_FIELD_ROLES = new Set(["AXTextField", "AXComboBox"]);
// Mac: the driver refuses a click by x,y with these codes, and sends nothing,
// where it can press the element: the window is minimized or hidden, or another
// window of the app covers the point.
export const PRESS_INSTEAD = new Set([
  "minimized_or_hidden_window",
  "target_occluded",
]);

// Not a rich editor: a click in its middle moves the caret.
export const isWebField = (kind: Kind | undefined) =>
  !!kind?.web && !kind.inside && LOGIN_FIELD_ROLES.has(kind.role);

// Whether no other row holds the middle of this field, except the rows around
// it and texts: a page can draw a label over its field.
export function showsAlone(kinds: Kinds, field: Kind): boolean {
  const at = field.centre;
  const own = [...kinds].find(([, kind]) => kind === field)?.[0];
  if (!at || own === undefined) return false;
  const chain = [own, ...around(kinds, own)];
  return [...kinds].every(
    ([row, { role, frame: f }]) =>
      role === LIST_ROW_ROLE ||
      chain.includes(row) ||
      !f ||
      at.x < f.x ||
      at.y < f.y ||
      at.x >= f.x + f.w ||
      at.y >= f.y + f.h,
  );
}
