// The owner's own changes to the code of the office (OwnChanges), as the
// Updates page and the update's ask card word them.
import type { CSSProperties } from "react";
import type { OwnChanges, UpdateStatusWire } from "../../shared/types.ts";
import { useI18n, type Wrap } from "../i18n.tsx";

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
