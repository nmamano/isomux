// happy-dom writes the whole style attribute again at each inline style
// property that React sets, and toString tries about 40 shorthands each time:
// a fifth of the DOM tests' CPU time (happy-dom 21.0.4, 2026-12-26). The text
// depends only on the declared properties and their order, and the same styles
// come again and again, so each is made once per process.
import CSSPropertyManager from "happy-dom/lib/css/declaration/property-manager/CSSPropertyManager.js";

const texts = new Map<string, string>();
const makeText = CSSPropertyManager.prototype.toString;

CSSPropertyManager.prototype.toString = function (this: CSSPropertyManager) {
  const { properties, definedPropertyNames } = this as unknown as {
    properties: object;
    definedPropertyNames: object;
  };
  // Without this check, a happy-dom that renames the fields gives many styles
  // one key, and so a wrong text.
  if (
    typeof properties !== "object" ||
    typeof definedPropertyNames !== "object"
  )
    throw new Error("happy-dom's CSSPropertyManager changed: fix this memo");
  const key = JSON.stringify([properties, Object.keys(definedPropertyNames)]);
  let text = texts.get(key);
  if (text === undefined) {
    text = makeText.call(this);
    texts.set(key, text);
  }
  return text;
};
