import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentOutfit, AgentState } from "../../shared/types.ts";
import { ANIMALS } from "../../shared/outfit-options.ts";
import { Window } from "happy-dom";
import { ANIMAL_PAW } from "./AnimalHead.tsx";
import { Character, faceLitColor } from "./Character.tsx";

const OUTFIT = {
  color: "#4A90D9",
  hair: "#222",
  hairStyle: "short" as const,
  skin: "#FFD5B8",
  beard: "none" as const,
  accessory: "headphones" as const,
  hat: "beanie" as const,
};

// The office stylesheet moves a figure whose svg has this class (FIGURE_CSS).
// The other two are motion that no stylesheet can stop.
const moves = (markup: string) => {
  const svg = /<svg[^>]*>/.exec(markup)?.[0] ?? "";
  return /class="fig /.test(svg) || /<animate|animation:/.test(markup);
};

describe("Character costumes", () => {
  const states: AgentState[] = [
    "idle",
    "thinking",
    "waiting_for_response",
    "error",
  ];
  it("keeps missing and unknown costumes identical to none in every pose", () => {
    for (const state of states) {
      const draw = (outfit: AgentOutfit) =>
        renderToStaticMarkup(<Character state={state} outfit={outfit} />);
      expect(draw({ ...OUTFIT, costume: "none" })).toBe(draw(OUTFIT));
      expect(draw({ ...OUTFIT, costume: "none" })).not.toContain(
        "data-costume-head",
      );
      expect(
        draw({ ...OUTFIT, costume: "banana" as AgentOutfit["costume"] }),
      ).toBe(draw(OUTFIT));
    }
  });
  it("keeps the uniform visible in all poses and in the 40px plaque portrait, which has no status", () => {
    const costumes = [
      "doctor",
      "police",
      "firefighter",
      "chef",
      "construction",
      "astronaut",
    ] as const;
    const poses = states.flatMap((state) => [
      { state, chat: false },
      { state, chat: true },
    ]);
    for (const costume of costumes) {
      for (const { state, chat } of poses) {
        const markup = renderToStaticMarkup(
          <Character
            state={state}
            outfit={{ ...OUTFIT, costume }}
            chat={chat}
          />,
        );
        expect(markup).toContain(`data-costume-body="${costume}"`);
        if (costume === "doctor")
          expect(markup).not.toContain("data-costume-head");
        else expect(markup).toContain(`data-costume-head="${costume}"`);
      }
      const portrait = renderToStaticMarkup(
        <Character
          state="idle"
          outfit={{ ...OUTFIT, costume }}
          portrait
          height={40}
        />,
      );
      expect(portrait).toContain(`data-costume-body="${costume}"`);
      // The plaque's size, from the character's own aspect ratio, and no
      // status: no motion and no zZ. The same agent asleep has both.
      expect(portrait).toContain('height="40"');
      expect(portrait).toContain('width="31"');
      const asleep = renderToStaticMarkup(
        <Character state="idle" outfit={{ ...OUTFIT, costume }} />,
      );
      for (const [markup, status] of [
        [asleep, true],
        [portrait, false],
      ] as const)
        expect([moves(markup), markup.includes("data-zzz")]).toEqual([
          status,
          status,
        ]);
      if (costume === "doctor")
        expect(portrait).not.toContain("data-costume-head");
      else expect(portrait).toContain(`data-costume-head="${costume}"`);
    }
  });
});

describe("Character animal heads", () => {
  // Every pose, the two of a chat, the plaque portrait and the chat avatar
  // crop (the avatar SVG route renders the same crop).
  const views: [string, (outfit: AgentOutfit) => string][] = [
    ...(["idle", "thinking", "waiting_for_response", "error"] as const).map(
      (state): [string, (outfit: AgentOutfit) => string] => [
        state,
        (outfit) =>
          renderToStaticMarkup(<Character state={state} outfit={outfit} />),
      ],
    ),
    ...(["idle", "thinking"] as const).map(
      (state): [string, (outfit: AgentOutfit) => string] => [
        `chat ${state}`,
        (outfit) =>
          renderToStaticMarkup(
            <Character state={state} outfit={outfit} chat />,
          ),
      ],
    ),
    [
      "portrait",
      (outfit) =>
        renderToStaticMarkup(
          <Character state="idle" outfit={outfit} portrait height={40} />,
        ),
    ],
    [
      "headCrop",
      (outfit) =>
        renderToStaticMarkup(
          <Character state="idle" outfit={outfit} portrait headCrop={64} />,
        ),
    ],
  ];
  const HUMAN_ONLY: Partial<AgentOutfit> = {
    skin: "#5C3A28",
    hair: "#E84393",
    hairStyle: "pigtails",
    beard: "full",
    hat: "cap",
  };

  it("draws the animal's head and ignores skin, hair, beard and hat in every view", () => {
    for (const animal of ANIMALS) {
      for (const [view, draw] of views) {
        const markup = draw({ ...OUTFIT, animal });
        expect({
          view,
          head: markup.includes(`data-animal-head="${animal}"`),
        }).toEqual({ view, head: true });
        expect({
          view,
          markup: draw({ ...OUTFIT, ...HUMAN_ONLY, animal }),
        }).toEqual({ view, markup });
      }
    }
  });

  it("keeps the human fields in play without an animal", () => {
    // The enabling condition of the test above: each of those fields does
    // change a human drawing.
    for (const [view, draw] of views) {
      for (const [field, value] of Object.entries(HUMAN_ONLY)) {
        expect({
          view,
          field,
          same: draw({ ...OUTFIT, [field]: value }) === draw(OUTFIT),
        }).toEqual({ view, field, same: false });
      }
    }
  });

  it("draws a human head for an unknown animal", () => {
    for (const [, draw] of views) {
      const human = draw(OUTFIT);
      expect(human).not.toContain("data-animal-head");
      for (const animal of ["dragon", "toString", ""])
        expect(draw({ ...OUTFIT, animal } as unknown as AgentOutfit)).toBe(
          human,
        );
    }
  });

  it("gives each species its own head", () => {
    const idle = views[0][1];
    const heads = new Set(ANIMALS.map((animal) => idle({ ...OUTFIT, animal })));
    expect(heads.size).toBe(ANIMALS.length);
  });

  it("keeps a costume's head covering on an animal", () => {
    for (const [view, draw] of views) {
      const markup = draw({ ...OUTFIT, animal: "fox", costume: "astronaut" });
      expect({
        view,
        animal: markup.includes('data-animal-head="fox"'),
        costume: markup.includes('data-costume-head="astronaut"'),
      }).toEqual({ view, animal: true, costume: true });
    }
  });

  it("paints the arms with the paw colour", () => {
    for (const animal of ANIMALS) {
      const paw = new RegExp(`<rect[^>]*fill="${ANIMAL_PAW[animal]}"`, "i");
      for (const state of ["thinking", "waiting_for_response"] as const)
        for (const chat of [false, true]) {
          const markup = renderToStaticMarkup(
            <Character
              state={state}
              outfit={{ ...OUTFIT, animal }}
              chat={chat}
            />,
          );
          expect({ animal, state, chat, paw: paw.test(markup) }).toEqual({
            animal,
            state,
            chat,
            paw: true,
          });
        }
    }
  });
});

// The character in a chat's launcher and header. The chat's stylesheet moves
// it and picks its right arm, so the drawing holds no motion of its own (SMIL
// and an inline animation run on under prefers-reduced-motion) and does not
// ask for the office's.
describe("Character in a chat", () => {
  const draw = (
    state: AgentState,
    more: Partial<Parameters<typeof Character>[0]> = {},
  ) =>
    renderToStaticMarkup(
      <Character state={state} outfit={OUTFIT} chat {...more} />,
    );
  const has = (markup: string) => ({
    wave: markup.includes("data-wave-arm"),
    rest: markup.includes("data-rest-arm"),
    laptop: markup.includes("data-laptop"),
    motion: moves(markup),
    asleep: markup.includes("data-zzz"),
  });

  it("stands awake between turns, with an arm to wave", () => {
    // The office's pose for the same state sleeps and moves.
    expect(has(draw("idle", { chat: false }))).toEqual({
      wave: false,
      rest: false,
      laptop: false,
      motion: true,
      asleep: true,
    });
    for (const state of ["idle", "waiting_for_response", "stopped"] as const)
      expect({ state, ...has(draw(state)) }).toEqual({
        state,
        wave: true,
        rest: true,
        laptop: false,
        motion: false,
        asleep: false,
      });
  });

  it("types on a laptop mid-turn, and sweats on the usual rule", () => {
    for (const state of ["thinking", "tool_executing"] as const) {
      expect({ state, ...has(draw(state)) }).toEqual({
        state,
        wave: false,
        rest: false,
        laptop: true,
        motion: false,
        asleep: false,
      });
      expect(draw(state)).not.toContain("data-sweat");
      expect(draw(state, { sweating: true })).toContain("data-sweat");
    }
  });

  it("shows background work in both poses", () => {
    for (const state of ["idle", "thinking"] as const) {
      expect(draw(state)).not.toContain("data-background-mark");
      expect(draw(state, { backgroundCount: 2 })).toContain(
        "data-background-mark",
      );
    }
  });

  it("keeps the office's error pose", () => {
    expect(draw("error")).toBe(draw("error", { chat: false }));
  });
});

// The screen light of the working pose at a desk, on an animal head. An animal head has
// several colours (a panda's white fur and black patches), so a wash in ONE lit
// face colour paints over the markings. The light must ADD the same gain to
// every pixel of the head that a human face gets, and only inside the face the
// head draws: outside it the backdrop is empty, and added light there is a dark
// smudge. Read through a parsed DOM, asserting strings only.
describe("Character animal heads under the screen light", () => {
  const parse = (markup: string) => {
    const doc = new Window().document;
    doc.body.innerHTML = markup;
    return doc;
  };
  const working = (outfit: AgentOutfit) =>
    parse(
      renderToStaticMarkup(
        <Character state="thinking" outfit={outfit} atDesk />,
      ),
    );
  const light = (doc: ReturnType<typeof parse>) => {
    const el = doc.querySelector("[data-face-light]");
    if (!el) throw new Error("no face light in the working pose");
    const ref = (attr: string) =>
      /^url\(#(.+)\)$/.exec(el.getAttribute(attr) ?? "")?.[1] ?? "";
    const stops = [
      ...(doc.getElementById(ref("fill"))?.querySelectorAll("stop") ?? []),
    ];
    return {
      blend:
        el
          .getAttribute("style")
          ?.match(/mix-blend-mode:\s*([^;]+)/)?.[1]
          .trim() ?? "none",
      colors: stops.map((s) => s.getAttribute("stop-color")),
      opacities: stops.map((s) => s.getAttribute("stop-opacity")),
      clip: doc.getElementById(ref("clip-path")),
    };
  };
  // The geometry of a shape: every attribute but its paint, its placement and
  // its marker.
  const geometry = (el: {
    getAttributeNames(): string[];
    getAttribute(name: string): string | null;
  }) =>
    el
      .getAttributeNames()
      .filter((n) => !["fill", "transform", "data-animal-face"].includes(n))
      .map((n) => `${n}=${el.getAttribute(n)}`)
      .sort()
      .join(" ");

  // What faceLitColor adds to black is the gain itself: the human face gets
  // its skin plus that, so an animal light in that colour, added, is the same
  // light.
  const GAIN = faceLitColor("#000000");

  it("adds the human face's light to every pixel of an animal head", () => {
    const human = light(working(OUTFIT));
    expect(human.opacities.length).toBe(3);
    for (const animal of ANIMALS) {
      const { blend, colors, opacities } = light(
        working({ ...OUTFIT, animal }),
      );
      expect({ animal, blend, colors, opacities }).toEqual({
        animal,
        blend: "plus-lighter",
        colors: Array(3).fill(GAIN),
        opacities: human.opacities,
      });
    }
  });

  it("lights only the face the head draws, placed on the head", () => {
    for (const animal of ANIMALS) {
      const doc = working({ ...OUTFIT, animal });
      const head = doc.querySelector(`[data-animal-head="${animal}"]`);
      const drawn = head?.querySelectorAll("[data-animal-face]") ?? [];
      const clip = light(doc).clip;
      const clipped = clip ? [...clip.children] : [];
      expect({
        animal,
        drawn: [...drawn].map(geometry),
        clipped: clipped.map((el) => el.getAttribute("data-animal-face")),
        clipShape: clipped.map(geometry),
        clipAt: clipped.map((el) => el.getAttribute("transform")),
      }).toEqual({
        animal,
        drawn: [drawn[0] ? geometry(drawn[0]) : "missing"],
        clipped: [animal],
        clipShape: [drawn[0] ? geometry(drawn[0]) : "missing"],
        clipAt: [head?.getAttribute("transform") ?? "missing"],
      });
    }
  });

  it("keeps a human face's light in its own lit skin, unblended, on the head it draws", () => {
    const doc = working(OUTFIT);
    const head = doc.querySelector(`ellipse[fill="${OUTFIT.skin}"]`);
    const lit = light(doc);
    expect({
      blend: lit.blend,
      colors: lit.colors,
      clip: lit.clip ? [...lit.clip.children].map(geometry) : [],
    }).toEqual({
      blend: "none",
      colors: Array(3).fill(faceLitColor(OUTFIT.skin)),
      clip: [head ? geometry(head) : "missing"],
    });
  });
});
