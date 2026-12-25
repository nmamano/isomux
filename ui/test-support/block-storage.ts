// localStorage that throws on one key, as blocked or full storage does. The
// other keys keep working, so a test pins that key's own fallback.
//
// happy-dom's Storage copies a method onto the instance at its first use, so
// a patch on the prototype is not seen after that: patch the instance.
export function blockStorage(
  blockedKey: string,
  method: "getItem" | "setItem",
): { calls: string[]; restore: () => void } {
  const original = localStorage[method] as (...a: string[]) => unknown;
  const calls: string[] = [];
  const define = (value: unknown) =>
    Object.defineProperty(localStorage, method, {
      configurable: true,
      writable: true,
      value,
    });
  define((key: string, ...rest: string[]) => {
    if (key === blockedKey) {
      calls.push(key);
      throw new DOMException("blocked", "SecurityError");
    }
    return original(key, ...rest);
  });
  return { calls, restore: () => define(original) };
}
