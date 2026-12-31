// The banner at the top of the public demo (isomux.com/demo): it says the
// office is a demo and links to the public site. Embed mode has no banner. Our
// phone app has none either: the bar under the demo says that it is one
// (mobile/web/first-screen.ts).
import { useLayoutEffect, useRef } from "react";
import { useI18n } from "./i18n.tsx";
import { landingUrl } from "../shared/i18n/site-url.ts";
import { isIsomuxApp } from "../shared/in-app-view.ts";

const isMobile =
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  window.innerWidth < 600;

const LINK_STYLE = {
  color: "var(--green-text)",
  textDecoration: "none",
  fontWeight: 600,
  whiteSpace: "nowrap",
} as const;

// The banner can take two lines on a phone, so its height is measured, not
// assumed: the app sits below whatever it takes. It takes the top of the screen
// from the office's phone top bar (ui/safe-area.ts), so it keeps the status
// bar's space and is opaque.
export function DemoBanner({ onHeight }: { onHeight: (px: number) => void }) {
  const { rich, language } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      onHeight(0);
      return;
    }
    const report = () => onHeight(Math.ceil(el.getBoundingClientRect().height));
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onHeight]);
  if (isIsomuxApp(navigator.userAgent)) return null;
  const site = (
    <a href={landingUrl(language)} style={LINK_STYLE}>
      isomux.com
    </a>
  );
  return (
    <div
      ref={ref}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 9999,
        padding: "calc(6px + env(safe-area-inset-top, 0px)) 16px 6px",
        textAlign: "center",
        textWrap: "balance",
        background: "var(--bg-surface-solid)",
        borderBottom: "1px solid var(--border-light)",
        fontSize: 13,
        // Fixed, so the web font does not change the height when it loads.
        lineHeight: "16px",
        color: "var(--text-dim)",
      }}
    >
      {isMobile
        ? rich("demo.banner.short", { site })
        : rich("demo.banner.long", { site })}
    </div>
  );
}
