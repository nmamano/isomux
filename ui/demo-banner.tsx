// The banner at the top of the public demo (isomux.com/demo): it says the
// office is a demo and links to the public site. Embed mode has no banner.
import { useLayoutEffect, useRef } from "react";
import { useI18n } from "./i18n.tsx";
import {
  enterpriseUrl,
  hostedUrl,
  landingUrl,
} from "../shared/i18n/site-url.ts";

const isMobile =
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  window.innerWidth < 600;

const LINK_STYLE = {
  color: "var(--green-text)",
  textDecoration: "none",
  fontWeight: 600,
} as const;

const SEPARATOR = " \u00b7 ";

// The banner wraps to two lines on a phone and in longer languages, so its
// height is measured, not assumed: the app sits below whatever it takes.
export function DemoBanner({ onHeight }: { onHeight: (px: number) => void }) {
  const { t, language } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => onHeight(Math.ceil(el.getBoundingClientRect().height));
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onHeight]);
  return (
    <div
      ref={ref}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 9999,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "center",
        gap: "2px 8px",
        padding: "6px 16px",
        background: "var(--bg-surface)",
        borderBottom: "1px solid var(--border-light)",
        fontSize: 13,
        color: "var(--text-dim)",
      }}
    >
      <span>{isMobile ? t("demo.banner.short") : t("demo.banner.long")}</span>
      {/* One group, so a wrap moves the links together and never leaves a
          lone separator at a line start. */}
      <span style={{ whiteSpace: "nowrap" }}>
        <a href={landingUrl(language)} style={LINK_STYLE}>
          isomux.com
        </a>
        {SEPARATOR}
        <a href={hostedUrl(language)} style={LINK_STYLE}>
          {t("demo.banner.hosted")}
        </a>
        {SEPARATOR}
        <a href={enterpriseUrl(language)} style={LINK_STYLE}>
          {t("demo.banner.enterprise")}
        </a>
      </span>
    </div>
  );
}
