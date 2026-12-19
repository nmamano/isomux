// The office overview's plaques in Recording mode (task 538abf79). The mode's
// layer rewrites the drawn name after the commit, so a plaque sized and cut
// from the real name keeps the real name's width, and a cut inside a hidden
// word leaves a piece no rule matches. The plaque fits the name it shows.
// The scene's other labels are in ui/office/recording-labels.dom.test.tsx.
// happy-dom has no canvas, so the overview measures text by its length; the
// overview gets a phone's size, as in OfficeOverview-plaques.dom.test.tsx.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setAgents, setRooms, setSelfUser, setUpChatSidebarTests } =
  await import("../../test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, withReducedMotion } =
  await import("../../test-support/overview-fixture.ts");
const { shimEmit } = await import("../../ws.ts");
const { setRecording } = await import("../../recording-mode.ts");
const { selfUserRecord } =
  await import("../../test-support/language-fixture.tsx");

type RecordingWord =
  import("../../../shared/recording-redact.ts").RecordingWord;

setUpChatSidebarTests();

const PHONE = { w: 390, h: 700 };

// The overview's root reads its size from clientWidth and clientHeight.
const saved = {
  w: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
  h: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
};
beforeEach(() => {
  const size = (el: HTMLElement, px: number, real?: PropertyDescriptor) =>
    el.hasAttribute("data-office-overview")
      ? px
      : ((real?.get?.call(el) as number | undefined) ?? 0);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return size(this, PHONE.w, saved.w);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return size(this, PHONE.h, saved.h);
    },
  });
});
afterEach(() => {
  setRecording(false);
  if (saved.w)
    Object.defineProperty(HTMLElement.prototype, "clientWidth", saved.w);
  if (saved.h)
    Object.defineProperty(HTMLElement.prototype, "clientHeight", saved.h);
});

const WORD = "AntiFeed";
const LONG_STAND_IN = "Supercalifragilistic Corp";
// Wider than a phone plaque: a plaque fitted to the real name cuts inside it.
const WIDE = "Zyxwvutsrqponmlkjih";
const RECORDED = [
  { id: "r1", name: `${WORD} Dev` },
  { id: "r2", name: `${LONG_STAND_IN} Dev` },
  { id: "r3", name: "Q Dev" },
  { id: "r4", name: `${WIDE} ${WIDE} ${WIDE}` },
].map((r) => ({ ...r, prompt: null, canCloseWhenEmpty: true }));

const words = (antiFeed: string): RecordingWord[] => [
  { word: WORD, standIn: antiFeed },
  { word: WIDE, standIn: "Q" },
];

// A plaque's drawn text and both rect widths (shadow and plaque).
function drawn(root: HTMLElement, id: string) {
  const g = root.querySelector(`[data-overview-plaque="${id}"]`)!;
  return {
    name: g.querySelector("text")?.textContent ?? "",
    widths: [...g.querySelectorAll("rect")].map((r) => r.getAttribute("width")),
  };
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

it("in Recording mode, a plaque is as wide as the name it shows and never shows a piece of a hidden word", async () => {
  setRooms(RECORDED);
  setAgents([]);
  setSelfUser({
    allowedRooms: RECORDED.map((r) => r.id),
    recordingWords: words(LONG_STAND_IN),
  });
  await withReducedMotion(async () => {
    const view = await bootIn("r1", { phone: true });
    await clickTab(view);
    const root = overview(view)!;
    // Off: the real names; the wide name is cut inside the word.
    expect(drawn(root, "r1").name).toBe(`${WORD} Dev`);
    const off = drawn(root, "r4").name;
    expect(
      off
        .replace(/…/g, " ")
        .split(/\s+/)
        .some((w) => w.length >= 3 && w !== WIDE && WIDE.includes(w)),
    ).toBe(true);

    await act(async () => setRecording(true));
    await settle();
    // The enabling condition: the two spelled-out names differ in width.
    expect(drawn(root, "r2").widths).not.toEqual(drawn(root, "r3").widths);
    expect(drawn(root, "r1")).toEqual(drawn(root, "r2"));
    const wide = drawn(root, "r4").name;
    expect(
      [...Array(WIDE.length - 2).keys()]
        .map((i) => WIDE.slice(i, i + 3))
        .filter((piece) => wide.includes(piece)),
    ).toEqual([]);
    expect(wide).toContain("Q");

    // A shorter stand-in while the mode stays on: the plaque is fitted again.
    await act(async () =>
      shimEmit({
        type: "user_self_updated",
        user: {
          ...selfUserRecord(null),
          id: "u1",
          name: "member",
          role: "member",
          allowedRooms: RECORDED.map((r) => r.id),
          recordingWords: words("Q"),
        },
      } as never),
    );
    await settle();
    expect(drawn(root, "r1")).toEqual(drawn(root, "r3"));
    view.unmount();
  });
});
