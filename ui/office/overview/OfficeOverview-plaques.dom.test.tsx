// The office overview's plaques on a phone with many rooms (task 6edb6b07,
// agreed with the worker after the look check): a name wider than the room
// pitch ends in "…" while the room's hit target keeps the full name, and no
// plaque covers another on its row or leaves the screen, also where the
// screen edge moves a plaque onto its neighbour. happy-dom lays nothing out
// and measures text by its length, so the test gives the overview a phone's
// size. The setup is in ui/test-support/chat-sidebar-fixture.tsx and
// overview-fixture.ts.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../../test-support/dom.ts";

setUpDomTestFile();

const { setRooms, setUpChatSidebarTests } =
  await import("../../test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickTab, overview, target, withReducedMotion } =
  await import("../../test-support/overview-fixture.ts");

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
  if (saved.w)
    Object.defineProperty(HTMLElement.prototype, "clientWidth", saved.w);
  if (saved.h)
    Object.defineProperty(HTMLElement.prototype, "clientHeight", saved.h);
});

const LONG = "Customer Onboarding Experiments and Reviews";
// 24 rooms, 5 to a row: short names, and mid-length ones at the two ends
// of rows, where the screen edge pushes them onto their neighbours.
const ROOMS = Array.from({ length: 24 }, (_, n) => ({
  id: `r${n + 1}`,
  name:
    n === 11
      ? LONG
      : [3, 4, 5, 6, 16, 17, 18, 19].includes(n)
        ? `Support Room ${n + 1}`
        : `R${n + 1}`,
  prompt: null,
  canCloseWhenEmpty: true,
}));

interface Plaque {
  id: string;
  name: string;
  left: number;
  right: number;
  y: number;
}

function plaques(root: HTMLElement): Plaque[] {
  return [...root.querySelectorAll<SVGGElement>("[data-overview-plaque]")].map(
    (g) => {
      const [x, y] = (g.getAttribute("transform") ?? "")
        .replace(/[^\d.\s-]/g, " ")
        .trim()
        .split(/\s+/)
        .map(Number);
      // The second rect is the plaque; the first is its shadow.
      const w = Number(g.querySelectorAll("rect")[1].getAttribute("width"));
      return {
        id: g.getAttribute("data-overview-plaque") ?? "",
        name: g.querySelector("text")?.textContent ?? "",
        left: x - w / 2,
        right: x + w / 2,
        y,
      };
    },
  );
}

it("on a phone, a long name ends in … with the full name on the room, and no plaque covers another or leaves the screen", async () => {
  setRooms(ROOMS);
  await withReducedMotion(async () => {
    const view = await bootIn("r1", { phone: true });
    await clickTab(view);
    const all = plaques(overview(view)!);
    expect(all).toHaveLength(25);

    const long = all.find((p) => p.id === "r12")!;
    expect(long.name.endsWith("…")).toBe(true);
    expect(LONG.startsWith(long.name.slice(0, -1).trimEnd())).toBe(true);
    expect(target(view, "r12")?.getAttribute("aria-label")).toBe(LONG);
    expect(all.find((p) => p.id === "r1")?.name).toBe("R1");

    const rows = new Map<number, Plaque[]>();
    for (const p of all) rows.set(p.y, [...(rows.get(p.y) ?? []), p]);
    // The enabling condition: some row holds the mid-length names side by
    // side.
    expect(
      [...rows.values()].some(
        (row) => row.filter((p) => p.name.startsWith("Support")).length >= 2,
      ),
    ).toBe(true);
    for (const row of rows.values()) {
      row.sort((a, b) => a.left - b.left);
      for (let k = 1; k < row.length; k++)
        expect({
          pair: `${row[k - 1].id} ${row[k].id}`,
          apart: row[k - 1].right <= row[k].left,
        }).toEqual({ pair: `${row[k - 1].id} ${row[k].id}`, apart: true });
      for (const p of row)
        expect({
          id: p.id,
          onScreen: p.left >= 0 && p.right <= PHONE.w,
        }).toEqual({ id: p.id, onScreen: true });
    }
    view.unmount();
  });
});
