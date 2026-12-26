// Who sent a chat message, and how its bubble names them: a member, a device,
// a messaging app, a call or another agent.
import { isApiTokenDevice } from "../../shared/identity.ts";
import { messagingAppName } from "../../shared/messaging.ts";
import { useI18n } from "../i18n.tsx";
import type { Translator } from "../../shared/i18n/translate.ts";
import { PhoneIcon } from "../components/PhoneIcon.tsx";

// Who sent a `user_message`, from the metadata the server stamped on it - and
// whether that sender is a HUMAN, which is what the styling and the edit
// affordance key on.
//
// A user_message is not always a person. Three kinds of sender reach an agent
// through the same queue and land in the same log: a member typing, another agent
// (sender_agent_*), and one of the agent's own apps (sender_app_name). The
// authority distinction has to survive the chip becoming a log entry, because
// the log is what anyone reads afterwards - and editing someone else's message
// is a human affordance, so a non-human sender's message is not editable.
export function senderIsHuman(
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (
    metadata?.sender_agent_name ||
    metadata?.sender_app_name ||
    metadata?.sender_cronjob_name ||
    metadata?.sender_webhook_name ||
    metadata?.sender_messaging_route_name
  )
    return false;
  // A personal API token is the human's authority, but the message came from a
  // script rather than the composer, so it reads as machine-sent (and is not
  // editable) like the app, agent and cron senders above.
  return !isApiTokenDevice(metadata?.device as string | undefined);
}

// Whether a message carries the viewer's name (trim, any case). False when
// the viewer has no name (an office without sign-in) or the message has none.
export function isViewerMessage(
  metadata: Record<string, unknown> | undefined,
  self: string | null | undefined,
): boolean {
  const me = self?.trim().toLowerCase();
  if (!me) return false;
  const username = metadata?.username as string | undefined;
  return username?.trim().toLowerCase() === me;
}

// The device part of a member's sender label ("Windows", or an app widget's
// app, page and title), after the name. The header shouts the name in caps;
// the device keeps the case it was sent in (task 0a911d08).
export function SenderDevice({ device }: { device?: string }) {
  if (!device) return null;
  return (
    <>
      {" "}
      <span
        style={{
          textTransform: "none",
          letterSpacing: "normal",
          fontWeight: 400,
          color: "var(--text-muted)",
        }}
      >
        ({device})
      </span>
    </>
  );
}

// Marks a message that was said on a call with the agent.
export function CallMark() {
  const { t } = useI18n();
  const label = t("call.mark");
  return (
    <span
      data-call-mark=""
      role="img"
      aria-label={label}
      title={label}
      style={{
        display: "inline-flex",
        marginLeft: 6,
        verticalAlign: "middle",
        color: "var(--text-muted)",
      }}
    >
      <PhoneIcon size={12} />
    </span>
  );
}

// A messaging contact's chip: the row's name and the app's display name. An
// app this release does not know (a later release queued it) shows the name
// alone, never the raw id.
export function messagingSenderLabel(
  i18n: Translator,
  name: string,
  app: string | undefined,
): string {
  const appName = app === undefined ? undefined : messagingAppName(app);
  return appName
    ? i18n.t("common.sender.messaging", { name, app: appName })
    : name;
}

export function describeMessageSender(
  i18n: Translator,
  metadata: Record<string, unknown> | undefined,
): { label: string | undefined; device?: string; fromHuman: boolean } {
  const senderAgentName = metadata?.sender_agent_name as string | undefined;
  const senderAgentRoom = metadata?.sender_agent_room as string | undefined;
  const senderAppName = metadata?.sender_app_name as string | undefined;
  if (senderAgentName) {
    return {
      label: senderAgentRoom
        ? i18n.t("common.sender.agentInRoom", {
            name: senderAgentName,
            room: senderAgentRoom,
          })
        : i18n.t("common.sender.agent", { name: senderAgentName }),
      fromHuman: false,
    };
  }
  // An app messaging the agent that built it. Same treatment as an agent sender,
  // for a stronger reason: an app is unattended code, so a reader scrolling back
  // must never take its message for the member asking for something.
  if (senderAppName) {
    return {
      label: i18n.t("common.sender.app", { name: senderAppName }),
      fromHuman: false,
    };
  }
  // A scheduled job. Unattended like an app, and it carries no human's
  // authority: without this arm a cron alert renders as the reader's own
  // message ("YOU"), which is exactly the misattribution above.
  const senderCronjobName = metadata?.sender_cronjob_name as string | undefined;
  if (senderCronjobName) {
    return {
      label: i18n.t("common.sender.cronjob", {
        name: senderCronjobName,
      }),
      fromHuman: false,
    };
  }
  // A delivery from an outside service. Not a member, and its JSON is the
  // sender's data, so it must never read as the reader's own message.
  const senderWebhookName = metadata?.sender_webhook_name as string | undefined;
  if (senderWebhookName) {
    return {
      label: i18n.t("common.sender.webhook", { name: senderWebhookName }),
      fromHuman: false,
    };
  }
  // A member's messaging contact, by the name of the member's row. The member
  // is the row's owner, not the sender.
  const senderMessagingName = metadata?.sender_messaging_route_name as
    string | undefined;
  if (senderMessagingName) {
    return {
      label: messagingSenderLabel(
        i18n,
        senderMessagingName,
        metadata?.sender_messaging_app as string | undefined,
      ),
      fromHuman: false,
    };
  }
  // The name and the device apart, so the header can shout only the name. A
  // device without a name shows nothing, as in formatIdentity.
  const username = (metadata?.username as string | undefined) || undefined;
  const device = username
    ? (metadata?.device as string | undefined) || undefined
    : undefined;
  return {
    label: username,
    ...(device ? { device } : {}),
    fromHuman: senderIsHuman(metadata),
  };
}
