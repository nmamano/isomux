// Recording mode and the scene labels that are fitted in JS (task 538abf79):
// the wall doors, the room-name plate and the back room's board. Recording
// mode's layer rewrites drawn text only after React commits, so a label
// fitted to the real name keeps the real name's lines and width, and a cut
// real name can leave a fragment of a hidden word that no rule matches. Each
// label must fit the text it shows. The office overview's plaques are in
// overview/OfficeOverview-plaques.dom.test.tsx.
//
// happy-dom's getComputedTextLength returns 0, so it is stubbed at 6 px a
// code point: a 12-code-point line fills the door's 72 px.

import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, cleanup, render } = await import("@testing-library/react");
const { setRecording, setRecordingRules } =
  await import("../recording-mode.ts");
const { RoomNamePlate, WallDoors } = await import("./Floor.tsx");
const { StoreProvider } = await import("../store.tsx");
const { LanguageProvider } = await import("../i18n.tsx");
const { backAgents, show } =
  await import("../test-support/back-room-fixture.tsx");

type RecordingWord = import("../../shared/recording-redact.ts").RecordingWord;

// The class, kept: the harness removes the DOM globals before afterAll.
const TextElement = SVGTextElement;
const own = Object.getOwnPropertyDescriptor(
  TextElement.prototype,
  "getComputedTextLength",
);
beforeAll(() => {
  Object.defineProperty(TextElement.prototype, "getComputedTextLength", {
    configurable: true,
    value(this: SVGTextElement) {
      return [...(this.textContent ?? "")].length * 6;
    },
  });
});
afterAll(() => {
  if (own)
    Object.defineProperty(TextElement.prototype, "getComputedTextLength", own);
  else
    delete (TextElement.prototype as { getComputedTextLength?: unknown })
      .getComputedTextLength;
});
afterEach(() => {
  cleanup();
  setRecording(false);
});

// The real word, its stand-in, and the room whose name is that stand-in
// spelled out, which every label must draw exactly as the redacted one.
const WORD = "AntiFeed";
const LONG_STAND_IN = "Supercalifragilistic Corp";
// A word too wide for a door line and the plate even at the smallest size
// (door 24, plate 42 code points): a fitter that cuts the real name cuts
// inside it.
const WIDE = "Zyxwvutsrqponmlkjihgfedcba".repeat(2);

function words(antiFeed: string): RecordingWord[] {
  return [
    { word: WORD, standIn: antiFeed },
    { word: WIDE, standIn: "Q" },
  ];
}

async function recordWith(list: RecordingWord[]): Promise<void> {
  await act(async () => {
    setRecording(true);
    setRecordingRules({
      officeHosts: [location.host],
      otherOffices: [],
      words: list,
      members: [],
      paths: false,
    });
  });
  // The layer's observer runs in a microtask after the commit.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

// Any 3 code points of the hidden word, in order, in the drawn text.
function leaks(drawn: string, word: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 3 <= word.length; i++)
    if (drawn.includes(word.slice(i, i + 3))) out.push(word.slice(i, i + 3));
  return out;
}

// A door's drawn label: its lines and font size (the hidden measuring text
// has no tspans).
function doorLabels(root: ParentNode): { lines: string[]; size: string }[] {
  return [...root.querySelectorAll("text")]
    .filter((t) => t.querySelector("tspan"))
    .map((t) => ({
      lines: [...t.querySelectorAll("tspan")].map((s) => s.textContent ?? ""),
      size: t.getAttribute("font-size") ?? "",
    }));
}

it("draws a door label in the lines of the name it shows, also after the word list changes", async () => {
  const view = render(
    <StoreProvider>
      <LanguageProvider>
        <div data-pair="redacted">
          <WallDoors leftDoor={{ label: `${WORD} Dev` }} />
        </div>
        <div data-pair="spelled">
          <WallDoors
            leftDoor={{ label: `${LONG_STAND_IN} Dev` }}
            rightDoor={{ label: "Q Dev" }}
          />
        </div>
      </LanguageProvider>
    </StoreProvider>,
  );
  const pair = (name: string) =>
    doorLabels(view.container.querySelector(`[data-pair="${name}"]`)!);
  // Off: the real names, each wrapped to the door.
  await act(async () => {});
  expect(pair("redacted")).toHaveLength(1);
  expect(pair("redacted")[0].lines.join(" ")).toBe(`${WORD} Dev`);

  await recordWith(words(LONG_STAND_IN));
  const [redacted] = pair("redacted");
  const [spelled, short] = pair("spelled");
  // The enabling condition: the stand-in needs more lines than the word.
  expect(spelled.lines.length).toBeGreaterThan(1);
  // Its long word wider than a line at full size shrinks the label and
  // shows whole on one line: lines break only between words.
  expect(spelled.lines[0]).toBe(LONG_STAND_IN.split(" ")[0]);
  expect(Number(spelled.size)).toBeLessThan(12);
  expect(redacted).toEqual(spelled);

  // A shorter stand-in while the mode stays on: the label is fitted again.
  await recordWith(words("Q"));
  expect(pair("redacted")[0]).toEqual(short);
  view.unmount();
});

// The plate's drawn geometry: every rect width, the font size and the lines.
function plate(root: ParentNode) {
  const g = root.querySelector("[data-room-name-plate]")!;
  const text = [...g.querySelectorAll("text")].find((t) =>
    t.querySelector("tspan"),
  );
  return {
    widths: [...g.querySelectorAll("rect")].map((r) => r.getAttribute("width")),
    size: text?.getAttribute("font-size") ?? "",
    lines: [...(text?.querySelectorAll("tspan") ?? [])].map(
      (s) => s.textContent ?? "",
    ),
  };
}

it("sizes the room-name plate to the name it shows, also after the word list changes", async () => {
  const view = render(
    <StoreProvider>
      <LanguageProvider>
        {[`${WORD} Dev`, `${LONG_STAND_IN} Dev`, "Q Dev"].map((name) => (
          <svg key={name} data-plate={name}>
            <RoomNamePlate name={name} />
          </svg>
        ))}
      </LanguageProvider>
    </StoreProvider>,
  );
  const of = (name: string) =>
    plate(view.container.querySelector(`[data-plate="${name}"]`)!);
  await act(async () => {});
  expect(of(`${WORD} Dev`).lines.join(" ")).toBe(`${WORD} Dev`);

  await recordWith(words(LONG_STAND_IN));
  // The enabling condition: the two names draw at different widths.
  expect(of(`${LONG_STAND_IN} Dev`).widths).not.toEqual(of("Q Dev").widths);
  expect(of(`${WORD} Dev`)).toEqual(of(`${LONG_STAND_IN} Dev`));

  await recordWith(words("Q"));
  expect(of(`${WORD} Dev`)).toEqual(of("Q Dev"));
  view.unmount();
});

// A board line's name and topic as drawn.
function boardText(root: ParentNode, id: string): string[] {
  return [...root.querySelectorAll(`[data-back-board-line="${id}"] text`)].map(
    (t) => t.textContent ?? "",
  );
}

it("cuts a back-room board line from the name and topic it shows", async () => {
  const [a, b] = backAgents(2);
  const agents = [
    { ...a, name: `${WORD} ${WORD}`, topic: `fix ${WORD} ${WORD}` },
    {
      ...b,
      name: `${LONG_STAND_IN} ${LONG_STAND_IN}`,
      topic: `fix ${LONG_STAND_IN} ${LONG_STAND_IN}`,
    },
  ] as ReturnType<typeof backAgents>;
  await recordWith(words(LONG_STAND_IN));
  const { view } = show(agents);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  const spelled = boardText(view.container, b.id);
  // The enabling condition: the spelled-out name and topic are cut.
  expect(spelled.map((s) => s.endsWith("…"))).toEqual([true, true]);
  expect(boardText(view.container, a.id)).toEqual(spelled);
});

// A real name cut inside a hidden word leaves a piece that no rule matches.
// The wide word is cut with an ellipsis on a door line and the plate, and by
// the column on the board; its stand-in "Q" fits whole.
it("never draws a piece of a hidden word where a long name is cut", async () => {
  const label = `${WIDE} ${WIDE} ${WIDE}`;
  const view = render(
    <StoreProvider>
      <LanguageProvider>
        <WallDoors leftDoor={{ label }} />
        <svg data-plate="">
          <RoomNamePlate name={label} />
        </svg>
      </LanguageProvider>
    </StoreProvider>,
  );
  const [a] = backAgents(1);
  const board = show([
    { ...a, name: `Team ${WIDE}`, topic: `fix the ${WIDE}` },
  ]);
  await act(async () => {});
  // The enabling condition: off, each label is cut inside the word, so a
  // piece of it shows.
  const cut = () => ({
    door: doorLabels(view.container)[0].lines.join(" "),
    plate: plate(view.container).lines.join(" "),
    board: boardText(board.view.container, a.id).join(" "),
  });
  const off = cut();
  const piece = (text: string) =>
    text
      .replace(/…/g, " ")
      .split(/\s+/)
      .some((w) => w.length >= 3 && w !== WIDE && WIDE.includes(w));
  expect([piece(off.door), piece(off.plate), piece(off.board)]).toEqual([
    true,
    true,
    true,
  ]);

  await recordWith(words(LONG_STAND_IN));
  const on = cut();
  expect({
    door: leaks(on.door, WIDE),
    plate: leaks(on.plate, WIDE),
    board: leaks(on.board, WIDE),
  }).toEqual({ door: [], plate: [], board: [] });
  for (const text of Object.values(on)) expect(text).toContain("Q");
});
