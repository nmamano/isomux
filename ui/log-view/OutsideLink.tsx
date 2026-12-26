// The button for an ask's outside page (task 0355f4b7): an ask's link, or a
// value request's, that names an https page outside the office. It opens a
// new tab at the address its label names (shared/office-links.ts
// outsideLinkFor); a link it refuses draws nothing.

import type { CSSProperties } from "react";
import { outsideLinkFor } from "../../shared/office-links.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";

export function OutsideLinkButton({
  link,
  style,
}: {
  link: string | undefined;
  /** The secondary button of the card it is on. */
  style: Readonly<CSSProperties>;
}) {
  const { rich } = useI18n();
  const outside = outsideLinkFor(link);
  if (!outside) return null;
  return (
    <a
      data-ask-outside-link=""
      href={outside.url}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        ...style,
        display: "inline-block",
        // As a <button> has it; a link takes the card's.
        lineHeight: "normal",
        textDecoration: "none",
      }}
    >
      {rich("asks.openSite", {
        site: <span {...noTranslate()}>{outside.site}</span>,
      })}
    </a>
  );
}
