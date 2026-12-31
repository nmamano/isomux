// The member's own apps that report their messages (POST /api/app/messages),
// under the messaging apps of the Messages page (task eea114cc): how each one
// stands and its chats. An app owns its chats, so nothing here changes them.
// No section without such an app.

import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import type { MessageSourcesResult } from "../../shared/message-log.ts";
import {
  ChatRow,
  SourceChats,
  SourceHead,
  type SectionProps,
} from "./message-parts.tsx";
import { appSourceState, type Answer } from "./messages-data.ts";
import { errorText, flatCard } from "./kit.tsx";

export function AppSources({
  sources,
  held,
  now,
  open,
  setOpen,
}: {
  sources: Answer<MessageSourcesResult>;
  // The chats of each such app when this device last showed the page.
  held: number[];
  now: number;
} & Pick<SectionProps, "open" | "setOpen">) {
  const { t } = useI18n();
  const { agents } = useAppState();
  if (sources.value === null) {
    if (held.length === 0) return null;
    if (sources.failed)
      return (
        <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
          {t("integrations.whatsapp.error.failed")}
        </p>
      );
    return held.map((chats, i) => (
      <section key={i} data-integrations-card="app" style={flatCard} aria-busy>
        <Reserved dim>
          <SourceHead app={null} source={null} open={open} setOpen={setOpen} />
          <SourceChats>
            {Array.from({ length: chats }, (_, n) => (
              <ReadOnlyChat key={n} chat={null} />
            ))}
          </SourceChats>
        </Reserved>
      </section>
    ));
  }
  return sources.value.sources.map(
    ({ id, lastAt, app }) =>
      app && (
        <section key={id} data-integrations-card="app" style={flatCard}>
          <SourceHead
            app={app.name}
            source={{
              id,
              who: t("integrations.messages.app.who"),
              state: appSourceState(app, now),
              reportedAt: app.reportedAt,
              lastAt,
            }}
            open={open}
            setOpen={setOpen}
          />
          <SourceChats>
            {app.chats.map((chat) => (
              <ReadOnlyChat
                key={chat.name}
                chat={{
                  id: `${id}:${chat.name}`,
                  name: chat.name,
                  agent:
                    agents.find((a) => a.id === chat.agentId)?.name ?? null,
                }}
              />
            ))}
          </SourceChats>
        </section>
      ),
  );
}

const ReadOnlyChat = ({
  chat,
}: {
  chat: { id: string; name: string; agent: string | null } | null;
}) => (
  <ChatRow
    chat={chat && { ...chat, more: [], right: "read" }}
    write={false}
    autoHint=""
    shellWarning={null}
  />
);
