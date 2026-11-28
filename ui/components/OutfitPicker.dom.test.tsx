import { describe, expect, it, mock } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render } = await import("@testing-library/react");
const { OutfitPicker } = await import("./OutfitPicker.tsx");
const { ANIMALS } = await import("../../shared/outfit-options.ts");
const { en } = await import("../../shared/i18n/en.ts");
type AgentOutfit = import("../../shared/types.ts").AgentOutfit;

const HUMAN: AgentOutfit = {
  color: "#4A90D9",
  hair: "#8B4513",
  hairStyle: "long",
  skin: "#C68642",
  beard: "goatee",
  accessory: "glasses",
  hat: "beanie",
  costume: "astronaut",
};

// The rows a head that is not human has no use for.
const HUMAN_ROWS = [
  en["dialogs.agent.skin"],
  en["dialogs.agent.hairColor"],
  en["dialogs.agent.hairStyle"],
  en["dialogs.agent.hat"],
  en["dialogs.agent.beard"],
];
const KEPT_ROWS = [
  en["dialogs.agent.costume"],
  en["dialogs.agent.shirt"],
  en["dialogs.agent.accessory"],
];

function draw(outfit: AgentOutfit) {
  const onChange = mock((_next: AgentOutfit) => {});
  const view = render(<OutfitPicker outfit={outfit} onChange={onChange} />);
  const fieldsets = [...view.container.querySelectorAll("fieldset")];
  // A row's name is its legend's own text, before the selected-option span.
  const rows = fieldsets.map(
    (f) => f.querySelector("legend")?.firstChild?.textContent ?? "",
  );
  // The Costume and Accessory tiles show the chosen animal too, so the Head
  // row is found by its name like the others.
  const headRows = fieldsets.filter(
    (_f, i) => rows[i] === en["dialogs.agent.head"],
  );
  const headTiles =
    headRows.length === 1
      ? [...headRows[0].querySelectorAll<HTMLButtonElement>("button")]
      : [];
  const tileAnimal = (tile: Element) =>
    tile
      .querySelector("[data-animal-head]")
      ?.getAttribute("data-animal-head") ?? "human";
  return { view, onChange, rows, headRows, headTiles, tileAnimal };
}

function tileFor(
  picker: ReturnType<typeof draw>,
  animal: string,
): HTMLButtonElement {
  const tile = picker.headTiles.find((t) => picker.tileAnimal(t) === animal);
  if (!tile) throw new Error(`no Head tile for ${animal}`);
  return tile;
}

function pressed(picker: ReturnType<typeof draw>): string[] {
  return picker.headTiles
    .filter((t) => t.getAttribute("aria-pressed") === "true")
    .map(picker.tileAnimal);
}

describe("OutfitPicker head", () => {
  it("offers a human head and each species once", () => {
    const picker = draw(HUMAN);
    expect(picker.headRows.length).toBe(1);
    expect(picker.headTiles.map(picker.tileAnimal).sort()).toEqual(
      ["human", ...ANIMALS].sort(),
    );
    picker.view.unmount();
  });

  it("shows the head alone in its tiles, without costume, hat or accessory", () => {
    const picker = draw(HUMAN);
    expect(picker.headTiles.length).toBe(ANIMALS.length + 1);
    const covered = picker.headTiles.filter(
      (t) => t.querySelector("[data-costume-head]") !== null,
    );
    expect(covered.length).toBe(0);
    picker.view.unmount();
  });

  it("shows every row for a human head", () => {
    const picker = draw(HUMAN);
    expect(pressed(picker)).toEqual(["human"]);
    for (const row of [...HUMAN_ROWS, ...KEPT_ROWS])
      expect({ row, shown: picker.rows.includes(row) }).toEqual({
        row,
        shown: true,
      });
    picker.view.unmount();
  });

  it("hides skin, hair, hat and beard for an animal head and keeps the rest", () => {
    const picker = draw({ ...HUMAN, animal: "fox" });
    expect(pressed(picker)).toEqual(["fox"]);
    for (const row of HUMAN_ROWS)
      expect({ row, shown: picker.rows.includes(row) }).toEqual({
        row,
        shown: false,
      });
    for (const row of KEPT_ROWS)
      expect({ row, shown: picker.rows.includes(row) }).toEqual({
        row,
        shown: true,
      });
    picker.view.unmount();
  });

  it("shows an unknown animal as a human head", () => {
    const picker = draw({
      ...HUMAN,
      animal: "dragon",
    } as unknown as AgentOutfit);
    expect(pressed(picker)).toEqual(["human"]);
    expect(picker.rows.includes(en["dialogs.agent.hairStyle"])).toBe(true);
    picker.view.unmount();
  });

  it("sets the species and keeps every other field", () => {
    const picker = draw(HUMAN);
    fireEvent.click(tileFor(picker, "owl"));
    expect(picker.onChange.mock.calls.length).toBe(1);
    expect(picker.onChange.mock.calls[0][0]).toEqual({
      ...HUMAN,
      animal: "owl",
    });
    picker.view.unmount();
  });

  it("goes back to the stored human look on Human", () => {
    const picker = draw({ ...HUMAN, animal: "panda" });
    fireEvent.click(tileFor(picker, "human"));
    expect(picker.onChange.mock.calls.length).toBe(1);
    const next = picker.onChange.mock.calls[0][0];
    // The key is gone, not undefined: a human outfit stays as it was saved.
    expect(Object.keys(next).sort()).toEqual(Object.keys(HUMAN).sort());
    expect(next).toEqual(HUMAN);
    picker.view.unmount();
  });
});
