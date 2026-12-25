// All visitors of the site chat together may spend CHAT_BUDGET.usdPerDay in one
// UTC day. A request holds the most it can cost before the model is called, and
// the usage the model's stream reports then replaces the hold. A part that was
// not reported keeps its hold, so no way to end a reply spends money unseen.
//
// These tests run the real handler with fetch replaced. Each test has a UTC day
// of its own, so it starts at 0 spent, and each request has its own address, so
// the per-address limiter never interferes. What a day has cost is read from
// outside: a probe that Anthropic refuses costs nothing, and it passes the
// ceiling only when the rest of the day has room for its hold.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { createDailyBudget } from "./_daily-budget.ts";
import handler, { CHAT_BUDGET, CHAT_MODEL, CHAT_UPSTREAM } from "./chat.ts";

const MODEL_URL = "https://api.anthropic.com/v1/messages";
const WEBHOOK = "https://discord.example/webhook";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Far above any request here. */
const PLENTY = 1_000_000;
/** Far under the cost of one request, far over a rounding error. */
const EPSILON = 1e-7;

const real = {
  fetch: globalThis.fetch,
  webhook: process.env.DISCORD_WEBHOOK_URL,
  usdPerDay: CHAT_BUDGET.usdPerDay,
  timeoutMs: CHAT_UPSTREAM.timeoutMs,
};

type ModelRequest = {
  system: { text: string; cache_control?: unknown }[];
  max_tokens: number;
  messages: { role: string; content: string }[];
};
type Upstream = (init: RequestInit) => Response | Promise<Response>;

let day = Date.parse("2030-01-01T00:00:00Z");
let nextIp = 0;
let upstream: Upstream;
let modelRequests: ModelRequest[] = [];
let posts: string[] = [];

beforeEach(() => {
  day += DAY_MS;
  setSystemTime(new Date(day + 12 * 60 * 60 * 1000));
  CHAT_BUDGET.usdPerDay = PLENTY;
  modelRequests = [];
  posts = [];
  delete process.env.DISCORD_WEBHOOK_URL;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (String(url) === MODEL_URL) {
      modelRequests.push(JSON.parse(String(init.body)));
      return upstream(init);
    }
    posts.push(JSON.parse(String(init.body)).content);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  setSystemTime();
  CHAT_BUDGET.usdPerDay = real.usdPerDay;
  CHAT_UPSTREAM.timeoutMs = real.timeoutMs;
  globalThis.fetch = real.fetch;
  if (real.webhook === undefined) delete process.env.DISCORD_WEBHOOK_URL;
  else process.env.DISCORD_WEBHOOK_URL = real.webhook;
});

// --- What the model answers ---

const sse = (event: unknown) =>
  `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`;
const TEXT = sse({
  type: "content_block_delta",
  delta: { type: "text_delta", text: "Hi." },
});
const startedWith = (inputUsage: object) =>
  sse({
    type: "message_start",
    // The API reports a first few output tokens here, not the final count.
    message: { usage: { ...inputUsage, output_tokens: 1 } },
  });
/** The input as the API splits it: input_tokens leaves out the cache. */
const inputUsage = (
  input: unknown,
  cacheWrite: unknown,
  cacheRead: unknown,
) => ({
  input_tokens: input,
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
});
/** An answer that used no cache. */
const started = (inputTokens: unknown) =>
  startedWith(inputUsage(inputTokens, 0, 0));
const ended = (outputTokens: unknown, stopReason = "end_turn") =>
  sse({
    type: "message_delta",
    delta: { stop_reason: stopReason },
    usage: { output_tokens: outputTokens },
  });

const answers =
  (...frames: string[]): Upstream =>
  () =>
    new Response(frames.join(""));

/** Sends the frames, then nothing more until the request is aborted. */
const stallsAfter =
  (...frames: string[]): Upstream =>
  (init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const frame of frames)
            controller.enqueue(new TextEncoder().encode(frame));
          init.signal!.addEventListener("abort", () =>
            controller.error(new Error("aborted")),
          );
        },
      }),
    );

/** Never answers; fails when the request is aborted. */
const neverAnswers: Upstream = (init) =>
  new Promise((_, reject) =>
    init.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
  );

const overloaded: Upstream = () => new Response("overloaded", { status: 529 });

// --- Requests ---

function ask(body: object = {}, signal?: AbortSignal): Promise<Response> {
  nextIp++;
  return handler(
    new Request("https://isomux.com/api/chat", {
      method: "POST",
      headers: { "x-forwarded-for": `10.0.${nextIp >> 8}.${nextIp & 255}` },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Hi" }],
        ...body,
      }),
      signal,
    }),
  );
}

/** One whole reply. */
async function askAndRead(body?: object): Promise<Response> {
  const res = await ask(body);
  await res.text();
  return res;
}

async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 400 && !condition(); i++) await Bun.sleep(5);
  if (!condition()) throw new Error(`never happened: ${what}`);
}

// --- Money ---

function cost(inputTokens: number, outputTokens: number): number {
  return (
    (inputTokens * CHAT_MODEL.inputUsdPerMTok +
      outputTokens * CHAT_MODEL.outputUsdPerMTok) /
    1_000_000
  );
}

function cacheCost(writeTokens: number, readTokens: number): number {
  return (
    (writeTokens * CHAT_MODEL.cacheWriteUsdPerMTok +
      readTokens * CHAT_MODEL.cacheReadUsdPerMTok) /
    1_000_000
  );
}

/**
 * No text costs more than one token for each of its UTF-8 bytes, and the text
 * marked for the cache costs the most when this request writes it.
 */
function maxInputCost(request: ModelRequest): number {
  expect(request.system, "the system prompt in blocks").toBeArray();
  const bytes = (texts: string[]) =>
    texts.reduce((sum, text) => sum + new TextEncoder().encode(text).length, 0);
  const texts = (marked: boolean) =>
    request.system
      .filter((block) => Boolean(block.cache_control) === marked)
      .map((block) => block.text);
  const plain = [...texts(false), ...request.messages.map((m) => m.content)];
  return cacheCost(bytes(texts(true)), 0) + cost(bytes(plain), 0);
}

const maxCost = (request: ModelRequest) =>
  maxInputCost(request) + cost(0, request.max_tokens);

/** Whether a request that costs nothing fits under this ceiling now. */
async function fits(usdPerDay: number): Promise<boolean> {
  const before = {
    upstream,
    usdPerDay: CHAT_BUDGET.usdPerDay,
    calls: modelRequests.length,
  };
  upstream = overloaded;
  CHAT_BUDGET.usdPerDay = usdPerDay;
  const { status } = await askAndRead();
  upstream = before.upstream;
  CHAT_BUDGET.usdPerDay = before.usdPerDay;
  const called = modelRequests.length > before.calls;
  modelRequests.length = before.calls;
  // Either the model was asked and failed, or the ceiling refused.
  expect(status).toBe(called ? 502 : 503);
  return called;
}

/** The hold of the probe itself, from the request it sends. */
async function probeHold(): Promise<number> {
  const before = upstream;
  upstream = overloaded;
  await askAndRead();
  upstream = before;
  return maxCost(modelRequests.pop()!);
}

/** Today's count is this amount: no more, and no less. */
async function expectSpent(usd: number) {
  const hold = await probeHold();
  expect({
    "fits just over it": await fits(usd + hold + EPSILON),
    "fits just under it": await fits(usd + hold - EPSILON),
  }).toEqual({ "fits just over it": true, "fits just under it": false });
}

describe("the site chat's daily ceiling", () => {
  it("refuses every visitor once the day's answers have cost it, before the model and the log", async () => {
    process.env.DISCORD_WEBHOOK_URL = WEBHOOK;
    setSystemTime(new Date(day + 18.5 * 60 * 60 * 1000));
    const hold = await probeHold();
    upstream = answers(started(10_000), TEXT, ended(1_000));
    // Room for two answers, and not for the hold of a third.
    CHAT_BUDGET.usdPerDay = 2 * cost(10_000, 1_000) + hold - EPSILON;
    expect((await askAndRead()).status).toBe(200);
    expect((await askAndRead()).status).toBe(200);
    expect(modelRequests).toHaveLength(2);
    modelRequests = [];
    posts = [];

    const res = await ask();
    expect(res.status).toBe(503);
    // 18:30 to 00:00 UTC.
    expect(res.headers.get("retry-after")).toBe(String(5.5 * 60 * 60));
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("ratelimit")).not.toBeNull();
    expect(res.headers.get("ratelimit-policy")).not.toBeNull();
    const { error } = await res.json();
    expect(error.code).toBe("daily_limit_reached");
    expect(`${error.message} ${error.resolution}`).toContain(
      "https://isomux.com/docs",
    );
    expect(modelRequests).toEqual([]);
    expect(posts).toEqual([]);
  });

  it("lets no more requests run together than the ceiling can pay for", async () => {
    const hold = await probeHold();
    CHAT_BUDGET.usdPerDay = 3 * hold + EPSILON;
    // No reply ends, so nothing is known yet but the holds.
    upstream = stallsAfter(TEXT);
    const replies = await Promise.all([1, 2, 3, 4, 5].map(() => ask()));
    expect(replies.map((r) => r.status).sort()).toEqual([
      200, 200, 200, 503, 503,
    ]);
    expect(modelRequests).toHaveLength(3);
    await Promise.all(replies.map((r) => r.body!.cancel()));
  });

  it("opens again at 00:00 UTC", async () => {
    const hold = await probeHold();
    upstream = answers(started(10_000), TEXT, ended(1_000));
    CHAT_BUDGET.usdPerDay = hold + EPSILON;
    setSystemTime(new Date(day + DAY_MS - 1_000));
    expect((await askAndRead()).status).toBe(200);
    const refused = await askAndRead();
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("1");
    // Part of a second left is still a wait of one second, not of none.
    setSystemTime(new Date(day + DAY_MS - 1));
    const late = await askAndRead();
    expect(late.status).toBe(503);
    expect(late.headers.get("retry-after")).toBe("1");

    setSystemTime(new Date(day + DAY_MS));
    expect((await askAndRead()).status).toBe(200);
    day += DAY_MS;
  });
});

describe("what a reply counts against the ceiling", () => {
  it("holds a token for each byte, in the conversation and the page context", async () => {
    upstream = stallsAfter(TEXT);
    const res = await ask({
      messages: [
        { role: "user", content: "字".repeat(3_000) },
        { role: "assistant", content: "é".repeat(500) },
        { role: "user", content: "😀".repeat(1_000) },
      ],
      pageContext: "頁".repeat(2_000),
    });
    expect(res.status).toBe(200);
    expect(modelRequests).toHaveLength(1);
    const [request] = modelRequests;
    const spent = maxCost(request);
    expect(request.system.map((block) => block.text).join("")).toContain("頁");
    await expectSpent(spent);
    await res.body!.cancel();
  });

  it("counts what the stream reports, with the last output count as the total", async () => {
    upstream = answers(started(12_345), TEXT, ended(200), ended(678));
    await askAndRead();
    await expectSpent(cost(12_345, 678));
  });

  it("counts the cache writes and reads that input_tokens leaves out, each at its price", async () => {
    let spent = 0;
    for (const [write, read] of [
      [13_000, 0],
      [0, 13_000],
      [4_000, 9_000],
    ]) {
      upstream = answers(
        startedWith(inputUsage(300, write, read)),
        TEXT,
        ended(678),
      );
      await askAndRead();
      spent += cost(300, 678) + cacheCost(write, read);
      await expectSpent(spent);
    }
  });

  it("counts the usage of an answer the model declined", async () => {
    upstream = answers(started(12_345), TEXT, ended(678, "refusal"));
    const text = await (await ask()).text();
    // The enabling condition: the reply ended as a refusal.
    expect(text).toContain('"error"');
    await expectSpent(cost(12_345, 678));
  });

  it("counts nothing when Anthropic refuses the call or cannot be reached", async () => {
    for (const failure of [
      overloaded,
      () => Promise.reject(new Error("connection refused")),
    ]) {
      upstream = failure;
      expect((await askAndRead()).status).toBe(502);
      expect(modelRequests.length).toBeGreaterThan(0);
      await expectSpent(0);
    }
  });

  it("keeps the hold of each part that was not reported", async () => {
    let spent = 0;
    const adds = async (name: string, usd: (r: ModelRequest) => number) => {
      expect(modelRequests, name).toHaveLength(1);
      spent += usd(modelRequests.pop()!);
      await expectSpent(spent);
    };
    const inputOnly = (r: ModelRequest) => cost(12_345, r.max_tokens);

    upstream = answers(TEXT);
    await askAndRead();
    await adds("a stream without usage", maxCost);

    upstream = answers(started(12_345), TEXT);
    await askAndRead();
    await adds("a stream that ends early", inputOnly);

    upstream = () => new Response(null, { status: 200 });
    expect((await askAndRead()).status).toBe(502);
    await adds("a 200 without a body", maxCost);
  });

  it("keeps the hold when the visitor leaves", async () => {
    upstream = stallsAfter(started(12_345), TEXT);
    const res = await ask();
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await Bun.sleep(20);
    const midAnswer = cost(12_345, modelRequests.pop()!.max_tokens);
    await expectSpent(midAnswer);

    upstream = neverAnswers;
    const visitor = new AbortController();
    const pending = ask({}, visitor.signal);
    await until(() => modelRequests.length === 1, "the call to the model");
    visitor.abort();
    await (await pending).text();
    await expectSpent(midAnswer + maxCost(modelRequests.pop()!));
  });

  it("keeps the hold when the reply takes too long", async () => {
    CHAT_UPSTREAM.timeoutMs = 50;
    upstream = stallsAfter(started(12_345), TEXT);
    const text = await (await ask()).text();
    expect(text).toContain('"error"');
    const midAnswer = cost(12_345, modelRequests.pop()!.max_tokens);
    await expectSpent(midAnswer);

    upstream = neverAnswers;
    expect((await askAndRead()).status).toBe(504);
    await expectSpent(midAnswer + maxCost(modelRequests.pop()!));
  });

  it("keeps the hold when a reported count is not a number of 0 or more", async () => {
    let spent = 0;
    // 1e999 is valid JSON that parses to Infinity.
    for (const bad of ["null", '"12"', "-5", "1e999", "{}"]) {
      upstream = answers(
        started("BAD").replace('"BAD"', bad),
        TEXT,
        ended("BAD").replace('"BAD"', bad),
      );
      expect((await askAndRead()).status).toBe(200);
      spent += maxCost(modelRequests.pop()!);
      await expectSpent(spent);
    }
    // One bad count does not spoil the good one beside it.
    upstream = answers(started(12_345), TEXT, ended(null));
    await askAndRead();
    spent += cost(12_345, modelRequests.pop()!.max_tokens);
    await expectSpent(spent);
  });

  // The three counts split one total, so two of them can say 0 for text that
  // only the third one counts.
  it("keeps the hold of the whole input when one of its three counts is missing or bad", async () => {
    const good = inputUsage(300, 0, 0);
    let spent = 0;
    for (const name of Object.keys(good)) {
      for (const bad of [undefined, null, "12", -5]) {
        upstream = answers(
          startedWith({ ...good, [name]: bad }),
          TEXT,
          ended(678),
        );
        expect((await askAndRead()).status).toBe(200);
        spent += maxInputCost(modelRequests.pop()!) + cost(0, 678);
        await expectSpent(spent);
      }
    }
  });

  it("gives the rest of the hold back when the answer ends, not when the log has it", async () => {
    process.env.DISCORD_WEBHOOK_URL = WEBHOOK;
    const deliver = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const res = await deliver(url, init);
      return String(url) === WEBHOOK ? neverAnswers(init) : res;
    }) as unknown as typeof fetch;
    upstream = answers(started(12_345), TEXT, ended(678));
    const res = await ask();
    // The visitor's post, then the answer's, which stalls.
    await until(() => posts.length === 2, "the log post of the answer");
    await expectSpent(cost(12_345, 678));
    await res.body!.cancel();
  });

  it("counts a reply that runs past midnight on the day it started", async () => {
    setSystemTime(new Date(day + DAY_MS - 1_000));
    let finish = () => {};
    upstream = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            const send = (frame: string) =>
              controller.enqueue(new TextEncoder().encode(frame));
            send(started(10_000) + TEXT);
            finish = () => {
              send(ended(1_000));
              controller.close();
            };
          },
        }),
      );
    const res = await ask();
    setSystemTime(new Date(day + DAY_MS));
    day += DAY_MS;
    await expectSpent(0);
    finish();
    expect(await res.text()).toContain("[DONE]");
    await expectSpent(0);
  });
});

describe("the daily budget", () => {
  it("fills to the limit exactly, and a limit of 0 grants nothing", () => {
    const limit = { usdPerDay: 1 };
    const budget = createDailyBudget(limit);
    expect(budget.reserve(0.5)).toBeFunction();
    expect(budget.reserve(0.75)).toBeNull();
    // The refused amount is not held.
    expect(budget.reserve(0.5)).toBeFunction();
    expect(budget.reserve(0.25)).toBeNull();
    limit.usdPerDay = 1.25;
    expect(budget.reserve(0.25)).toBeFunction();
    expect(createDailyBudget({ usdPerDay: 0 }).reserve(0.01)).toBeNull();
  });

  it("settles a hold once, and only at a number of 0 or more", () => {
    const budget = createDailyBudget({ usdPerDay: 1 });
    const settle = budget.reserve(1)!;
    settle(0.5);
    settle(0);
    expect(budget.reserve(0.75)).toBeNull();
    for (const bad of [NaN, -1, Infinity]) {
      const full = createDailyBudget({ usdPerDay: 1 });
      full.reserve(1)!(bad);
      expect(full.reserve(0.01), String(bad)).toBeNull();
    }
  });
});
