import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentOutfit, AgentState } from "../../shared/types.ts";
import { ANIMALS } from "../../shared/outfit-options.ts";
import { ANIMAL_FACE, ANIMAL_PAW } from "./AnimalHead.tsx";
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
    for (const costume of costumes) {
      for (const state of states) {
        const markup = renderToStaticMarkup(
          <Character state={state} outfit={{ ...OUTFIT, costume }} />,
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
      // status: no animation and no glyph (the idle pose's zzz).
      expect(portrait).toContain('height="40"');
      expect(portrait).toContain('width="31"');
      expect(portrait).not.toContain("<animate");
      expect(portrait).not.toContain("<text");
      if (costume === "doctor")
        expect(portrait).not.toContain("data-costume-head");
      else expect(portrait).toContain(`data-costume-head="${costume}"`);
    }
  });
});

describe("Character animal heads", () => {
  // Every pose, the plaque portrait and the chat avatar crop (the avatar SVG
  // route renders the same crop).
  const views: [string, (outfit: AgentOutfit) => string][] = [
    ...(["idle", "thinking", "waiting_for_response", "error"] as const).map(
      (state): [string, (outfit: AgentOutfit) => string] => [
        state,
        (outfit) =>
          renderToStaticMarkup(<Character state={state} outfit={outfit} />),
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

  it("paints the arms with the paw colour and lifts the animal's face colour", () => {
    for (const animal of ANIMALS) {
      const paw = new RegExp(`<rect[^>]*fill="${ANIMAL_PAW[animal]}"`, "i");
      for (const state of ["thinking", "waiting_for_response"] as const) {
        const markup = renderToStaticMarkup(
          <Character state={state} outfit={{ ...OUTFIT, animal }} />,
        );
        expect({ animal, state, paw: paw.test(markup) }).toEqual({
          animal,
          state,
          paw: true,
        });
      }
      const working = renderToStaticMarkup(
        <Character state="thinking" outfit={{ ...OUTFIT, animal }} />,
      );
      const stops = [...working.matchAll(/stop-color="([^"]+)"/g)].map(
        (m) => m[1],
      );
      expect({ animal, stops }).toEqual({
        animal,
        stops: Array(3).fill(faceLitColor(ANIMAL_FACE[animal])),
      });
    }
  });
});
