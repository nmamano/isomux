// The text of the card for an OpenCode model or key that stops many agents
// (task 454d4d15): whom and what it names in each language, a name that holds
// markup, and the length an ask takes. Not its words.

import { describe, expect, it } from "bun:test";
import { marked } from "marked";
import { translatorFor } from "../shared/i18n/translate.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";
import { ASK_PROMPT_MAX } from "./asks.ts";
import { outageCardText } from "./office-opencode-outages.ts";
import type { OutageGroup } from "./opencode-outages.ts";

const agent = (name: string, roomName = "Lab") => ({
  id: name,
  name,
  roomName,
  userId: "ana",
  model: "opencode/paid",
  officeFree: false,
  lobby: false,
});
const schedule = (name: string) => ({
  id: name,
  name,
  userId: "ana",
  model: "opencode/paid",
});
const group = (over: Partial<OutageGroup> = {}): OutageGroup => ({
  reason: "model_gone",
  subject: "opencode/paid",
  agents: [agent("Ada")],
  schedules: [schedule("Nightly")],
  ...over,
});

// What the member reads: the card draws the prompt as Markdown.
const html = (markdown: string) => marked.parse(markdown, { async: false });
const read = (markdown: string) =>
  html(markdown)
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

for (const { code } of SUPPORTED_LANGUAGES)
  describe(`the card in ${code}`, () => {
    const text = (groups: OutageGroup[], officeKey = false) => {
      const [title, body] = outageCardText(
        translatorFor(code),
        groups,
        officeKey,
      );
      expect(title).toMatch(/\S/);
      // The title is the ask's first line, and the text of its ring.
      expect(title).not.toContain("\n");
      return `${title}\n\n${body}`;
    };

    it("names each gone model with its agents, their rooms and its schedules", () => {
      const said = read(
        text([
          group(),
          group({
            subject: "opencode/other",
            agents: [agent("Bo", "Attic"), agent("Cy", "Lab")],
            schedules: [],
          }),
        ]),
      );
      for (const name of [
        "opencode/paid",
        "opencode/other",
        "Ada",
        "Bo",
        "Cy",
        "Lab",
        "Attic",
        "Nightly",
      ])
        expect(said).toContain(name);
      // In the group of its model.
      expect(said.indexOf("Nightly")).toBeLessThan(
        said.lastIndexOf("opencode/other"),
      );
      expect(said.indexOf("Bo")).toBeGreaterThan(
        said.indexOf("opencode/other"),
      );
    });

    it("tells the reasons apart, and names what to save", () => {
      const missing = text([group({ reason: "key_missing", subject: "" })]);
      const cannotPay = (subject: string, officeKey = false) =>
        text([group({ reason: "key_cannot_pay", subject })], officeKey);
      const all = [
        text([group()]),
        missing,
        cannotPay("opencode"),
        cannotPay("opencode-go"),
        // The member cannot change the office's key.
        cannotPay("opencode", true),
      ];
      expect(new Set(all).size).toBe(all.length);
      expect(read(missing)).toContain("OPENCODE_API_KEY");
    });

    it("shows a name as it is, whatever markup it holds", () => {
      const names = [
        "*Ada* [x](https://evil.example)",
        "`Bo` <b>_b_</b>",
        "# N & 1. `",
      ];
      const prompt = text([
        group({
          agents: [agent(names[0], names[1])],
          schedules: [schedule(names[2])],
        }),
      ]);
      const said = read(prompt);
      for (const name of names) expect(said).toContain(name);
      expect(html(prompt)).not.toMatch(/href="https:\/\/evil|<em>|<b>/);
    });

    it("fits an ask, names every model, and says how many it left out", () => {
      const many = (prefix: string, n: number) =>
        Array.from({ length: n }, (_, i) => `${prefix}${i}_${"w".repeat(50)}.`);
      const agents = many("A", 300);
      const schedules = many("S", 200);
      const prompt = text([
        group({
          agents: agents.map((name) => agent(name)),
          schedules: schedules.map(schedule),
        }),
        group({
          subject: "opencode/other",
          agents: [agent("Bo")],
          schedules: [],
        }),
      ]);
      expect(prompt.length).toBeLessThanOrEqual(ASK_PROMPT_MAX);
      const said = read(prompt);
      expect(said).toContain("opencode/paid");
      expect(said).toContain("opencode/other");
      const named = [...agents, ...schedules, "Bo"].filter((name) =>
        said.includes(name),
      ).length;
      expect(named).toBeGreaterThan(20);
      const numbers = [...said.matchAll(/(?<![AS\w])\d+/g)].map(Number);
      const left = 501 - named;
      // One number for all, or one for each list that was cut.
      expect(
        numbers.includes(left) ||
          numbers.some((a) => numbers.some((b) => a + b === left)),
      ).toBe(true);
    });
  });
