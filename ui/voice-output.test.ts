// splitSpeechChunks (tasks 4481e64b, 29f0c0b1): a reply longer than one speech
// request goes in pieces. Every piece fits by weight, nothing is lost or
// reordered, and a cut falls where a listener would pause.
import { describe, expect, it } from "bun:test";
import { splitSpeechChunks } from "./voice-output.ts";
import { MAX_SPEAK_WEIGHT, speechWeight } from "../shared/voice.ts";

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

function expectLossless(text: string, chunks: string[], max: number) {
  for (const chunk of chunks) {
    expect(chunk.trim().length).toBeGreaterThan(0);
    expect(speechWeight(chunk)).toBeLessThanOrEqual(max);
  }
  expect(chunks.join(" ")).toBe(collapse(text));
}

describe("splitSpeechChunks", () => {
  it("keeps a reply that fits in one piece", () => {
    expect(splitSpeechChunks("Short reply.  Two sentences.", 100)).toEqual([
      "Short reply. Two sentences.",
    ]);
  });

  it("gives nothing for empty or blank text", () => {
    expect(splitSpeechChunks("", 100)).toEqual([]);
    expect(splitSpeechChunks("  \n ", 100)).toEqual([]);
  });

  it("cuts at sentence ends when sentences fit", () => {
    const text = "One two three. Four five six! Seven eight nine? Ten.";
    const chunks = splitSpeechChunks(text, 20);
    expectLossless(text, chunks, 20);
    // Every piece but the last ends a sentence.
    for (const chunk of chunks.slice(0, -1)) {
      expect(/[.!?]$/.test(chunk)).toBe(true);
    }
  });

  it("cuts a sentence longer than a piece at a word boundary", () => {
    const text = "alpha beta gamma delta epsilon zeta eta theta iota kappa.";
    const chunks = splitSpeechChunks(text, 16);
    expectLossless(text, chunks, 16);
    const words = new Set(collapse(text).split(" "));
    for (const chunk of chunks) {
      for (const word of chunk.split(" ")) expect(words.has(word)).toBe(true);
    }
  });

  it("hard-cuts a single word longer than a piece", () => {
    const word = "x".repeat(25);
    const chunks = splitSpeechChunks(`Go ${word} now.`, 10);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(10);
      expect(chunk.length).toBeGreaterThan(0);
    }
    expect(chunks.join("").replace(/ /g, "")).toBe(`Go${word}now.`);
  });

  it("splits a long reply at the default limit, with few pieces", () => {
    const sentence = "This sentence is part of a long reply. ";
    const text = sentence.repeat(300);
    const chunks = splitSpeechChunks(text, MAX_SPEAK_WEIGHT.google);
    expectLossless(text, chunks, MAX_SPEAK_WEIGHT.google);
    // Pieces are filled, not one per sentence: each cost is a request.
    expect(chunks.length).toBe(
      Math.ceil(collapse(text).length / MAX_SPEAK_WEIGHT.google),
    );
  });

  // Chinese has no space between sentences, and one character is about three
  // times the audio of an English one.
  it("cuts Chinese at its own sentence marks, by weight, and adds no space", () => {
    const text = "今天天气很好。我们去公园吧！你想来吗？好的。";
    const chunks = splitSpeechChunks(text, 20);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("")).toBe(text);
    for (const chunk of chunks) {
      expect(speechWeight(chunk)).toBeLessThanOrEqual(20);
      expect(/[。！？]$/.test(chunk)).toBe(true);
    }
  });

  it("hard-cuts a Chinese sentence longer than a piece, and loses nothing", () => {
    const text = "读".repeat(25) + "。";
    const chunks = splitSpeechChunks(text, 20);
    expect(chunks.join("")).toBe(text);
    for (const chunk of chunks)
      expect(speechWeight(chunk)).toBeLessThanOrEqual(20);
  });

  it("keeps the space of a mixed text where the text has one", () => {
    const text = "Read this first. 然后读这个。 Then this one. 最后一句。";
    for (const max of [MAX_SPEAK_WEIGHT.google, 24]) {
      const chunks = splitSpeechChunks(text, max);
      expect({ max, text: chunks.join(" ").replace(/\s+/g, " ") }).toEqual({
        max,
        text,
      });
    }
  });
});

describe("speechWeight", () => {
  it("counts a Chinese, Japanese or Korean character twice and every other once", () => {
    for (const [text, weight] of [
      ["", 0],
      ["Hello, world.", 13],
      ["Això és català.", 15],
      ["今天", 4],
      ["ひらカナ", 8],
      ["안녕하세요", 10],
      ["Isomux 很好", 11],
    ] as const)
      expect({ text, weight: speechWeight(text) }).toEqual({ text, weight });
  });
});
