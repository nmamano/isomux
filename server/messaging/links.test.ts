// The address that a log row opens (task eea114cc): the exact message where the
// app has an address for it, the contact's chat on WhatsApp, else none. The
// addresses are the apps' own formats.

import { describe, expect, it } from "bun:test";
import { messageLink, type LinkRoute } from "./links.ts";
import type { LinkRow } from "./message-log.ts";

const PLACE = "1300000000000000002";
const GUILD = "1200000000000000001";
const ID = "1700000000000000001";

const row = (source: string, over: Partial<LinkRow> = {}): LinkRow => ({
  source,
  routeId: "x_1",
  place: PLACE,
  messageId: ID,
  ...over,
});
const discord: LinkRoute = { app: "discord", guildId: GUILD };
const telegram = (chat: string): LinkRoute => ({ app: "telegram", chat });
const whatsapp = (chat: string): LinkRoute => ({ app: "whatsapp", chat });

describe("the link of a log row", () => {
  it("Discord: the message in its channel or thread, and a gap's channel", () => {
    expect(messageLink(row("discord:9"), discord)).toBe(
      `https://discord.com/channels/${GUILD}/${PLACE}/${ID}`,
    );
    expect(messageLink(row("discord:9", { messageId: null }), discord)).toBe(
      `https://discord.com/channels/${GUILD}/${PLACE}`,
    );
  });

  it("Telegram: the message in a supergroup; none in a private chat, a basic group, or for a gap", () => {
    const group = "-1001234567890";
    const at = (place: string, over: Partial<LinkRow> = {}) =>
      messageLink(
        row("telegram:555", { place, messageId: "42", ...over }),
        telegram(place),
      );
    expect(at(group)).toBe("https://t.me/c/1234567890/42");
    for (const chat of ["783915467", "-4001234", "-100"])
      expect([chat, at(chat)]).toEqual([chat, undefined]);
    expect(at(group, { messageId: null })).toBeUndefined();
    // The row's chat became a supergroup later: its old ids are not of the
    // new chat.
    expect(
      messageLink(
        row("telegram:555", { place: "-4001234", messageId: "42" }),
        telegram(group),
      ),
    ).toBeUndefined();
  });

  it("WhatsApp: the chat of a contact with a number; none for a group or a contact that WhatsApp gives no number for", () => {
    const at = (chat: string) =>
      messageLink(
        row("whatsapp", { place: "r_1", messageId: "3EB0" }),
        whatsapp(chat),
      );
    expect(at("447700900123@s.whatsapp.net")).toBe(
      "https://wa.me/447700900123",
    );
    for (const chat of ["120363000000000001@g.us", "98765432101234@lid"])
      expect([chat, at(chat)]).toEqual([chat, undefined]);
  });

  it("none with no live route, and none from an id that is not all digits", () => {
    for (const source of ["discord:9", "telegram:555", "whatsapp"])
      expect([source, messageLink(row(source), null)]).toEqual([
        source,
        undefined,
      ]);
    for (const bad of ["", "12/../34", "12?x=1", "../1", "javascript:1"]) {
      const links = [
        messageLink(row("discord:9", { messageId: bad }), discord),
        messageLink(row("discord:9", { place: bad }), discord),
        messageLink(row("discord:9"), { app: "discord", guildId: bad }),
        messageLink(
          row("telegram:5", { place: "-1001234567890", messageId: bad }),
          telegram("-1001234567890"),
        ),
        messageLink(
          row("telegram:5", { place: `-100${bad}`, messageId: "4" }),
          telegram(`-100${bad}`),
        ),
        messageLink(row("whatsapp"), whatsapp(`${bad}@s.whatsapp.net`)),
      ];
      expect([bad, links]).toEqual([bad, links.map(() => undefined)]);
    }
  });
});
