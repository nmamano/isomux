// The agent of a Gmail route passes an email on to an agent that it may write
// to first. It names the email and the other agent and adds no words: an email
// could tell it what to write. The server reads the email at Google again, as
// Isomux stores no email's text.

import { GMAIL_APP, type GmailRoute } from "../../shared/gmail.ts";
import { formatMessagingSenderPrefix } from "../../shared/identity.ts";
import type {
  FoundMessage,
  MessageLog,
  MessageNote,
} from "../messaging/message-log.ts";
import type {
  MessagingAppPassOn,
  MessagingPassOnBody,
  MessagingReplyFailure,
} from "../messaging/replies.ts";
import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { buildGmailBlocks } from "./block.ts";
import type { GmailRoutes } from "./routes.ts";
import { GMAIL_PLACE, type GmailSupervisor } from "./supervisor.ts";

export interface GmailPassOnDeps {
  routes: Pick<GmailRoutes, "rowMember" | "rows" | "check">;
  email: GmailSupervisor["email"];
  log: Pick<MessageLog, "find">;
  // Queues the block to the agent; false when the agent refused it.
  deliver(
    userId: string,
    route: GmailRoute,
    text: string,
    notes: MessageNote[],
  ): boolean;
  memberName(userId: string): string;
  agentName(agentId: string): string;
  // Whether the agent may write to the other one first (mayWriteFirst).
  mayPassTo(fromAgentId: string, toAgentId: string): boolean | PolicyFailure;
}

// A pass-on that may go out now.
interface Allowed {
  ok: true;
  userId: string;
  route: GmailRoute;
  messageId: string;
  // The other agent, and its place in the log.
  to: string;
  place: string;
  // The email's row of the delivery to the caller.
  first: FoundMessage;
}

const no = (
  status: MessagingReplyFailure["status"],
  code: string,
  error: string,
): MessagingReplyFailure => ({ ok: false, status, code, error });
const unchecked = ({ failure }: PolicyFailure) =>
  no(500, failure, "Isomux could not check the route");
const arrived = (row: FoundMessage | null) =>
  row?.result === "waiting" || row?.result === "delivered";

// The log's row of an email that this route gave this agent, else null: no other
// one of the mailbox, and none that another agent passed to it.
export function emailOfRoute(
  log: Pick<MessageLog, "find">,
  userId: string,
  route: Pick<GmailRoute, "id">,
  agentId: string,
  messageId: string,
): FoundMessage | null {
  const row = log.find(userId, GMAIL_APP, GMAIL_PLACE, messageId);
  return row?.routeId === route.id && row.agentId === agentId && arrived(row)
    ? row
    : null;
}

export function createGmailPassOn(deps: GmailPassOnDeps): MessagingAppPassOn {
  const { routes, log } = deps;

  function check(
    agentId: string,
    routeId: string,
    body: MessagingPassOnBody,
  ): Allowed | MessagingReplyFailure {
    const userId = routes.rowMember(agentId, routeId);
    const route =
      userId === null
        ? undefined
        : routes.rows(userId).find((r) => r.id === routeId);
    if (userId === null || !route) return no(404, "not_found", "no such route");
    const dead = route.dead ?? routes.check(userId, route);
    if (isPolicyFailure(dead)) return unchecked(dead);
    if (dead)
      return no(
        409,
        "messaging_route_dead",
        "this route no longer delivers: ask its member to change it",
      );
    const { messageId, agentId: to } = body;
    if (typeof messageId !== "string" || typeof to !== "string")
      return no(400, "invalid_field", "messageId and agentId are required");
    if (to === agentId)
      return no(400, "invalid_field", "agentId must be another agent");
    const allowed = deps.mayPassTo(agentId, to);
    if (isPolicyFailure(allowed)) return unchecked(allowed);
    if (!allowed)
      return no(
        403,
        "messaging_pass_on_agent",
        "there is no such agent, or you may not write to it first",
      );
    const first = emailOfRoute(log, userId, route, agentId, messageId);
    if (!first)
      return no(
        404,
        "messaging_email_not_found",
        "you got no email with this id from this route",
      );
    const place = `pass:${to}`;
    if (arrived(log.find(userId, GMAIL_APP, place, messageId)))
      return no(
        409,
        "messaging_already_passed_on",
        "you passed this email to that agent already",
      );
    return { ok: true, userId, route, messageId, to, place, first };
  }

  return {
    async passOn(agentId, routeId, body) {
      const before = check(agentId, routeId, body);
      if (!before.ok) return before;
      const email = await deps.email(before.userId, before.messageId);
      if (email === "gone")
        return no(
          404,
          "messaging_email_gone",
          "this email is no longer in the mailbox",
        );
      if (email === "no_contact")
        return no(
          502,
          "messaging_gmail_unavailable",
          "Isomux cannot read the mailbox now: try again later",
        );
      // Google took a while. From here to the delivery nothing waits, so two
      // calls deliver an email once.
      const now = check(agentId, routeId, body);
      if (!now.ok) return now;
      const { userId, route, messageId, to, place, first } = now;
      const { at, sender, subject } = first;
      const passedBy = deps.agentName(agentId);
      const [block] = buildGmailBlocks({
        memberName: deps.memberName(userId),
        // The time that the first agent saw: Google can give two.
        emails: [{ ...email, receivedAt: at }],
        reservedChars:
          formatMessagingSenderPrefix(GMAIL_APP, route.name).length + 1,
        passedBy,
      });
      const queued = deps.deliver(
        userId,
        { ...route, agentId: to },
        block.text,
        [
          {
            place,
            key: messageId,
            messageId,
            at,
            role: "message",
            sender,
            subject,
            passedBy,
          },
        ],
      );
      return queued
        ? { ok: true, agentName: deps.agentName(to) }
        : no(
            409,
            "messaging_pass_on_refused",
            "that agent takes no messages now: its queue is full, or it is stopped",
          );
    },
  };
}
