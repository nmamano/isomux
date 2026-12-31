// What a searchable menu (ui/components/SearchPicker.tsx) lists for a query.

import { searchRank } from "./search-text.ts";

export interface PickerItem {
  value: string;
  label: string;
  // The label is data (a person's or a group's name), not our own copy.
  data?: boolean;
  // Beside the label, dimmed: a person's number.
  detail?: string;
  // The digits a number search looks in.
  digits?: string;
}

export interface PickerSection {
  id: string;
  label?: string;
  items: PickerItem[];
  // Never filtered, and last in a search.
  always?: boolean;
}

// After every match by name (searchRank).
const NUMBER_RANK = 3;

/**
 * The sections with items for a query; all of them for a blank one. An item
 * matches by its name, or by its number when the query is one. The best match
 * comes first, among the items and among the sections; a tie keeps the given
 * order.
 */
export function searchPickerSections(
  sections: readonly PickerSection[],
  query: string,
): PickerSection[] {
  if (query.trim() === "") return sections.filter((s) => s.items.length > 0);
  const numbers = queryNumbers(query);
  const rankOf = (item: PickerItem): number | null =>
    searchRank(item.label, query) ??
    (numbers.some((n) => item.digits?.includes(n)) ? NUMBER_RANK : null);
  const found = sections
    .filter((s) => !s.always)
    .flatMap((section) => {
      const hits = section.items
        .flatMap((item) => {
          const rank = rankOf(item);
          return rank === null ? [] : [{ item, rank }];
        })
        .sort((a, b) => a.rank - b.rank);
      return hits.length === 0
        ? []
        : [
            {
              section: { ...section, items: hits.map((h) => h.item) },
              rank: hits[0].rank,
            },
          ];
    })
    .sort((a, b) => a.rank - b.rank)
    .map((f) => f.section);
  return [...found, ...sections.filter((s) => s.always && s.items.length > 0)];
}

// The digits to look for when the query is a number, else none. A number
// dialled at home or from abroad starts with zeros that the full one lacks.
function queryNumbers(query: string): string[] {
  const digits = query.replace(/[\s+\-.()]/g, "");
  if (!/^[0-9]+$/.test(digits)) return [];
  const bare = digits.replace(/^0+/, "");
  return bare === "" ? [digits] : [digits, bare];
}
