// The queued messages above the chat's composer.
import type { QueuedMessage } from "../../shared/types.ts";
import { apiFetch } from "../api.ts";
import { takesMessage, useAgentWrite } from "../hooks/useCan.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { useDispatch } from "../store.tsx";
import {
  armedConfirmLook,
  secondaryBorder,
  secondaryFill,
} from "../components/dialog-styles.ts";
import { AskLink, askAnswerText } from "./ask-link.tsx";
import { fillTakenBackAnswer, givesAnswerBack } from "./ask-take-back.ts";
import { SenderDevice, messagingSenderLabel } from "./message-sender.tsx";
import { QueueChipText } from "./QueueChipText.tsx";
import { sendQueueNow } from "./send-now.ts";
import { offUnless } from "./composer-off.ts";

// Above a phone's keyboard the list gives way down to about one message, with
// the header (20) and the gap (6) on top of it.
const PHONE_LIST_MIN_HEIGHT = 44;
const PHONE_MIN_HEIGHT = 20 + 6 + PHONE_LIST_MIN_HEIGHT;

export function QueueChips({
  queue,
  agentId,
  isMobile,
}: {
  queue: QueuedMessage[];
  agentId: string;
  isMobile?: boolean;
}) {
  const i18n = useI18n();
  const dispatch = useDispatch();
  const write = useAgentWrite(agentId);
  const canSend = takesMessage(write);
  // A removed message's text is lost: the x asks first, except on an answer
  // to an ask, which it gives back. Before the early return, so the hooks
  // keep their order.
  const removeStep = useConfirmStep();
  if (queue.length === 0) return null;
  return (
    <div
      data-composer-off={canSend ? undefined : ""}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        marginBottom: 8,
        minHeight: isMobile ? PHONE_MIN_HEIGHT : undefined,
        // Before an ask the member opened: its reply field needs the space.
        flexShrink: isMobile ? 4 : undefined,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span
          style={{
            fontSize: isMobile ? 11 : 10,
            fontWeight: 600,
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.05em",
          }}
        >
          {i18n.t("logView.queue.count", { count: queue.length })}
        </span>
        <button
          {...offUnless(write === "all")}
          onClick={() => sendQueueNow(agentId)}
          style={{
            padding: "2px 10px",
            borderRadius: 4,
            border: "1px solid var(--green)",
            background: "var(--green-text)",
            color: "var(--bg-base)",
            fontSize: 11,
            fontWeight: 600,
            cursor: "pointer",
          }}
          title={i18n.t("logView.queue.flushHint")}
        >
          {i18n.t("logView.queue.flushNow")}
        </button>
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          // Keep the textarea reachable when many messages are queued. The cap
          // is 50 server-side so this can grow tall; constrain and scroll.
          maxHeight: isMobile ? 200 : 240,
          minHeight: isMobile ? PHONE_LIST_MIN_HEIGHT : undefined,
          overflowY: "auto",
        }}
      >
        {queue.map((msg) => {
          // Not-from-a-human, which is what the styling below distinguishes: an
          // agent or one of this agent's own apps.
          const isAgent = msg.sender.kind !== "user";
          // The same four sender shapes a delivered message shows, so they
          // read from the same common.sender.* keys the card uses.
          const label =
            msg.sender.kind === "agent"
              ? i18n.t("common.sender.agentInRoom", {
                  name: msg.sender.agentName,
                  room: msg.sender.roomName,
                })
              : msg.sender.kind === "cronjob"
                ? i18n.t("common.sender.cronjob", {
                    name: msg.sender.cronjobName,
                  })
                : msg.sender.kind === "app"
                  ? i18n.t("common.sender.app", { name: msg.sender.appName })
                  : msg.sender.kind === "webhook"
                    ? i18n.t("common.sender.webhook", {
                        name: msg.sender.webhookName,
                      })
                    : msg.sender.kind === "messaging"
                      ? messagingSenderLabel(
                          i18n,
                          msg.sender.routeName,
                          msg.sender.app,
                        )
                      : msg.sender.username || i18n.t("common.you");
          // A member's device keeps its own case after the shouted name; a
          // device without a name shows nothing (task 0a911d08).
          const device =
            msg.sender.kind === "user" && msg.sender.username
              ? msg.sender.device
              : undefined;
          const attachmentCount = msg.attachments?.length ?? 0;
          const givesBack = givesAnswerBack(msg);
          return (
            <div
              key={msg.id}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "6px 10px",
                borderRadius: 8,
                background: isAgent ? "var(--bg-base)" : "var(--bg-hover)",
                border: `1px ${isAgent ? "dashed" : "solid"} var(--border-medium)`,
                fontSize: isMobile ? 13 : 12,
                fontFamily: "var(--font-ui)",
                color: "var(--text-secondary)",
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  {...noTranslate()}
                  style={{
                    fontSize: isMobile ? 11 : 10,
                    fontWeight: 600,
                    color: isAgent ? "var(--text-muted)" : "var(--accent-text)",
                    marginBottom: 2,
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    fontStyle: isAgent ? "italic" : "normal",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {i18n.rich("logView.queue.chip", {
                    label: (
                      <>
                        {label}
                        <SenderDevice device={device} />
                      </>
                    ),
                  })}
                </div>
                {/* An answer to an ask says so, as the sent message will. */}
                {msg.ask && <AskLink ask={msg.ask} isMobile={isMobile} />}
                {msg.text && (
                  <QueueChipText
                    text={askAnswerText(i18n.t, msg.ask, msg.text)}
                    isMobile={isMobile}
                  />
                )}
                {attachmentCount > 0 && (
                  <div
                    style={{
                      fontSize: isMobile ? 11 : 10,
                      color: "var(--text-muted)",
                      marginTop: msg.text ? 4 : 0,
                      fontStyle: "italic",
                    }}
                  >
                    📎 {i18n.tn("logView.queue.attachments", attachmentCount)}
                  </div>
                )}
              </div>
              <button
                {...(givesBack ? {} : removeStep.bind(msg.id))}
                disabled={!canSend}
                onClick={() => {
                  const remove = () => {
                    apiFetch("DELETE", `/api/agents/${agentId}/queue/${msg.id}`)
                      .then(() => {
                        if (givesBack) fillTakenBackAnswer(msg, dispatch);
                      })
                      .catch(() => {});
                  };
                  if (givesBack) remove();
                  else removeStep.confirm(msg.id, remove);
                }}
                style={{
                  background: secondaryFill,
                  border: secondaryBorder,
                  borderRadius: 4,
                  color: "var(--text-dim)",
                  cursor: "pointer",
                  padding: "1px 6px",
                  fontSize: 16,
                  lineHeight: 1,
                  flexShrink: 0,
                  // Armed, it widens to the left: the row's right edge, and
                  // the pointer on the x, stay where they were.
                  ...(removeStep.armed === msg.id
                    ? {
                        ...armedConfirmLook,
                        padding: "2px 8px",
                        borderRadius: 4,
                        fontSize: 11,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                      }
                    : {}),
                }}
                title={i18n.t("logView.queue.cancel")}
              >
                {removeStep.armed === msg.id
                  ? i18n.t("common.confirmQuestion")
                  : "×"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
