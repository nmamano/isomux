"use client";

import { useSyncExternalStore } from "react";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import { ZONED_TIME_FORMAT } from "../lib/incident-time";

const never = () => () => {};

/**
 * An instant in the reader's own time zone.
 *
 * The server does not know the zone. So the server and the first drawing in
 * the browser give the same UTC text, unseen, and the reader's time takes its
 * place after hydration. That first text does not use Intl: the server and the
 * browser can hold different language data.
 */
export function LocalTime({
  at,
  language,
}: {
  at: number;
  language: SupportedLanguageCode;
}) {
  const hydrated = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const iso = new Date(at).toISOString();
  return (
    <time
      data-testid="local-time"
      dateTime={iso}
      style={{
        whiteSpace: "nowrap",
        visibility: hydrated ? undefined : "hidden",
      }}
    >
      {hydrated
        ? new Intl.DateTimeFormat(language, ZONED_TIME_FORMAT).format(at)
        : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`}
    </time>
  );
}
