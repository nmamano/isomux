// From the iPhone Home Screen app, a plain click on an outside link in chat
// opens the member's browser (ui/safari-link.ts browserHrefForClick). One per
// page, from a capture-phase click listener on the document, as the image
// lightbox: a view on the way up that stops clicks must not let the link
// open in the in-app view.

import { useEffect } from "react";
import { browserHrefForClick, readSafariEnv } from "../safari-link.ts";
import { readFloorBrowser } from "../elevator-panel-store.ts";

export function ChatLinksToBrowser() {
  useEffect(() => {
    function onClick(e: MouseEvent) {
      // Env and browser at the click: a choice saved in the elevator applies
      // to links already on the page.
      const href = browserHrefForClick(
        e,
        readSafariEnv(),
        readFloorBrowser(),
        location.hostname,
      );
      if (href === null) return;
      e.preventDefault();
      location.assign(href);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
