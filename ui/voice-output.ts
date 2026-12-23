// Read aloud through the office server (tasks 4481e64b, 29f0c0b1): the reply
// text in the parts one speech request takes.

import { MAX_SPEAK_WEIGHT, speechWeight } from "../shared/voice.ts";

// After ". " and the like, and after a Chinese or Japanese mark with its
// closing quote, where no space follows. A space stays with the text before it.
const SENTENCE_END =
  /(?<=[.!?] )|(?<=[。！？][”’」』）]*)(?![”’」』）。！？ ])|(?<=[。！？][”’」』）]* )/;

// Sentence boundaries first, then word boundaries, then a hard cut. Every part
// is non-empty and weighs at most `max`, and parts are filled as far as they
// go: each one is a request.
export function splitSpeechChunks(
  text: string,
  max: number = MAX_SPEAK_WEIGHT,
): string[] {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return [];
  const fits = (unit: string) => speechWeight(unit.trimEnd()) <= max;
  const units: string[] = [];
  for (const sentence of collapsed.split(SENTENCE_END)) {
    if (fits(sentence)) {
      units.push(sentence);
      continue;
    }
    for (const word of sentence.split(/(?<= )/)) {
      if (fits(word)) units.push(word);
      else units.push(...cutByWeight(word, max));
    }
  }
  const chunks: string[] = [];
  let current = "";
  let weight = 0;
  for (const unit of units) {
    if (current && weight + speechWeight(unit.trimEnd()) > max) {
      chunks.push(current.trimEnd());
      current = "";
      weight = 0;
    }
    current += unit;
    weight += speechWeight(unit);
  }
  chunks.push(current.trimEnd());
  return chunks;
}

// A word over max, cut anywhere between two characters.
function cutByWeight(word: string, max: number): string[] {
  const pieces: string[] = [];
  let piece = "";
  let weight = 0;
  for (const char of word) {
    const more = speechWeight(char);
    if (piece && weight + more > max) {
      pieces.push(piece);
      piece = "";
      weight = 0;
    }
    piece += char;
    weight += more;
  }
  if (piece.trim()) pieces.push(piece);
  return pieces;
}
