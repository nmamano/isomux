// From the iPhone Home Screen app, a plain click on an outside link opens the
// member's browser (ui/safari-link.ts outsideUrlForClick says which links).
// One per page, from a capture-phase click listener on the document, as the
// image lightbox: a view on the way up that stops clicks must not let the
// link open in the in-app view. It also draws the sheet that asks for the
// browser, for every caller of openInBrowser.

import { useEffect } from "react";
import { outsideUrlForClick, readSafariEnv } from "../safari-link.ts";
import { openInBrowser } from "../open-in-browser.ts";
import { OpenLinksSheet } from "../components/OpenLinksSheet.tsx";

export function ChatLinksToBrowser() {
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const env = readSafariEnv();
      const url = outsideUrlForClick(e, env, location.hostname);
      if (url !== null && openInBrowser(url, { env })) e.preventDefault();
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return <OpenLinksSheet />;
}
