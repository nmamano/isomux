// The start of an ask's question, for the "about this ask" prefix the ask
// card puts in front of the chat draft (AskAboutButton): one line, at most
// EXCERPT_POINTS code points, cut at a word where the language has spaces.

import { oneLinePlainText } from "../members-chat/one-line-text.ts";
import { shortenKeepingWords } from "../shorten.ts";

const EXCERPT_POINTS = 40;
// A cut backs off to a space only past this point; a hard cut is better than
// an excerpt of one short word.
const MIN_WORD_CUT = 20;

// The excerpt goes into the member's draft and is sent, so it keeps the real
// words; in recording mode a cut never splits a hidden word.
export function askExcerpt(prompt: string): string {
  return shortenKeepingWords(oneLinePlainText(prompt), EXCERPT_POINTS + 1, {
    breakAfter: MIN_WORD_CUT,
  });
}
