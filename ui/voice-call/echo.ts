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

function longestRun(a: readonly string[], b: readonly string[]): number {
  let best = 0;
  let above = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 0; j < b.length; j++) {
      if (word !== b[j]) continue;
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
  return spoken.some(
    (text) => longestRun(words, wordsOf(text)) >= words.length * REPEATED_SHARE,
  );
}
