// The address that opens a log row's message in its app. Made when the member
// reads the log, from their live route, and never stored: a WhatsApp address
// holds the contact's number.

import type { LinkRow } from "./message-log.ts";

// The row's live route as the link needs it.
export type LinkRoute =
  | { app: "whatsapp"; chat: string }
  | { app: "discord"; guildId: string }
  | { app: "telegram"; chat: string }
  | { app: "gmail" };

const DIGITS = /^\d+$/;
const HEX = /^[0-9a-f]+$/;
// The Bot API's id of a supergroup is -(10^12 + the group's own id), and an
// address has the group's own id. A basic group has a shorter one.
const SUPERGROUP = /^-1(\d{12})$/;
const WHATSAPP_NUMBER = /^(\d+)@s\.whatsapp\.net$/;

// Discord: the message, or a gap's channel. Telegram: the message in a
// supergroup. WhatsApp: the chat of a contact with a number. Gmail: the email.
// Undefined for anything else, for a row with no live route, and for an id
// that is not all digits (Gmail: not hex).
export function messageLink(
  row: LinkRow,
  route: LinkRoute | null,
): string | undefined {
  if (!route) return undefined;
  switch (route.app) {
    case "discord": {
      const ids = [route.guildId, row.place];
      if (row.messageId !== null) ids.push(row.messageId);
      return ids.every((id) => DIGITS.test(id))
        ? `https://discord.com/channels/${ids.join("/")}`
        : undefined;
    }
    case "telegram": {
      const group = SUPERGROUP.exec(row.place)?.[1];
      return group !== undefined &&
        row.place === route.chat &&
        row.messageId !== null &&
        DIGITS.test(row.messageId)
        ? `https://t.me/c/${Number(group)}/${row.messageId}`
        : undefined;
    }
    case "gmail":
      return row.messageId !== null && HEX.test(row.messageId)
        ? `https://mail.google.com/mail/#all/${row.messageId}`
        : undefined;
    case "whatsapp": {
      const number = WHATSAPP_NUMBER.exec(route.chat)?.[1];
      return number === undefined ? undefined : `https://wa.me/${number}`;
    }
  }
}
