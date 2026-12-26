// An agent's edit or delete of a message it posted on its Discord or
// Telegram route (task bf6e1771). One flow for both apps; each app gives its
// checks and its calls (ChangeApp).
//
// The checks run in this order: the route is the caller's and can answer
// (gate), the message is in the list of posted messages (posted.ts) as the
// caller's, by the bot of now, in the route's chat, then the new text, the
// bot's connection and the place. A place that needs a lookup waits for it,
// and every check then runs again. Then, by the route's reply mode:
//   bot  - the change goes to the app at once. An edit counts in the route's
//          limit of posts; a delete does not, so an agent at its limit can
//          still take back a message
//   ask  - an Inbox ask that shows the texts; the member's press runs every
//          check again and also needs the message to be as the card showed it
//
// An edit's new text is saved as pending before the call, so the list never
// says a wrong text for sure after a lost answer or a restart. One change
// per message is on its way at a time. A change can be tried again: it sets
// a text or removes a message, so twice is once.

import type { AskEntry } from "../../shared/types.ts";
import type { MessagingChangeDraft } from "../../shared/messaging.ts";
import type { AskStore } from "../asks.ts";
import type { PostedMessage, PostedStore } from "./posted.ts";
import {
  quoteDraft,
  type MessagingAnswerInput,
  type MessagingAnswerResult,
  type MessagingAppChanges,
  type MessagingChange,
  type MessagingReplyFailure,
  type SentEarlier,
} from "./replies.ts";
import type { RouteLimits } from "./route-limits.ts";
import type { SentIds } from "./sent-ids.ts";

export const EDIT_OPTION = "Edit message";
export const DONT_EDIT_OPTION = "Don't edit";
export const DELETE_OPTION = "Delete message";
export const DONT_DELETE_OPTION = "Don't delete";

type Kind = MessagingChange["kind"];

const WORDS = {
  edit: { yes: EDIT_OPTION, no: DONT_EDIT_OPTION, done: "Edited" },
  delete: { yes: DELETE_OPTION, no: DONT_DELETE_OPTION, done: "Deleted" },
} as const;

// How a change call ended in the app.
export type ChangeEnd =
  | { end: "done" }
  // The message is not in the app any more.
  | { end: "gone" }
  // The app refused it; the same call fails again. `why` completes "refused
  // the edit: ...".
  | { end: "refused"; why: string }
  | { end: "rate_limited" }
  | { end: "unauthorized" }
  // The bot is not connected, or not the one that posted the message.
  | { end: "not_linked" }
  // Nothing went out, and another try can work.
  | { end: "failed"; error: string }
  // No answer, or a failure in the app: it may have gone through.
  | { end: "unknown" };

export type ChangeFailure = Exclude<ChangeEnd, { end: "done" }>;

export interface ChangeRoute {
  id: string;
  name: string;
  replyMode: "bot" | "read" | "ask";
}

export interface ChangeApp<R extends ChangeRoute> {
  // As a draft names it (entry.messaging.app).
  app: string;
  name: string;
  posted: PostedStore;
  asks: Pick<AskStore, "create">;
  sent: SentIds;
  limits: RouteLimits;
  // The route when it is the agent's, live and not read only.
  gate(
    agentId: string,
    routeId: string,
  ): { ok: true; userId: string; route: R } | MessagingReplyFailure;
  routeName(userId: string, routeId: string): string | undefined;
  // The route's bot of now, and the chat its messages must be in when the
  // route has one chat. Null when there is no bot.
  bot(userId: string, route: R): { botId: string; place?: string } | null;
  // Whether the bot can act now.
  live(userId: string, route: R): boolean;
  // The most characters of a new text, with the route's prefix taken off.
  room(route: R, withFiles: boolean): number;
  // Where the message is, for the card, or null when the route does not
  // cover the place now.
  place(userId: string, route: R, message: PostedMessage): string | null;
  // Looks up a place that is not known yet. Null when it ended, whatever it
  // found; an end that is a failure when it did not.
  lookup?(
    userId: string,
    route: R,
    message: PostedMessage,
  ): Promise<ChangeFailure | null>;
  // They never throw.
  edit(
    userId: string,
    route: R,
    message: PostedMessage,
    text: string,
  ): Promise<ChangeEnd>;
  remove(userId: string, route: R, message: PostedMessage): Promise<ChangeEnd>;
}

export interface MessageChanges extends MessagingAppChanges {
  // The member's answer to a card of a change (entry.messaging.change).
  answer(
    entry: AskEntry,
    input: MessagingAnswerInput,
    beforeSend: () => void,
  ): Promise<MessagingAnswerResult>;
}

type Failure = MessagingReplyFailure;
type Reader = "agent" | "member";

const fail = (
  status: Failure["status"],
  code: string,
  error: string,
): Failure => ({ ok: false, status, code, error });

const isKind = (v: string): v is Kind => v === "edit" || v === "delete";

const firstLine = (text: string) => text.split(/\r?\n/, 1)[0].trim();

const sameWords = (text: string, option: string | undefined) =>
  option !== undefined &&
  firstLine(text).toLowerCase() === option.toLowerCase();

// The card: what goes out first, then what the message shows now.
function cardPrompt(
  appName: string,
  where: string,
  change: { kind: Kind; text: string },
  message: PostedMessage,
): string {
  const pending = message.pending ?? [];
  const now = [message.text, ...pending].map(quoteDraft).join("\n\n");
  const unsure =
    pending.length > 0
      ? "An earlier edit got no answer, so the message shows one of these:"
      : null;
  if (change.kind === "edit")
    return `Edit a ${appName} message on ${where}. New text:\n\n${quoteDraft(change.text)}\n\n${unsure ?? "Text now:"}\n\n${now}`;
  const files = message.files ? " Its files are deleted too." : "";
  return `Delete a ${appName} message on ${where}.${files}${unsure ? ` ${unsure}` : ""}\n\n${now}`;
}

const notLinked = (appName: string, reader: Reader): Failure =>
  fail(
    502,
    "messaging_not_linked",
    reader === "member"
      ? `The ${appName} bot is not connected. Check Integrations › Messaging, then try again.`
      : `The ${appName} bot is not connected right now. Try again in a few minutes, and tell the member if it still fails.`,
  );

// A change that did not go through, for the agent or for the member at
// their press.
function endFailure(
  appName: string,
  kind: Kind,
  end: ChangeFailure,
  reader: Reader,
): Failure {
  if (end.end === "rate_limited")
    return fail(
      429,
      "too_many_sends",
      `${appName} is limiting this bot. Wait a minute, then try again.`,
    );
  if (end.end === "unknown")
    return fail(
      504,
      "messaging_send_unknown",
      `${appName} did not confirm the ${kind}, so it may have gone through. It is safe to try again.`,
    );
  if (end.end === "unauthorized")
    return fail(
      502,
      "messaging_not_linked",
      reader === "member"
        ? `${appName} refused the bot's token. Check Integrations › Messaging, then try again.`
        : `${appName} refused the bot's token. Tell the member to check Integrations › Messaging.`,
    );
  if (end.end === "not_linked") return notLinked(appName, reader);
  if (end.end === "failed")
    return fail(502, "messaging_send_failed", end.error);
  if (end.end === "gone")
    return fail(
      409,
      "messaging_message_gone",
      `the message is no longer in ${appName}`,
    );
  return fail(
    502,
    "messaging_change_refused",
    `${appName} refused the ${kind}: ${end.why}.`,
  );
}

export function createMessageChanges<R extends ChangeRoute>(
  app: ChangeApp<R>,
): MessageChanges {
  // The messages with a change on its way, by member, route and message.
  const onTheirWay = new Set<string>();

  interface Checked {
    ok: true;
    userId: string;
    route: R;
    message: PostedMessage;
  }

  // Every check up to the place. The place comes after it (placeNow).
  function check(
    agentId: string,
    routeId: string,
    change: MessagingChange,
    reader: Reader,
  ): Checked | Failure {
    const gate = app.gate(agentId, routeId);
    if (!gate.ok) return gate;
    const { userId, route } = gate;
    const bot = app.bot(userId, route);
    const message = bot
      ? app.posted.find(userId, {
          routeId,
          messageId: change.messageId,
          agentId,
          ...bot,
        })
      : null;
    if (bot && !message)
      return fail(
        404,
        "messaging_message_unknown",
        "you can change only messages you posted on this route, and Isomux does not have this one in its list of them",
      );
    if (change.kind === "edit") {
      const room = app.room(route, message?.files === true);
      const { text } = change;
      if (typeof text !== "string" || text.trim() === "" || text.length > room)
        return fail(
          400,
          "invalid_text",
          `text must be 1 to ${room} characters`,
        );
    }
    if (!message || !app.live(userId, route))
      return notLinked(app.name, reader);
    return { ok: true, userId, route, message };
  }

  // The checks with the place, which can need a lookup in the app.
  async function checkPlace(
    agentId: string,
    routeId: string,
    change: MessagingChange,
    reader: Reader,
  ): Promise<(Checked & { where: string }) | Failure> {
    let checked = check(agentId, routeId, change, reader);
    if (!checked.ok) return checked;
    let where = app.place(checked.userId, checked.route, checked.message);
    if (where === null && app.lookup) {
      const { userId, route, message } = checked;
      const end = await app.lookup(userId, route, message);
      if (end) return endFailure(app.name, change.kind, end, reader);
      checked = check(agentId, routeId, change, reader);
      if (!checked.ok) return checked;
      where = app.place(checked.userId, checked.route, checked.message);
    }
    if (where === null)
      return fail(
        409,
        "messaging_route_gone",
        "the message is in a channel that this route no longer covers, or that the bot cannot see",
      );
    return { ...checked, where };
  }

  // The change, from the look for another one on its way to the app's answer
  // and the write after it. beforeCall runs right before the call; a throw
  // stops it.
  async function apply(
    { userId, route, message }: Checked,
    change: { kind: Kind; text: string },
    beforeCall: () => void,
    reader: Reader,
  ): Promise<{ ok: true } | Failure> {
    const id = message.ids[0];
    const key = `${userId}\n${route.id}\n${id}`;
    if (onTheirWay.has(key))
      return fail(
        409,
        "messaging_change_in_flight",
        "Another change to this message is on its way. Try again in a moment.",
      );
    onTheirWay.add(key);
    try {
      const edit =
        change.kind === "edit"
          ? app.posted.beginEdit(userId, route.id, id, change.text)
          : null;
      if (change.kind === "edit" && !edit)
        return fail(
          500,
          "messaging_change_not_saved",
          "Isomux could not save the new text, so nothing went out. Try again.",
        );
      try {
        beforeCall();
      } catch (error) {
        edit?.refused();
        throw error;
      }
      const res = edit
        ? await app.edit(userId, route, message, change.text)
        : await app.remove(userId, route, message);
      if (res.end === "done" && edit) edit.done();
      else if (res.end === "done" || res.end === "gone")
        app.posted.remove(userId, route.id, id);
      else if (res.end !== "unknown") edit?.refused();
      return res.end === "done" || (res.end === "gone" && !edit)
        ? { ok: true }
        : endFailure(app.name, change.kind, res, reader);
    } finally {
      onTheirWay.delete(key);
    }
  }

  return {
    async change(agentId, routeId, change) {
      const checked = await checkPlace(agentId, routeId, change, "agent");
      if (!checked.ok) return checked;
      const { userId, route, message, where } = checked;
      const { kind, messageId } = change;
      // check() let through a string only.
      const text = change.kind === "edit" ? (change.text as string) : "";

      if (route.replyMode === "ask") {
        const capped = app.limits.drafts(agentId, routeId);
        if (capped) return capped;
        const draft: MessagingChangeDraft = {
          kind,
          messageId,
          oldText: message.text,
          ...(message.pending ? { oldPending: message.pending } : {}),
        };
        const made = app.asks.create({
          agentId,
          memberUserId: userId,
          prompt: cardPrompt(app.name, where, { kind, text }, message),
          options: [WORDS[kind].yes, WORDS[kind].no],
          messaging: { app: app.app, routeId, text, change: draft },
        });
        if (!made.ok)
          return fail(429, "too_many_asks", "you have too many open asks");
        return { ok: true, askId: made.entry.id };
      }

      if (kind === "edit") {
        const capped = app.limits.sends(userId, routeId);
        if (capped) return capped;
      }
      const done = await apply(
        checked,
        { kind, text },
        // A try counts, as a post does.
        () => {
          if (kind === "edit") app.limits.count(userId, routeId);
        },
        "agent",
      );
      if (!done.ok) return done;
      return {
        ok: true,
        status: kind === "edit" ? "edited" : "deleted",
        messageId,
      };
    },

    async answer(entry, input, beforeSend) {
      const draft = entry.messaging;
      const userId = entry.memberUserId;
      const change = draft?.change;
      if (!draft || !userId || !change)
        throw new Error("not a draft of a message change");
      const { messageId } = change;
      const { routeId } = draft;
      const label = JSON.stringify(
        app.routeName(userId, routeId) ?? "the route",
      );
      const what = `your ${app.name} message ${messageId} on ${label}`;
      const words = input.text?.trim() ?? "";

      // A kind that a later release wrote: a no closes the card, and its yes
      // can do nothing here. Never a new message with the draft's text.
      if (!isKind(change.kind)) {
        const yes = sameWords(input.text ?? "", entry.options?.[0]);
        if (!input.dismissed && input.tag === undefined && yes)
          return {
            kind: "fail",
            status: 409,
            code: "messaging_change_unknown",
            error:
              "This version of Isomux cannot make this change. Update Isomux, or dismiss this ask.",
          };
        return {
          kind: "deliver",
          outcome: outcomeOf(input),
          text:
            `Not changed: the member did not approve the change of ${what}.` +
            (words ? ` Their words: ${words}` : ""),
        };
      }

      const { kind } = change;
      const { yes, done } = WORDS[kind];
      const not = `Not ${done.toLowerCase()}`;
      // An earlier press may have gone through; with the ask among the sent
      // ids, it did.
      const key = `ask:${entry.id}`;
      const ring = app.sent.of(userId);
      const maybe = draft.mayHaveGoneOut === true;
      const earlier: SentEarlier = ring.has(key)
        ? "out"
        : maybe
          ? "maybe"
          : "no";
      const opening =
        earlier === "out"
          ? `${done}: the member pressed ${yes} on ${what} earlier.`
          : `May have been ${done.toLowerCase()}: the member pressed ${yes} on ${what} earlier.`;

      if (input.dismissed || input.tag || !sameWords(input.text ?? "", yes)) {
        const theirs = words ? ` Their words: ${words}` : "";
        const outcome = outcomeOf(input);
        const say = (text: string): MessagingAnswerResult => ({
          kind: "deliver",
          outcome,
          text,
        });
        if (input.tag === "rewrite" && !input.dismissed)
          return say(
            (earlier === "no"
              ? `${not}: the member asked you to rewrite the ${kind} of ${what}`
              : `${opening} The member then asked you to rewrite it`) +
              (words ? `: ${words}` : " in plain words") +
              `. Draft the ${kind} of message ${messageId} again on route ${routeId}.`,
          );
        if (outcome === "postponed")
          return say(
            (earlier === "no"
              ? `${not}: the member postponed the ${kind} of ${what}.`
              : `${opening} The member then postponed it.`) + theirs,
          );
        return say(
          (earlier === "no"
            ? `${not}: the member did not approve the ${kind} of ${what}.`
            : `${opening} The member then did not press it again.`) + theirs,
        );
      }

      const note = (input.text ?? "").split(/\r?\n/).slice(1).join("\n").trim();
      const doneAnswer: MessagingAnswerResult = {
        kind: "deliver",
        outcome: "replied",
        text:
          (kind === "edit"
            ? `Edited: ${what} has the new text.`
            : `Deleted: ${what} is gone.`) +
          (note ? ` The member added: ${note}` : ""),
        sent: true,
      };
      // Done already: say so again.
      if (earlier === "out") return doneAnswer;

      // The change cannot go through any more: the card closes. `why` is for
      // the agent, `reason` for the member.
      const refused = (
        code: string,
        why: string,
        reason: string,
      ): MessagingAnswerResult => ({
        kind: "deliver",
        outcome: "replied",
        text: maybe
          ? `${opening} It cannot go out again, because ${why}.`
          : `${not}: ${what} did not change, because ${why}.`,
        refusal: {
          status: 409,
          code,
          error: maybe
            ? `${not} again: ${reason} The earlier try may have gone through.`
            : `${not}: ${reason}`,
        },
      });
      const failed = (failure: Failure): MessagingAnswerResult => {
        const { code, status, error } = failure;
        if (code === "messaging_message_unknown")
          return refused(
            code,
            "Isomux does not have it in its list of your messages any more",
            "Isomux does not have this message in its list any more.",
          );
        if (code === "messaging_message_gone")
          return refused(
            code,
            `it is no longer in ${app.name}`,
            `the message is no longer in ${app.name}.`,
          );
        if (code === "invalid_text")
          return refused(
            "messaging_text_too_long",
            "with the route's prefix the new text is too long now",
            "with the route's prefix, the new text is too long now.",
          );
        if (
          code === "not_found" ||
          code === "messaging_route_dead" ||
          code === "messaging_read_only" ||
          code === "messaging_route_gone"
        )
          return refused(
            "messaging_route_gone",
            code === "messaging_route_gone"
              ? "its place no longer goes to that route, or the bot cannot see it"
              : "that route no longer reaches you",
            "this chat no longer goes to the agent that wrote the message.",
          );
        return {
          kind: "fail",
          status:
            status === 409 || status === 500 || status === 504 ? status : 502,
          code,
          error,
        };
      };

      const { text } = draft;
      const checked = await checkPlace(
        entry.agentId,
        routeId,
        kind === "edit" ? { kind, messageId, text } : { kind, messageId },
        "member",
      );
      if (!checked.ok) return failed(checked);
      if (checked.userId !== userId)
        return failed(fail(404, "not_found", "no such route"));
      if (!asShown(checked.message, change, kind === "edit" ? text : null))
        return refused(
          "messaging_message_changed",
          "its text is not the one that the member's card showed",
          "the message changed after this card opened.",
        );
      const applied = await apply(
        checked,
        { kind, text },
        beforeSend,
        "member",
      );
      if (!applied.ok) return failed(applied);
      app.sent.add(userId, [key]);
      return doneAnswer;
    },
  };
}

const outcomeOf = (
  input: MessagingAnswerInput,
): "replied" | "dismissed" | "postponed" =>
  input.dismissed
    ? "dismissed"
    : input.tag === "postpone"
      ? "postponed"
      : "replied";

// Whether the message can show only what the card showed. The card's own new
// text can wait among the pending ones: an earlier press of this card.
function asShown(
  message: PostedMessage,
  change: MessagingChangeDraft,
  own: string | null,
): boolean {
  const others = (texts: string[] | undefined) =>
    new Set((texts ?? []).filter((t) => t !== own));
  const now = others(message.pending);
  const shown = others(change.oldPending);
  return (
    message.text === change.oldText &&
    now.size === shown.size &&
    [...now].every((t) => shown.has(t))
  );
}
