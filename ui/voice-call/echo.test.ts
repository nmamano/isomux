// repeatsVoice (task d49f6630): true when a run of the voice's own words
// covers three quarters or more of what the mic heard.

import { expect, it } from "bun:test";
import { repeatsVoice } from "./echo.ts";

const SPOKEN = ["Got it.", "The milk is in the fridge door, behind the juice."];

it("finds the voice's own words, whole or in part", () => {
  for (const heard of [
    "The milk is in the fridge door, behind the juice.",
    "the milk is in the FRIDGE door",
    "in the fridge door behind the juice",
    "got it",
    // Three of four words, the least that counts.
    "uh behind the juice",
  ])
    expect({ heard, repeats: repeatsVoice(heard, SPOKEN) }).toEqual({
      heard,
      repeats: true,
    });
});

it("lets the member's own words through", () => {
  for (const heard of [
    "Is the juice still good?",
    // The voice's words, but no run of them.
    "the door is behind the milk fridge",
    // Two of three words.
    "buy the juice",
    "",
    "...",
  ])
    expect({ heard, repeats: repeatsVoice(heard, SPOKEN) }).toEqual({
      heard,
      repeats: false,
    });
  // A part of a word is not the word.
  expect(repeatsVoice("he", ["The milk"])).toBe(false);
  expect(repeatsVoice("the milk", [])).toBe(false);
});

// The mic can lose the start of the first word, and of no other.
it("takes the end of a word for it only at the start", () => {
  const spoken = ["Yes, I hear you."];
  expect(repeatsVoice("es, I hear", spoken)).toBe(true);
  expect(repeatsVoice("s, I hear", spoken)).toBe(false);
  expect(repeatsVoice("I ear you", spoken)).toBe(false);
  // Alone it can be the member's "no" over a "piano".
  expect(repeatsVoice("es", spoken)).toBe(false);
});

// Chinese and Japanese put no spaces between words; Catalan has accents.
it("works in every language", () => {
  const rows: [string, string, boolean][] = [
    ["冰箱里还有牛奶和两个鸡蛋。", "冰箱里还有牛奶", true],
    ["冰箱里还有牛奶和两个鸡蛋。", "再买一些面包和水果", false],
    ["冷蔵庫に牛乳があります。", "冷蔵庫に牛乳が", true],
    ["冷蔵庫に牛乳があります。", "パンも買ってください", false],
    ["Demà hi haurà reunió a les nou.", "demà hi haurà reunió", true],
    ["Demà hi haurà reunió a les nou.", "Avui no puc venir", false],
  ];
  for (const [spoken, heard, repeats] of rows)
    expect({ heard, repeats: repeatsVoice(heard, [spoken]) }).toEqual({
      heard,
      repeats,
    });
});
