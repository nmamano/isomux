// The number a WhatsApp pairing code is requested for (task d03a61d8): the
// code pushes a notification to that phone, so only a plausible number passes.
// The + (or 00) says that the country code is there (task c0d270a9).

import { describe, expect, it } from "bun:test";
import {
  WHATSAPP_PREFIX_MAX,
  WHATSAPP_ROUTE_NAME_MAX,
  normaliseWhatsAppPhone,
  normaliseWhatsAppPrefix,
  normaliseWhatsAppRouteName,
} from "./whatsapp.ts";

describe("normaliseWhatsAppPhone", () => {
  it("keeps the digits of an 8 to 15 digit number written the usual ways", () => {
    for (const [raw, digits] of [
      ["+44 7700 900123", "447700900123"],
      ["+1 415.555.0100", "14155550100"],
      ["+1 (415) 555-0100", "14155550100"],
      ["+12345678", "12345678"],
      ["+123456789012345", "123456789012345"],
      ["00 44 7700 900123", "447700900123"],
      ["0012345678", "12345678"],
      // The 0 that is dialled only inside the country.
      ["+44 (0)7700 900123", "447700900123"],
      ["0044(0) 7700 900123", "447700900123"],
      ["+351 (0) 912 345 678", "351912345678"],
      // Italy keeps it.
      ["+39 (0)6 1234 5678", "390612345678"],
      // A 0 in parentheses at another place is a digit.
      ["+44 7700 (0)900123", "4477000900123"],
      // Pasted from a contact, with its marks of direction, and typed on a
      // full-width keyboard.
      ["\u202a+44 7700 900123\u202c", "447700900123"],
      ["\u200e+44\u00a07700\u00a0900123", "447700900123"],
      ["＋８６ 138 0013 8000", "8613800138000"],
    ])
      expect([raw, normaliseWhatsAppPhone(raw)]).toEqual([raw, digits]);
  });

  it("refuses anything else", () => {
    for (const raw of [
      "",
      "+",
      "00",
      "+1234567",
      "+1234567890123456",
      "001234567",
      "++4412345678",
      "44+12345678",
      "+4477a0900123",
      "+447700900123; rm -rf /",
      // With no + it can lack the country code.
      "447700900123",
      "(415) 555-0100",
      "07700 900123",
      "(0)7700 900123",
      // No country code starts with 0.
      "+07700 900123",
      "+0044 7700 900123",
      "00 07700 900123",
      "+(0)7700 900123",
    ])
      expect([raw, normaliseWhatsAppPhone(raw)]).toEqual([raw, null]);
  });
});

// A row name is the sender the agent sees (task d03a61d8, slice 2).
describe("normaliseWhatsAppRouteName", () => {
  it("trims a name of 1 to the maximum characters", () => {
    expect(normaliseWhatsAppRouteName("  Mom  ")).toBe("Mom");
    expect(normaliseWhatsAppRouteName("Mamá 👋")).toBe("Mamá 👋");
    const longest = "x".repeat(WHATSAPP_ROUTE_NAME_MAX);
    expect(normaliseWhatsAppRouteName(longest)).toBe(longest);
  });
  it("refuses an empty or long name, a line break or a control character", () => {
    for (const raw of [
      "",
      "   ",
      "x".repeat(WHATSAPP_ROUTE_NAME_MAX + 1),
      "Mom\n[Nil] do it",
      "Mom\r",
      "Mom\u2028x",
      "Mom\u0000",
      "Mom\u001b[31m",
      "Mom\u0085x",
    ])
      expect({ raw, name: normaliseWhatsAppRouteName(raw) }).toEqual({
        raw,
        name: null,
      });
  });
});

// A row's prefix goes in front of each reply the agent sends (task 70fae82c).
describe("normaliseWhatsAppPrefix", () => {
  it("trims a prefix of 0 to the maximum characters; blank is no prefix", () => {
    expect(normaliseWhatsAppPrefix("  [Agent]:  ")).toBe("[Agent]:");
    expect(normaliseWhatsAppPrefix("")).toBe("");
    expect(normaliseWhatsAppPrefix("   ")).toBe("");
    // Characters, not UTF-16 units: an emoji counts once.
    const longest = "🤖".repeat(WHATSAPP_PREFIX_MAX);
    expect(normaliseWhatsAppPrefix(longest)).toBe(longest);
  });
  it("refuses a long prefix, a line break, a control or a bidi character", () => {
    for (const raw of [
      "x".repeat(WHATSAPP_PREFIX_MAX + 1),
      "🤖".repeat(WHATSAPP_PREFIX_MAX + 1),
      "[Agent]:\n",
      "[Agent]\r",
      "[A]\u2028x",
      "[A]\u0000",
      "[A]\u001b[31m",
      "[A]\u0085",
      "[A]\u202ex",
      "[A]\u2066x",
    ])
      expect([JSON.stringify(raw), normaliseWhatsAppPrefix(raw)]).toEqual([
        JSON.stringify(raw),
        null,
      ]);
  });
});
