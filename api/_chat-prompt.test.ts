import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import handler, { SYSTEM_PROMPT, ISOMUX_KNOWLEDGE } from "./chat.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Block = { type: string; text: string; cache_control?: unknown };

let nextIp = 0;
/** The request body the model gets for a visitor's request with these fields. */
async function modelRequest(fields: object): Promise<{ system: Block[] }> {
  const sent: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (String(url) === "https://api.anthropic.com/v1/messages")
      sent.push(String(init.body));
    return new Response("overloaded", { status: 529 });
  }) as unknown as typeof fetch;
  await handler(
    new Request("https://isomux.com/api/chat", {
      method: "POST",
      // One address each, so the per-address limiter never interferes.
      headers: { "x-forwarded-for": `10.1.0.${++nextIp}` },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Hi" }],
        ...fields,
      }),
    }),
  );
  expect(sent).toHaveLength(1);
  const body = JSON.parse(sent[0]);
  expect(body.system, "the system prompt in blocks").toBeArray();
  return body;
}

/** What the model reads after the shared prompt. */
async function pagePart(fields: object): Promise<string> {
  const { system } = await modelRequest(fields);
  return system
    .slice(1)
    .map((block) => block.text)
    .join("");
}

describe("site chatbot knowledge", () => {
  it("is the tail of the site prompt, from What is Isomux through the guidelines", () => {
    expect(ISOMUX_KNOWLEDGE.startsWith("## What is Isomux?\n")).toBe(true);
    expect(ISOMUX_KNOWLEDGE).toContain("\n## Guidelines\n");
    // The voice header keeps exactly one blank line before the knowledge.
    expect(SYSTEM_PROMPT.endsWith(`\n\n${ISOMUX_KNOWLEDGE}`)).toBe(true);
    expect(SYSTEM_PROMPT.endsWith(`\n\n\n${ISOMUX_KNOWLEDGE}`)).toBe(false);
  });
});

describe("site chatbot page context", () => {
  const DOCS = "# Backups\n\nRun the backup command.";

  // The cache matches a prefix byte for byte: anything of the page before the
  // mark would give each page a cache entry of its own.
  it("starts with the shared prompt, the only part marked for the cache, on every page", async () => {
    for (const fields of [
      {},
      { page: "main" },
      { page: "hosted" },
      { pageContext: DOCS },
      { page: "hosted", pageContext: DOCS },
    ]) {
      const name = JSON.stringify(fields);
      const request = await modelRequest(fields);
      const [shared, ...rest] = request.system;
      expect(shared, name).toEqual({
        type: "text",
        text: SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      });
      expect(JSON.stringify(request).split('"cache_control"')).toHaveLength(2);
      // The API refuses an empty text block.
      expect(rest.length, name).toBeGreaterThan(0);
      for (const block of rest) {
        expect(block.type, name).toBe("text");
        expect(block.text.trim(), name).not.toBe("");
      }
      expect(rest[0].text.startsWith("\n\n"), name).toBe(true);
    }
  });

  it("gives the hosted page a direction of its own, and any other page the neutral one", async () => {
    const neutral = await pagePart({});
    expect(await pagePart({ page: "hosted" })).not.toBe(neutral);
    for (const fields of [
      { page: "unknown" },
      { page: "main" },
      { pageContext: " \n" },
      { pageContext: 7 },
    ])
      expect(await pagePart(fields), JSON.stringify(fields)).toBe(neutral);
  });

  it("gives a docs page its text in place of the neutral direction, and keeps the hosted one", async () => {
    const docs = await pagePart({ page: "main", pageContext: DOCS });
    expect(docs).toContain(DOCS);
    expect(docs).not.toContain((await pagePart({})).trim());
    expect(await pagePart({ page: "hosted", pageContext: DOCS })).toBe(
      (await pagePart({ page: "hosted" })) + docs,
    );
  });

  it("cuts the docs page text at 20,000 characters", async () => {
    const kept = "k".repeat(20_000);
    const docs = await pagePart({ pageContext: `${kept}CUT` });
    expect(docs).toContain(kept);
    expect(docs).not.toContain("CUT");
  });
});

describe("site chatbot disclosures", () => {
  const root = join(import.meta.dir, "..");

  // The relay itself is pinned in _chat-discord-log.test.ts.
  it("points site visitors at the privacy policy while the handler relays chats", () => {
    expect(SYSTEM_PROMPT).toContain("isomux.com/hosted-privacy");
    // Office receptionist chats are not relayed, so the shared knowledge
    // carries no such disclosure.
    expect(ISOMUX_KNOWLEDGE).not.toContain("hosted-privacy");
  });

  it("offers Nil's X and LinkedIn, with the URLs the site uses", () => {
    const about = readFileSync(join(root, "site", "about.html"), "utf8");
    for (const host of ["x.com", "linkedin.com"]) {
      const url = ISOMUX_KNOWLEDGE.match(
        new RegExp(`https://${host.replace(".", "\\.")}/[^\\s)]+`),
      )?.[0];
      expect(url).toBeDefined();
      expect(about).toContain(`"${url}"`);
    }
  });

  it("gives install steps that name no shell-specific config file", () => {
    const surfaces = [
      ISOMUX_KNOWLEDGE,
      readFileSync(join(root, "README.md"), "utf8"),
      ...["", "es", "ca", "zh"].map((lang) =>
        readFileSync(join(root, "site", lang, "index.html"), "utf8"),
      ),
    ];
    for (const text of surfaces) {
      expect(text).not.toMatch(/\.bashrc|\.zshrc|config\.fish/u);
    }
  });
});
