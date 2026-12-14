// The iPhone Home Screen office's file viewer (ui/home-screen-file.ts): one
// per page, from a capture-phase click listener on the document, as the image
// lightbox. A file opens in a frame over the office, with a Close button and
// the share sheet's download. The frame loads because the file routes let the
// office's own pages frame them (untrustedFileHeaders); their sandbox stays.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useI18n } from "../i18n.tsx";
import { Portal } from "../components/Portal.tsx";
import { claimEscape } from "../escape-layer.ts";
import { homeScreenDownload } from "../home-screen-download.ts";
import { homeScreenFileForClick } from "../home-screen-file.ts";
import { readSafariEnv } from "../safari-link.ts";
import { PHONE_TOP } from "../safe-area.ts";
import { DownloadButton } from "./attachment-download.tsx";

// The bar's two buttons, one look.
const BAR_BUTTON: CSSProperties = {
  width: 40,
  height: 40,
  flexShrink: 0,
  borderRadius: 20,
  background: "var(--bg-hover)",
  color: "var(--text-primary)",
};

interface OpenFile {
  src: string;
  name: string;
}

export function HomeScreenFiles() {
  const [file, setFile] = useState<OpenFile | null>(null);
  useEffect(() => {
    function onClick(e: MouseEvent) {
      // The env at the click, as the chat's outside links.
      const next = homeScreenFileForClick(e, readSafariEnv());
      if (!next) return;
      e.preventDefault();
      // In the click: iOS opens the share sheet only during a tap.
      if (!next.viewable) homeScreenDownload(e, next.src, next.name);
      else setFile({ src: next.src, name: next.name });
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return file ? <FileViewer file={file} onClose={() => setFile(null)} /> : null;
}

function FileViewer({
  file,
  onClose,
}: {
  file: OpenFile;
  onClose: () => void;
}) {
  const { t } = useI18n();
  // Escape closes the viewer and not the page under it (escape-layer.ts).
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => claimEscape(() => closeRef.current()), []);

  return (
    <Portal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={file.name}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 9999,
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-base)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexShrink: 0,
            padding: `calc(${PHONE_TOP} + 6px) calc(env(safe-area-inset-right, 0px) + 12px) 8px calc(env(safe-area-inset-left, 0px) + 12px)`,
            borderBottom: "1px solid var(--border)",
            fontFamily: "var(--font-ui)",
            color: "var(--text-primary)",
          }}
        >
          <span
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 15,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {file.name}
          </span>
          <DownloadButton
            src={file.src}
            name={file.name}
            isMobile
            style={BAR_BUTTON}
          />
          <button
            type="button"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onClose}
            style={{
              ...BAR_BUTTON,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 0,
              border: "none",
              cursor: "pointer",
            }}
          >
            <svg
              width={16}
              height={16}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
            </svg>
          </button>
        </div>
        <iframe
          src={file.src}
          title={file.name}
          style={{
            flex: 1,
            width: "100%",
            border: "none",
            // A text file draws no background of its own.
            background: "#fff",
          }}
        />
      </div>
    </Portal>
  );
}
