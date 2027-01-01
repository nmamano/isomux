// Whether a transcript of the member is the voice itself, heard through the
// mic (task d49f6630): it repeats what the voice said or was given to say.

const REPEATED_SHARE = 0.75;

// Words without case or marks. A script that writes no spaces gives a word
// for each character.
export function wordsOf(text: string): string[] {
  return (
    text
      .toLowerCase()
      .match(
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{M}\p{N}]+/gu,
      ) ?? []
  );
}

// The browser's echo cancelling needs a moment after the voice starts, and the
// mic then loses the start of a word: "es" of "Yes" (task fa2ece93). More than
// half of the word must be there: a member's "no" ends "Bueno" too.
function isEndOf(part: string, word: string): boolean {
  return part !== word && part.length * 2 > word.length && word.endsWith(part);
}

// The first word of `a` can be the end of a word of `b`.
function longestRun(a: readonly string[], b: readonly string[]): number {
  let best = 0;
  let above = new Array<number>(b.length + 1).fill(0);
  for (const [i, word] of a.entries()) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 0; j < b.length; j++) {
      if (word !== b[j] && !(i === 0 && isEndOf(word, b[j]))) continue;
      row[j + 1] = above[j] + 1;
      best = Math.max(best, row[j + 1]);
    }
    above = row;
  }
  return best;
}

// `heard` is the member's transcript; `spoken` the voice's recent texts. True
// when one run of the voice's words covers most of it, so an echo with a wrong
// word at its edge counts, and a question in the voice's words does not.
export function repeatsVoice(
  heard: string,
  spoken: readonly string[],
): boolean {
  const words = wordsOf(heard);
  if (words.length === 0) return false;
  return spoken.some((text) => {
    const said = wordsOf(text);
    // A single word is compared whole: see endsWordOf for the rest.
    if (words.length === 1) return said.includes(words[0]);
    return longestRun(words, said) >= words.length * REPEATED_SHARE;
  });
}

// True when the transcript is one word, and a word of `spoken` ends with it.
// A real "no" over "uno" or "sí" over "así" is taken for one, so the caller
// gives only what sounded just then, and only at the start of a reading.
export function endsWordOf(heard: string, spoken: string): boolean {
  const words = wordsOf(heard);
  return (
    words.length === 1 &&
    wordsOf(spoken).some((word) => isEndOf(words[0], word))
  );
}
