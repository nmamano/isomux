// How a search field of the office matches a name: accents and capitals
// ignored, a name that starts with the query first. The sidebar search
// (ui/chat-sidebar.ts) and the searchable menu (ui/search-picker.ts) use it.

/**
 * How well a name matches a query, or null when a word of the query is not in
 * it, and for a blank query. 0: the name starts with the query; 1: each word
 * of the query starts a word of the name; 2: each word is somewhere in it.
 */
export function searchRank(name: string, query: string): number | null {
  const whole = searchText(query).trim().replace(/\s+/g, " ");
  if (whole === "") return null;
  const words = whole.split(" ");
  const text = searchText(name);
  if (!words.every((w) => text.includes(w))) return null;
  if (text.startsWith(whole)) return 0;
  return words.every((w) => startsWord(text, w)) ? 1 : 2;
}

// Lower case, accents stripped: "José" reads as "jose".
function searchText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function startsWord(name: string, word: string): boolean {
  for (let i = name.indexOf(word); i !== -1; i = name.indexOf(word, i + 1))
    if (i === 0 || !/[\p{L}\p{N}]/u.test(name[i - 1])) return true;
  return false;
}
