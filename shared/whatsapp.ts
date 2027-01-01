// WhatsApp channel (task d03a61d8): a member links their WhatsApp as a linked
// device, and the server runs one bridge process per linked member
// (server/whatsapp/). These are the wire shapes the Integrations card reads.

// WhatsApp's id among the messaging apps (shared/messaging.ts): the `app` of
// a messaging sender and of a reply draft.
export const WHATSAPP_APP = "whatsapp";

// Why the member's link is not up. A code, never copy: the UI words it.
//   link_expired      - the QR code was never used, or no code was shown
//   code_expired      - the link ended after its pairing code was shown: that
//                       code no longer works
//   code_refused      - WhatsApp refused the request for a pairing code, or did
//                       not answer it
//   install_failed    - the WhatsApp package could not be downloaded
//   unlinked_by_phone - the phone removed the linked device
//   replaced          - another client took over the same session
//   crash_loop        - the bridge kept failing and the server gave up
export type WhatsAppReason =
  | "link_expired"
  | "code_expired"
  | "code_refused"
  | "install_failed"
  | "unlinked_by_phone"
  | "replaced"
  | "crash_loop";

export type WhatsAppStatus =
  // phone: with code_expired only, the digits the code was asked for.
  | { state: "unlinked"; reason?: WhatsAppReason; phone?: string }
  | {
      state: "linking";
      method: "qr" | "code";
      // The current QR as an SVG document (method qr), or the 8-character
      // code the member types on the phone (method code).
      qrSvg?: string;
      pairingCode?: string;
    }
  | {
      state: "linked";
      phone: string;
      linkedAt: number;
      connected: boolean;
      // While not connected: when the contact ended, epoch ms. Absent before
      // the first contact in this run of the server.
      since?: number;
    }
  | { state: "dead"; reason: WhatsAppReason; phone?: string; since?: number };

export type WhatsAppLinkReq =
  { method: "qr" } | { method: "code"; phone: string };

// The digits of a phone number that a member or an agent gives, or null. It
// starts with "+" or "00", which says that the country code is there, and has 8
// to 15 digits after it. Spaces, dashes, dots and parentheses are removed.
export function normaliseWhatsAppPhone(raw: string): string | null {
  const number = raw
    // Full-width characters, and the invisible marks of a pasted number.
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\-.]/g, "")
    // "+44 (0)7700": a 0 dialled only inside the country. Italy keeps it.
    .replace(/^((?:\+|00)(?!39\()[1-9][0-9]{0,2})\(0\)/, "$1")
    .replace(/[()]/g, "");
  return /^(?:\+|00)([1-9][0-9]{7,14})$/.exec(number)?.[1] ?? null;
}

// A contact row (task d03a61d8, slice 2): one WhatsApp chat (a contact or a
// group) that reaches one agent the member manages (any agent for an office
// owner, task 0b53ff37). The name is the member's,
// and it is what the agent sees as the sender.
export type WhatsAppRouteTrigger = "mention" | "all";

// Why a row no longer delivers. A code, never copy.
//   agent_gone       - the agent was deleted
//   agent_not_yours  - the agent's manager is not the member, and the member
//                      is not an office owner
//   agent_chat_only  - the agent is at Chat stop, so it cannot reply
//   agent_out_of_rooms - the agent is the member's own, in a room the member
//                      cannot access (a route acts with the member's reach)
export type WhatsAppRouteDead =
  "agent_gone" | "agent_not_yours" | "agent_chat_only" | "agent_out_of_rooms";

export interface WhatsAppRoute {
  id: string;
  // The chat id: <digits>@s.whatsapp.net, <digits>@lid or <id>@g.us.
  chat: string;
  group: boolean;
  name: string;
  agentId: string;
  // Groups only: which messages reach the agent. Absent for a contact.
  trigger?: WhatsAppRouteTrigger;
  createdAt: number;
  dead?: WhatsAppRouteDead;
  // The agent's replies go out at once, with no Send step (task 70fae82c).
  // Stored only when true; absent means each reply waits for the member.
  sendDirect?: true;
  // The agent reads the chat and cannot answer in it. Stored only when true,
  // and never with sendDirect; absent on a row from before Read only.
  readOnly?: true;
  // Text put before each reply (normaliseWhatsAppPrefix). Absent means no
  // prefix.
  prefix?: string;
  // The member's own messages in the chat reach the agent (task 610f7756).
  // Stored only when true; absent means they go only as context.
  ownMessages?: true;
}

// A chat the linked WhatsApp saw since the link, for the Add picker. Kept in
// memory only.
export interface WhatsAppChatSeen {
  chat: string;
  name: string;
  group: boolean;
}

// With neither readOnly nor sendDirect the row is Read only. Either one names
// a right: readOnly true is Read only, sendDirect true sends at once, else
// each reply waits. Both true is refused.
export type WhatsAppRouteCreateReq =
  | {
      chat: string;
      name: string;
      agentId: string;
      trigger?: WhatsAppRouteTrigger;
      sendDirect?: boolean;
      readOnly?: boolean;
      prefix?: string;
      ownMessages?: boolean;
    }
  // A contact added by number (normaliseWhatsAppPhone).
  | {
      phone: string;
      name: string;
      agentId: string;
      sendDirect?: boolean;
      readOnly?: boolean;
      prefix?: string;
      ownMessages?: boolean;
    };

// sendDirect false, readOnly false, ownMessages false and prefix "" clear
// their own field alone. readOnly true clears sendDirect, and sendDirect true
// clears readOnly; both true is refused.
export interface WhatsAppRouteUpdateReq {
  name?: string;
  agentId?: string;
  trigger?: WhatsAppRouteTrigger;
  sendDirect?: boolean;
  readOnly?: boolean;
  prefix?: string;
  ownMessages?: boolean;
}

export const WHATSAPP_ROUTE_NAME_MAX = 60;
export const WHATSAPP_ROUTES_MAX = 50;
export const WHATSAPP_PREFIX_MAX = 40;

// Controls (C0, C1), line and paragraph separators, and bidi overrides.
const UNSAFE_CHARS_RE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

// A row name: 1 to WHATSAPP_ROUTE_NAME_MAX characters after trimming, with no
// control character or line break. The trimmed name, or null.
export function normaliseWhatsAppRouteName(raw: string): string | null {
  // Anywhere: trimming would hide a trailing line break.
  if (UNSAFE_CHARS_RE.test(raw)) return null;
  const name = raw.trim();
  const length = [...name].length;
  if (length === 0 || length > WHATSAPP_ROUTE_NAME_MAX) return null;
  return name;
}

// A row prefix: 0 to WHATSAPP_PREFIX_MAX characters after trimming, with the
// row name's refusals. The trimmed prefix ("" for none), or null.
export function normaliseWhatsAppPrefix(raw: string): string | null {
  if (UNSAFE_CHARS_RE.test(raw)) return null;
  const prefix = raw.trim();
  return [...prefix].length > WHATSAPP_PREFIX_MAX ? null : prefix;
}

// Whether a chat's name holds the name an agent gave in a whatsapp-route
// step (task 0b53ff37): a part of it, in any case, after trimming both.
export function chatNameMatches(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q.length > 0 && name.trim().toLowerCase().includes(q);
}

// The chat id of a contact's number (normaliseWhatsAppPhone digits).
export function whatsappPhoneChat(phone: string): string {
  return `${phone}@s.whatsapp.net`;
}

// Whether a chat matches a whatsapp-route step (task a23a66d3): its name
// holds the step's chatName (chatNameMatches), or its id is the chat of the
// step's phone. A group never matches by number.
export function whatsappChatMatches(
  chat: { chat: string; name: string },
  step: { chatName: string; phone?: string },
): boolean {
  return (
    chatNameMatches(chat.name, step.chatName) ||
    (step.phone !== undefined && chat.chat === whatsappPhoneChat(step.phone))
  );
}
