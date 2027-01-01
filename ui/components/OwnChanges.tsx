// The owner's own changes to the code of the office (OwnChanges), as the
// Updates page and the update's ask card word them.
import { useEffect, useState, type CSSProperties } from "react";
import type {
  OwnChanges,
  OwnFiles,
  UpdateStatusWire,
} from "../../shared/types.ts";
import { useI18n, type Wrap } from "../i18n.tsx";
import { Btn } from "../integrations/kit.tsx";
import { ChevronIcon } from "./ChevronIcon.tsx";
import { Data } from "./Data.tsx";
import { LoadingDots } from "./LoadingDots.tsx";

/** The version that the own changes sit on, as text. */
export function ownBase(s: UpdateStatusWire, own: OwnChanges): string {
  const { current } = s;
  return (
    own.release ??
    current.release ??
    ("sha" in current ? current.sha.slice(0, 7) : (current.version ?? "Isomux"))
  );
}

/** How many changes a person reads: commits and changed files. */
export const ownCount = (own: OwnChanges): number => own.commits + own.files;

/** Changed files that are not committed stop an update. Those of an update that
 *  runs or was cut are the updater's own: nobody may commit them. */
export function openFilesStop(s: UpdateStatusWire | null): boolean {
  if (!s?.ownChanges || s.ownChanges.files === 0) return false;
  const progress = s.mode === "release" ? s.progress : null;
  return !(
    progress?.cut ||
    progress?.result === "running" ||
    progress?.result === "requested"
  );
}

export const OWN_CHANGES_POLL_MS = 5000;

/** While `active`, calls `read` every OWN_CHANGES_POLL_MS in a visible tab, and
 *  when the tab comes back. `read` drops a call while one is out. */
export function useOwnChangesReread(active: boolean, read: () => void): void {
  useEffect(() => {
    if (!active) return;
    const look = () => {
      if (document.visibilityState === "visible") read();
    };
    const timer = setInterval(look, OWN_CHANGES_POLL_MS);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [active, read]);
}

/** The button that opens the list of changed files, for an owner. The list
 *  opens once it has its data, so the lines below move once. */
export function OwnFilesList({
  own,
  files,
  read,
}: {
  own: OwnChanges;
  // Undefined: not read yet. Null: the read failed.
  files: OwnFiles | null | undefined;
  read: () => void;
}) {
  const { t } = useI18n();
  const [wanted, setWanted] = useState(false);
  // At the opening, and when a commit or a changed file came.
  useEffect(() => {
    if (wanted) read();
  }, [wanted, own.commits, own.files, read]);
  const loading = wanted && files === undefined;
  const open = wanted && !!files;
  return (
    <div style={{ margin: "6px 0" }}>
      <Btn
        small
        data-own-files-toggle=""
        data-loading={loading ? "" : undefined}
        ariaExpanded={open}
        onClick={() => {
          if (wanted && files === null) read();
          else setWanted(!wanted);
        }}
        style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
      >
        {t("settings.update.ownFiles")}
        {/* Holds the dots and the chevron, so the button keeps its size. */}
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 18,
            height: 10,
          }}
        >
          {loading ? <LoadingDots /> : <ChevronIcon open={open} />}
        </span>
      </Btn>
      {wanted && files === null && (
        <div
          role="alert"
          data-own-files-failed=""
          style={{ marginTop: 6, color: "var(--red-text)" }}
        >
          {t("settings.update.ownFilesFailed")}
        </div>
      )}
      {wanted && files && (
        <div data-own-files="" style={{ marginTop: 6 }}>
          {files.files.map(({ path, open }) => (
            <div
              key={path}
              data-own-file={path}
              data-own-file-state={open ? "open" : "committed"}
              style={{ marginTop: 3, lineHeight: 1.6 }}
            >
              <Data>{path}</Data>
              {open && (
                <span
                  style={{
                    marginLeft: 8,
                    color: "var(--text-muted)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {t("settings.update.ownFileOpen")}
                </span>
              )}
            </div>
          ))}
          {files.files.length === 0 && (
            <div data-own-files-empty="">
              {t("settings.update.ownFilesNone")}
            </div>
          )}
          {files.more > 0 && (
            <div data-own-files-more={files.more} style={{ marginTop: 3 }}>
              {t("settings.update.ownFilesMore", { count: files.more })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** What an update does with them, before the click that starts it. */
export function OwnChangesNote({
  own,
  style,
  code,
}: {
  own: OwnChanges;
  style: CSSProperties;
  code: Wrap;
}) {
  const { richN } = useI18n();
  return own.branch === null ? (
    <div data-own-changes="open-files" style={style}>
      {richN("settings.update.ownOpenFiles", own.files)}
    </div>
  ) : (
    <div data-own-changes="replaced" style={style}>
      {richN("settings.update.ownReplaced", own.commits, {
        branch: own.branch,
        code,
      })}
    </div>
  );
}
