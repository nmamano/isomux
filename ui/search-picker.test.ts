import { describe, expect, it } from "bun:test";
import {
  searchPickerSections,
  type PickerItem,
  type PickerSection,
} from "./search-picker.ts";

const item = (label: string, digits?: string): PickerItem => ({
  value: label,
  label,
  ...(digits ? { digits } : {}),
});
const section = (
  id: string,
  items: PickerItem[],
  always = false,
): PickerSection => ({ id, items, ...(always ? { always } : {}) });
const found = (sections: PickerSection[], query: string) =>
  searchPickerSections(sections, query).map((s) => [
    s.id,
    s.items.map((i) => i.label),
  ]);

describe("searchPickerSections", () => {
  it("a blank query lists every section with items, as given", () => {
    const sections = [
      section("self", []),
      section("fixed", [item("By number")], true),
      section("groups", [item("Zumba"), item("Aikido")]),
    ];
    for (const query of ["", "  "])
      expect(found(sections, query), JSON.stringify(query)).toEqual([
        ["fixed", ["By number"]],
        ["groups", ["Zumba", "Aikido"]],
      ]);
  });

  it("finds names without accents and capitals: the best match first, and a tie keeps the given order", () => {
    const people = section("people", [
      item("Mariajosé"), // inside a word
      item("Tía José"), // starts a word
      item("Zoe"),
      item("José Zeta"), // starts the name
      item("JOSE Alba"), // starts the name, given later
    ]);
    expect(found([people], "jose")).toEqual([
      ["people", ["José Zeta", "JOSE Alba", "Tía José", "Mariajosé"]],
    ]);
  });

  it("puts the section with the best match first, a tie keeps the given order", () => {
    const groups = section("groups", [item("The choir"), item("Tennis")]);
    const people = section("people", [item("Chloe"), item("Tess")]);
    expect(found([groups, people], "ch")).toEqual([
      ["people", ["Chloe"]],
      ["groups", ["The choir"]],
    ]);
    expect(found([groups, people], "te")).toEqual([
      ["groups", ["Tennis"]],
      ["people", ["Tess"]],
    ]);
  });

  it("an always section is not filtered and comes last in a search, also when nothing matches", () => {
    const sections = [
      section("fixed", [item("By number")], true),
      section("people", [item("Dad")]),
    ];
    expect(found(sections, "dad")).toEqual([
      ["people", ["Dad"]],
      ["fixed", ["By number"]],
    ]);
    expect(found(sections, "nobody")).toEqual([["fixed", ["By number"]]]);
  });

  describe("by number", () => {
    const sections = [
      section("groups", [item("Choir")]),
      section("people", [
        item("Mum", "447700900123"),
        item("Dad", "447700900124"),
        item("No number"),
      ]),
    ];
    const DAD = [["people", ["Dad"]]];

    for (const query of [
      "447700900124",
      "+44 7700 900 124",
      " (7700) 900-124 ",
      "900.124",
      // As it is dialled at home, and from abroad.
      "07700 900124",
      "0044 7700 900124",
    ])
      it(`"${query}" finds the person`, () => {
        expect(found(sections, query)).toEqual(DAD);
      });

    it("only zeros are searched as they are", () => {
      expect(found(sections, "00")).toEqual([["people", ["Mum", "Dad"]]]);
      expect(found(sections, "0000")).toEqual([]);
    });

    it("signs with no digit, and digits beside letters, are no number", () => {
      for (const query of ["+", "- .", "()", "flat 900124", "900124a"])
        expect(found(sections, query), query).toEqual([]);
    });

    it("comes after every match by name, in the section and between sections", () => {
      const people = section("people", [
        item("Dad", "447700902027"),
        item("Ana x2027", "447700900125"),
      ]);
      expect(found([people], "2027")).toEqual([
        ["people", ["Ana x2027", "Dad"]],
      ]);
      expect(
        found(
          [
            section("people", [item("Dad", "447700902027")]),
            section("groups", [item("Class of x2027")]),
          ],
          "2027",
        ),
      ).toEqual([
        ["groups", ["Class of x2027"]],
        ["people", ["Dad"]],
      ]);
    });
  });
});
