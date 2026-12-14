// Files on the iPhone Home Screen office (task dd755695). There, a link to a
// file on the office's own host opens as a page in the app's window, which
// has no back button, and the in-app Safari view has no office sign-in. So a
// plain click on a file link opens the file in a viewer inside the office
// (ui/log-view/file-viewer.tsx), with a Close button; a file the browser
// cannot draw goes to the share sheet (ui/home-screen-download.ts). Images
// stay with the lightbox (ui/log-view/linked-image.ts).

import { DEFAULT_MIME, mimeTypeForFilename } from "../shared/mime-types.ts";
import { linkedImageSrc, type ClickLike } from "./log-view/linked-image.ts";
import type { SafariEnv } from "./safari-link.ts";

export interface HomeScreenFile {
  // The file's URL, path-relative.
  src: string;
  // The name the viewer shows and the share sheet saves under.
  name: string;
  // The browser draws the file's type: false sends it to the share sheet.
  viewable: boolean;
}

// The server's file routes: the ones that serve a stored file under
// untrustedFileHeaders (server/auth-middleware.ts), which the office's own
// pages may frame. Each part is one path segment.
const FILE_ROUTES = [
  /^\/api\/(?:files|images)\/[^/]+\/([^/]+)$/,
  /^\/api\/agents\/[^/]+\/files\/([^/]+)$/,
  /^\/api\/asks\/[^/]+\/files\/([^/]+)$/,
  /^\/api\/agents\/[^/]+\/asks\/[^/]+\/files\/([^/]+)$/,
  /^\/api\/members-chat\/files\/([^/]+)$/,
  /^\/api\/rooms\/[^/]+\/chat\/files\/([^/]+)$/,
  /^\/api\/users\/[^/]+\/chat\/files\/([^/]+)$/,
];

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The file a plain click on a file link opens, on the iPhone Home Screen
 * office only; else null. Images and downloads have their own handlers. */
export function homeScreenFileForClick(
  e: ClickLike,
  env: SafariEnv,
  base: string = location.href,
): HomeScreenFile | null {
  if (!env.ios || !env.standalone) return null;
  if (
    e.button !== 0 ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.altKey ||
    e.defaultPrevented
  )
    return null;
  if (!(e.target instanceof Element)) return null;
  const link = e.target.closest<HTMLAnchorElement>("a[href]");
  if (!link || link.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(link.getAttribute("href") ?? "", base);
    if (url.origin !== new URL(base).origin) return null;
  } catch {
    return null;
  }
  if (url.searchParams.has("download")) return null;
  if (linkedImageSrc(url.href, base) !== null) return null;
  let stored: string | null = null;
  for (const route of FILE_ROUTES) {
    const match = route.exec(url.pathname);
    if (match) {
      stored = decoded(match[1]);
      break;
    }
  }
  if (stored === null) return null;
  return {
    src: url.pathname + url.search,
    name: link.dataset.fileName || stored,
    // The server picks the content type from the stored name.
    viewable: mimeTypeForFilename(stored) !== DEFAULT_MIME,
  };
}
