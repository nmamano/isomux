// What a fill types into a field, and the field's own facts before and after.

// Text that fill may type key by key: printable ASCII. Its length is
// bounded by the time the action has left.
export const keyedText = (text: string): boolean =>
  text.length > 0 && /^[\x20-\x7e]*$/.test(text);
// Runs in the page: a plain text field with the focus, typed key by key. An
// autocomplete box would send a request per key.
export function keyedField(element: Element): boolean {
  if (!element.matches(":focus")) return false;
  const auto = element.getAttribute("aria-autocomplete");
  if (
    element.getAttribute("role") === "combobox" ||
    (auto !== null && auto !== "none")
  )
    return false;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly;
  return (
    element instanceof HTMLInputElement &&
    !element.readOnly &&
    !element.hasAttribute("list") &&
    ["text", "email", "url", "tel", "password"].includes(element.type)
  );
}
// Runs in the page: the value the field takes for the text, and the length
// limit the browser applies to typed and inserted text. A one-line input
// takes a line break as a space and sanitizes the rest by its type (an email
// field drops the spaces at the ends). Other elements are not read back.
type FieldFacts = { expected: string | null; maxLength: number | null };
export function fillFacts(element: Element, text: string): FieldFacts {
  const doc = element.ownerDocument;
  if (element instanceof HTMLTextAreaElement) {
    const probe = doc.createElement("textarea");
    probe.value = text;
    return {
      expected: probe.value,
      maxLength: element.maxLength >= 0 ? element.maxLength : null,
    };
  }
  if (element instanceof HTMLInputElement) {
    const probe = doc.createElement("input");
    probe.type = element.type;
    probe.value = text.replace(/\r\n|\r|\n/g, " ");
    const limited = ["text", "search", "url", "tel", "email", "password"];
    return {
      expected: probe.value,
      maxLength:
        limited.includes(element.type) && element.maxLength >= 0
          ? element.maxLength
          : null,
    };
  }
  return { expected: null, maxLength: null };
}
// Runs in the page: the value of the field, or null when it left the page.
export function fieldValue(elements: Element[]): string | null {
  const element = elements[0];
  return element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
    ? element.value
    : null;
}
