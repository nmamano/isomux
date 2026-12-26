// Which agents an API token with these limits can write to, as one line, when
// the messaging rule narrows it (shared/pack-fit.ts limitedSendReach). Reads
// the viewer's own pack, which caps their tokens.

import type { CSSProperties } from "react";
import type { ApiTokenLimits } from "../../shared/api-token-limits.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  limitedSendReach,
  type LimitedSendReach,
} from "../../shared/pack-fit.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { useI18n } from "../i18n.tsx";

const LINE: Record<LimitedSendReach, PlainMessageKey> = {
  chat: "settings.apiTokens.sendReach.chat",
  office: "settings.apiTokens.sendReach.office",
  officeInRooms: "settings.apiTokens.sendReach.officeInRooms",
};

export function TokenSendReachLine({
  limits,
  style,
}: {
  limits: ApiTokenLimits | undefined;
  style?: CSSProperties;
}) {
  const { t } = useI18n();
  const self = useSelfUser();
  const reach = limitedSendReach(
    limits,
    self?.role === "member" ? self.pack : undefined,
  );
  if (!reach) return null;
  return (
    <div data-testid="api-token-send-reach" data-reach={reach} style={style}>
      {t(LINE[reach])}
    </div>
  );
}
