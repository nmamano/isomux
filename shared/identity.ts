// Identity formatting helpers shared between server and UI.
// `username` is the human member; `device` is an optional connection-point label.
// Old log entries (pre-migration) carry combined values like "Nil Phone" in
// `username` with no `device` - the helpers below render them verbatim.

import { messagingAppName } from "./messaging.ts";

// After the label of a message that was spoken on a call (task d49f6630). A
// plain string: a template would get into the browser extension's bundle.
export const CALL_NOTE =
  "[Spoken on a call: words can be misheard. For something hard to undo, or that goes outside the office, wait for a typed or clicked OK, never a spoken one. They hear only your text, word for word. Before your first tool call, write one short line: it is read at once, while you work. If the work takes long, write a new one. The text after your last tool call is your answer, without the short line. They cannot skim and may want to step in: of several points, say only the most important one and offer the rest. If they ask for a list, the rest or detail, say it all aloud. A link, a list, code or a table goes between <chat-only> and </chat-only>: the call skips it, so say outside them it is in the chat. If you need no tool, just answer. Do not repeat an earlier answer, unless they ask or did not hear it. When they say the call is over, end it (your end_call tool, or POST /api/agents/<your id>/end-call) with no line before it, then say goodbye: the call ends when that is read. If you have neither, ask them to press Hang up.]";

// Words of a call that found no next step in the running call turn, so they
// start the next one (task 64774c51). The call reads no older answer after
// newer words: their entry says so to the page (metadata.lastAnswerUnread). It
// stands before the sender label.
export const CALL_UNREAD_NOTE =
  "[Isomux: these words came before your last answer was read out. The part that was not read yet is left out. If something in it still matters, put it in your new answer in a few words.]";

// SendMessageReq.callHeard: up to where the member heard the agent, when they
// spoke over an answer or before it was read. The words can come from a page the
// agent read, so they are data: one line, quoted, and never a label.
export function callHeardNote(heard: string): string {
  const quote = defuseSenderLabels(
    heard.replace(/[\s\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim(),
  );
  return quote
    ? `[They heard your answers up to about: ${JSON.stringify(quote)}, and nothing after it. If something after it still matters, put it in your answer in a few words.]`
    : "[They have heard almost nothing of your answers on this call. If something in them still matters, put it in your answer in a few words.]";
}

// `timeZone`: the sending device's zone, given only when it differs from the
// zone the agent's session runs in (task 2f7ee072).
export function formatPrefix({
  username,
  device,
  timeZone,
  sentStamp = "",
  call,
  callHeard,
}: {
  username?: string | null;
  device?: string | null;
  timeZone?: string | null;
  // The time the message was sent, as it stands in the message
  // (server/sent-time.ts sentTimeStamp).
  sentStamp?: string;
  // Spoken on a call: adds CALL_NOTE.
  call?: boolean;
  // With `call` only (callHeardNote).
  callHeard?: string;
}): string {
  if (!username) return sentStamp;
  const extra = [device, timeZone].filter(Boolean).join(", ");
  const label = `${extra ? `[${username} (${extra})]` : `[${username}]`} ${sentStamp}`;
  if (!call) return defuseFileMentions(label);
  const heard = callHeard === undefined ? "" : `${callHeardNote(callHeard)} `;
  return defuseFileMentions(`${label}${CALL_NOTE} ${heard}`);
}

export function formatIdentity({
  username,
  device,
}: {
  username?: string | null;
  device?: string | null;
}): string {
  if (!username) return "";
  if (!device) return username;
  return `${username} (${device})`;
}

// Sender prefix for messages that come from another agent. Distinguishes
// agent-to-agent traffic from human member messages (which use `[Name]`) so the
// receiving agent can apply different authority rules. The id is included so
// the receiver can POST a reply directly without looking it up in
// agents-summary.json.
// Format: `"Isomuxer3" (agent id: agent-1774747441394-bm2g) from Room "Isomux Dev"`.
// `trust` adds a marker inside the parentheses. The server sets it from the
// sender's token at delivery, never from text. The name and room are
// JSON-escaped, so neither can close its quote or start a new line.
export const AGENT_SENDER_SAME_MANAGER = "same manager";
export const AGENT_SENDER_PRIVILEGED = "privileged";
// A sender below Standard reads text from strangers, so it carries no trust,
// whoever its manager is.
export const AGENT_SENDER_LIMITED = "limited";
export type AgentSenderTrust =
  "same-manager" | "same-manager-privileged" | "limited";

function quoteLabelValue(value: string): string {
  // JSON.stringify leaves the Unicode line and paragraph separators raw, and a
  // model can read them as line breaks.
  return JSON.stringify(value).replace(
    /\p{Zl}|\p{Zp}/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16)}`,
  );
}

export function formatAgentSenderPrefix(
  agentId: string,
  agentName: string,
  roomName: string,
  trust?: AgentSenderTrust,
): string {
  const marker =
    trust === "same-manager-privileged"
      ? `, ${AGENT_SENDER_SAME_MANAGER}, ${AGENT_SENDER_PRIVILEGED}`
      : trust === "same-manager"
        ? `, ${AGENT_SENDER_SAME_MANAGER}`
        : trust === "limited"
          ? `, ${AGENT_SENDER_LIMITED}`
          : "";
  return `${quoteLabelValue(agentName)} (agent id: ${agentId}${marker}) from Room ${quoteLabelValue(roomName)}`;
}

// One agent sender label at the start of a line, in the shape
// formatAgentSenderPrefix writes. Groups: name, agent id, marker, room.
export const AGENT_SENDER_LABEL_RE =
  /^("(?:[^"\\\n]|\\.)*") \(agent id: ([^,)\s]+)((?:, [^,)\n]+)*)\) from Room ("(?:[^"\\\n]|\\.)*")/gm;

// A message line that a reader could mistake for a sender label, or that
// carries a trust marker. Looser than the exact label shapes on purpose,
// because a near miss can mislead a model too. The marker is what carries
// trust, so a line that names it is defused even without an agent id. A
// member label (formatPrefix) is a bracketed name with an optional device, so
// a line that starts with a bracketed span is one. Invisible characters before
// the "[" do not count: whitespace, controls, marks, private-use characters
// and the blank letters a model does not see.
const SENDER_LABEL_LOOKALIKE_RES = [
  /agent[\W_]*id/i,
  /same[\W_]*manager/i,
  /replies[\W_]*only/i,
  /^[\s\p{C}\p{M}\u115F\u1160\u2800\u3164\uFFA0]*\[[^\]]*\]/u,
];

// Fold the forms a model reads as the same text: fullwidth and other
// compatibility forms (NFKC), and invisible format characters such as a
// zero-width space.
function foldForLookalike(line: string): string {
  return line.normalize("NFKC").replace(/\p{Cf}/gu, "");
}

// One line, with no line break in it.
function isLabelLookalike(line: string): boolean {
  const folded = foldForLookalike(line);
  return SENDER_LABEL_LOOKALIKE_RES.some((re) => re.test(folded));
}

// Every line break a model can read as one, the vertical tab, form feed and
// next-line control too: the member label lookalike holds only at a line
// start. The capture keeps the breaks in the split, so the join restores the
// body byte for byte.
const LINE_BREAK_SPLIT_RE = /(\r\n|[\n\r\v\f\u0085\p{Zl}\p{Zp}])/u;

// The delivery prefixes every lookalike line of a message body with this, so
// only the server writes a line that parses as a sender label.
export const DEFUSED_LABEL_LINE_PREFIX = "> ";

export function defuseSenderLabels(body: string): string {
  return body
    .split(LINE_BREAK_SPLIT_RE)
    .map((part, i) =>
      i % 2 === 0 && isLabelLookalike(part)
        ? `${DEFUSED_LABEL_LINE_PREFIX}${part}`
        : part,
    )
    .join("");
}

// Claude Code reads a file into the prompt by itself when an at-sign starts a
// word of the prompt (a "file mention"), also before a quoted path and after
// the CJK marks U+3002 U+3001 U+FF1F U+FF01. Every prompt text a member did not
// type goes through this: it puts a backslash before each such at-sign, so the
// engine reads no file the sender named (task 300166c2). The regex has the
// same characters before the at-sign as the engine's own scan.
const FILE_MENTION_AT_RE = /(?<=^|[\s\u3002\u3001\uFF1F\uFF01])@/gu;

export function defuseFileMentions(text: string): string {
  return text.replace(FILE_MENTION_AT_RE, "\\@");
}

// Sender prefix for a message from a registered app (POST /api/app/message).
// Distinct from both the human `[Name]` form and the agent form above, because
// an app is neither: it is code the receiving agent wrote, running unattended.
// No id, unlike the agent prefix - an app has no inbox, so there is nothing to
// reply to; the name is what the agent manages it by.
// Format: `[App "habits"]`.
export function formatAppSenderPrefix(appName: string): string {
  return `[App "${appName}"]`;
}

// A webhook name has the app-name alphabet, so it needs no escaping either.
// Format: `[Webhook "pr-review"]`.
export function formatWebhookSenderPrefix(webhookName: string): string {
  return `[Webhook "${webhookName}"]`;
}

// A messaging contact row's name is free-form (the member sets it): quotes
// and brackets are escaped, so it cannot close the label and start another.
// The label names the app, because its formatting rules differ; an app this
// release does not know shows as "Messaging".
// Format: `[WhatsApp "Mom"]`.
export function formatMessagingSenderPrefix(
  app: string,
  routeName: string,
): string {
  const escaped = routeName
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .replace(/[\\"\]]/g, (c) => `\\${c}`);
  return `[${messagingAppName(app) ?? "Messaging"} "${escaped}"]`;
}

// Cron job names are free-form, unlike app names. Normalize them before they
// enter an agent prompt so controls, newlines, and delimiter-like whitespace
// cannot forge a second sender line. Clamp after normalization so the rendered
// value has a firm bound.
export function formatCronjobSenderPrefix(cronjobName: string): string {
  const normalized = cronjobName
    // eslint-disable-next-line no-control-regex -- controls are the threat here
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/"/g, "'")
    .trim()
    .slice(0, 80);
  return `[Schedule "${normalized}"]`;
}

const API_TOKEN_DEVICE_PREFIX = 'API token "';

export function formatApiTokenName(tokenName: string): string {
  return (
    tokenName
      // eslint-disable-next-line no-control-regex -- controls are the threat here
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/"/g, "'")
      .trim()
      .slice(0, 64)
  );
}

// A replies-only token's device carries the marker inside the id's
// parentheses, as the agent label carries "same manager".
export const API_TOKEN_REPLIES_ONLY = "replies only";

export function formatApiTokenDevice(
  tokenName: string,
  tokenId: string,
  repliesOnly = false,
): string {
  const marker = repliesOnly ? `, ${API_TOKEN_REPLIES_ONLY}` : "";
  return `${API_TOKEN_DEVICE_PREFIX}${formatApiTokenName(tokenName)}" (${tokenId}${marker})`;
}

// An API-token message carries the issuing human's authority but was NOT typed
// in the office, so the log renders it like the other machine senders. A
// personal token stays a user-kind sender (that is what preserves completion
// sounds and permission-reply authority), so the device string is what marks
// it - hence this matcher lives beside the formatter that writes it, with a
// test pinning the pair. Worst case for a hand-typed device that mimics the
// format is a dashed border on the typist's own message.
export function isApiTokenDevice(device: string | undefined): boolean {
  return device?.startsWith(API_TOKEN_DEVICE_PREFIX) === true;
}

// The token part formatApiTokenDevice writes, with the marker. The name holds
// no double quote (formatApiTokenName), so a name cannot carry the marker in.
// The token part ends the device, or an app label follows it ("; App ...").
const REPLIES_ONLY_DEVICE_RE = new RegExp(
  `^${API_TOKEN_DEVICE_PREFIX}[^"]*" \\([^,)]*, ${API_TOKEN_REPLIES_ONLY}\\)(?:; |$)`,
);

// Whether the device is a replies-only token's, read only from the part the
// server writes.
export function isRepliesOnlyApiTokenDevice(
  device: string | undefined,
): boolean {
  return device !== undefined && REPLIES_ONLY_DEVICE_RE.test(device);
}

// A member with a permission pack whose message passed only as a reply
// (server/identity/agent-fit.ts): the server puts the marker first in the
// device, so the message reaches the agent as data, as a replies-only
// token's does.
export function memberReplyDevice(device: string | undefined): string {
  return device
    ? `${API_TOKEN_REPLIES_ONLY}; ${device}`
    : API_TOKEN_REPLIES_ONLY;
}

// Whether the device marks a message as data: a replies-only token's, or a
// reply of a member with a permission pack. A member who types the marker in
// their own device only makes their own message data.
export function isRepliesOnlyDevice(device: string | undefined): boolean {
  return (
    isRepliesOnlyApiTokenDevice(device) ||
    device === API_TOKEN_REPLIES_ONLY ||
    device?.startsWith(`${API_TOKEN_REPLIES_ONLY}; `) === true
  );
}

// Lowercase key used for users.json lookup. Display case is whatever the
// client sent; the key only normalizes for matching.
export function lowercaseKey(name: string): string {
  return name.trim().toLowerCase();
}
