// Whether this page is visible (document.visibilityState), live. A hidden
// page reports no ghost (task f8129cd7).

import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function isVisible(): boolean {
  return document.visibilityState !== "hidden";
}

// A server render has no document: count the page as visible.
function serverSnapshot(): boolean {
  return true;
}

export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribe, isVisible, serverSnapshot);
}
