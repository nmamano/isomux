// The checks of a call's fields that need nothing but the call: the numbers of
// windows and points, and what a `state` call asks for. A wrong field is
// refused.
import { FIND_MAX } from "./more-rows";
import type { PixelRect } from "./png-crop";
import { refuse } from "./refusal";
import { wholePixels } from "./snapshot";

export const isWindow = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
export const isCoord = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 100_000;
export const isSize = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v < 100_000;

// eslint-disable-next-line no-control-regex -- control characters are what it finds
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

// What a state call asks to see: no image, the whole window, one element
// (from the window's last read) or one region (in pixels of the window's
// screenshot, like click x and y).
export function screenshotOf(
  args: Record<string, unknown>,
):
  | { kind: "window" }
  | { kind: "element"; element: string }
  | { kind: "region"; region: PixelRect }
  | undefined {
  if (args.screenshot !== undefined && typeof args.screenshot !== "boolean")
    refuse("bad_field", "screenshot must be true or false.");
  const region = ["x", "y", "width", "height"].filter(
    (k) => args[k] !== undefined,
  );
  if (args.screenshot !== true && (args.element !== undefined || region.length))
    refuse(
      "bad_field",
      "element, x, y, width and height need screenshot:true.",
    );
  if (args.screenshot !== true) return undefined;
  if (args.element !== undefined && region.length)
    refuse("bad_target", "Give element or x, y, width and height, not both.");
  if (args.element !== undefined) {
    if (typeof args.element !== "string")
      refuse(
        "element_unknown",
        "That element is not from the last state of this window. Read the window again.",
      );
    return { kind: "element", element: args.element as string };
  }
  if (!region.length) return { kind: "window" };
  if (region.length < 4)
    refuse("bad_target", "A region needs x, y, width and height.");
  if (!isCoord(args.x) || !isCoord(args.y))
    refuse("bad_field", "x and y must be window pixel numbers.");
  if (!isSize(args.width) || !isSize(args.height))
    refuse(
      "bad_field",
      "width and height must be pixel numbers above 0 and below 100000.",
    );
  return {
    kind: "region",
    region: wholePixels({
      x: args.x as number,
      y: args.y as number,
      w: args.width as number,
      h: args.height as number,
    }),
  };
}

// What a state call asks for past a read's first rows.
export function furtherOf(
  args: Record<string, unknown>,
): { more: true } | { find: string } | undefined {
  if (args.more !== undefined && typeof args.more !== "boolean")
    refuse("bad_field", "more must be true or false.");
  const { find } = args;
  if (
    find !== undefined &&
    (typeof find !== "string" ||
      !find.trim() ||
      find.length > FIND_MAX ||
      CONTROL_CHARS.test(find))
  )
    refuse(
      "bad_field",
      `find must be a text of 1 to ${FIND_MAX} characters, with no control characters.`,
    );
  if (args.more !== true && find === undefined) return undefined;
  if (args.more === true && find !== undefined)
    refuse("bad_field", "Give more or find, not both.");
  if (
    ["screenshot", "element", "x", "y", "width", "height"].some(
      (k) => args[k] !== undefined && args[k] !== false,
    )
  )
    refuse(
      "bad_field",
      "more and find take no screenshot, element, x, y, width or height.",
    );
  return typeof find === "string" ? { find } : { more: true };
}

export const point = (args: Record<string, unknown>) => {
  if (args.x === undefined && args.y === undefined) return undefined;
  if (!isCoord(args.x) || !isCoord(args.y))
    refuse("bad_point", "x and y must both be window pixel numbers.");
  return { x: args.x as number, y: args.y as number };
};
