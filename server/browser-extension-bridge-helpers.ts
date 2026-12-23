// Pure helpers of the extension bridge: its connection, grant and goto files.
import {
  BROWSER_DETACH_CAUSES,
  type Fields,
} from "../shared/browser-extension-protocol";

export function listen(
  map: Map<string, Set<() => void>>,
  grant: string,
  listener: () => void,
): () => void {
  let listeners = map.get(grant);
  if (!listeners) map.set(grant, (listeners = new Set()));
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && map.get(grant) === listeners) map.delete(grant);
  };
}

// Playwright sends a screenshot clip in CSS px, but Chrome reads the clip in
// DIPs (CDP Page.Viewport), which are CSS px times the page zoom (Cmd +).
// Unscaled, a shot of a zoomed tab showed only part of the view, or the view
// with a blank band. Scale the clip by the zoom of the capture's own page.
export function clipInDips(params: Fields, metrics: Fields): Fields {
  const zoom = (metrics.cssVisualViewport as Fields | undefined)?.zoom;
  const clip = params.clip as Fields;
  if (
    typeof zoom !== "number" ||
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    zoom === 1 ||
    typeof clip !== "object" ||
    clip === null
  )
    return params;
  const scaled: Fields = { ...clip };
  for (const key of ["x", "y", "width", "height"]) {
    const value = clip[key];
    if (typeof value === "number") scaled[key] = value * zoom;
  }
  return { ...params, clip: scaled };
}

// The extension's cause in a "detached" event, when it is one from the list.
export function extensionCause(params: unknown): Fields {
  const cause =
    params && typeof params === "object" ? (params as Fields).cause : undefined;
  return BROWSER_DETACH_CAUSES.some((known) => known === cause)
    ? { extensionCause: cause }
    : {};
}

// The routing fields of an extension message, for a log line: never its
// params or result, which can carry page content.
export function envelope(msg: Fields): Fields {
  return {
    ...(typeof msg.kind === "string" ? { kind: msg.kind } : {}),
    ...(typeof msg.id === "number" ? { id: msg.id } : {}),
    ...(typeof msg.method === "string" ? { method: msg.method } : {}),
    ...(typeof msg.assignment === "string"
      ? { assignment: msg.assignment }
      : {}),
  };
}

// After a navigation fails with a network error, Chrome commits its error
// page, and a goto sent before that commit is interrupted by it. So a failed
// goto waits for the commit, at most ERROR_PAGE_COMMIT_MS and never past its
// deadline (a performance.now() time). ERR_ABORTED commits no error page.
export const ERROR_PAGE_COMMIT_MS = 1000;
export const commitsErrorPage = (code: string): boolean =>
  /^net::ERR_/.test(code) && !/^net::ERR_ABORTED\b/.test(code);
export const errorPageWaitMs = (deadline: number): number =>
  Math.max(0, Math.min(ERROR_PAGE_COMMIT_MS, deadline - performance.now()));

// What the extension sent for one grant, uncompressed: the total, and
// [messages, bytes] by CDP method, with the answers as one entry.
export type Received = {
  receivedBytes: number;
  receivedBy: Map<string, [number, number]>;
};
// The method comes from the extension: only a CDP method name enters the log.
export const eventMethod = (method: unknown): string =>
  typeof method === "string" && /^[A-Za-z]{1,40}\.[A-Za-z]{1,60}$/.test(method)
    ? method
    : "other";
export function countReceived(r: Received, name: string, bytes: number): void {
  r.receivedBytes += bytes;
  const key =
    r.receivedBy.has(name) || r.receivedBy.size < 200 ? name : "other";
  const [messages, total] = r.receivedBy.get(key) ?? [0, 0];
  r.receivedBy.set(key, [messages + 1, total + bytes]);
}
// The 8 largest entries, for the grant_released line.
export const largestReceived = (r: Received): Fields =>
  Object.fromEntries(
    [...r.receivedBy].sort(([, x], [, y]) => y[1] - x[1]).slice(0, 8),
  );
