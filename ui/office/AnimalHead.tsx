// Animal heads in place of the human head (outfit field `animal`).
//
// An animal head replaces the skin ellipse, the hair and the beard. It draws
// the ears, the fur, the markings and the nose; the eyes and the mouth stay
// with the pose in Character.tsx (closed lines when idle, dots when working,
// X when in error, a smile when waiting), so every animal keeps the four
// expressions. The eyes sit at (+-4, +1) from the head centre, so an animal
// whose fur is dark there draws light eye patches for the pose's dark eyes.
//
// Coordinates are relative to the head centre; the human head is a circle of
// radius 10, and an animal stays inside about the same box plus its ears.

import type React from "react";
import type { Animal } from "../../shared/outfit-options.ts";

// The colour of the hands and arms, which Character.tsx paints with the skin.
export const ANIMAL_PAW: Record<Animal, string> = {
  cat: "#E9A35B",
  dog: "#C9935F",
  fox: "#2f2a2a",
  bear: "#8B5A3C",
  rabbit: "#EEE6DF",
  panda: "#2a2a2e",
  mouse: "#A7A7B2",
  pig: "#F2A7B3",
  raccoon: "#6f6f78",
  owl: "#9C6B43",
  koala: "#9EA4AC",
  penguin: "#2b2f38",
};

/** Dark fur around the eyes. The open eyes stand on white there; closed, the
 *  white goes and the lids are a light line, or the head looks awake from
 *  across the room. */
export const DARK_EYE_FUR: ReadonlySet<Animal> = new Set(["panda", "raccoon"]);

const PINK = "#f19aa9";
const NOSE = "#2f2a2a";

// The outline of each animal's face, without its ears: the head draws it as
// its fur, and the working pose clips the screen light to it, so the drawn
// face and the lit area are one shape.
type FaceShape =
  | { kind: "ellipse"; rx: string; ry: string; cy?: string }
  | { kind: "path"; d: string };
const FACE_SHAPE: Record<Animal, FaceShape> = {
  cat: { kind: "ellipse", rx: "10.5", ry: "9.5", cy: ".5" },
  dog: { kind: "ellipse", rx: "10", ry: "9.8" },
  fox: {
    kind: "path",
    d: "M-10.5 0 Q-10.5 -10 0 -10 Q10.5 -10 10.5 0 Q10 5 0 10.5 Q-10 5 -10.5 0 Z",
  },
  bear: { kind: "ellipse", rx: "10.5", ry: "10" },
  rabbit: { kind: "ellipse", rx: "10", ry: "9.6" },
  panda: { kind: "ellipse", rx: "10.5", ry: "10" },
  mouse: {
    kind: "path",
    d: "M-9.5 -1 Q-9.5 -9 0 -9 Q9.5 -9 9.5 -1 Q9 6 0 10 Q-9 6 -9.5 -1 Z",
  },
  pig: { kind: "ellipse", rx: "10.5", ry: "9.8" },
  raccoon: { kind: "ellipse", rx: "10.5", ry: "9.8" },
  owl: { kind: "ellipse", rx: "10.5", ry: "10" },
  koala: { kind: "ellipse", rx: "9.8", ry: "9.6" },
  penguin: { kind: "ellipse", rx: "10.3", ry: "10" },
};

/** The animal's face outline as one SVG element, centred on (0, 0). */
export function animalFace(
  animal: Animal,
  props: { fill?: string; transform?: string },
): React.ReactElement {
  const shape = FACE_SHAPE[animal];
  return shape.kind === "ellipse" ? (
    <ellipse
      data-animal-face={animal}
      rx={shape.rx}
      ry={shape.ry}
      cy={shape.cy}
      {...props}
    />
  ) : (
    <path data-animal-face={animal} d={shape.d} {...props} />
  );
}

function shapes(animal: Animal, asleep: boolean): React.ReactNode {
  switch (animal) {
    case "cat": {
      const f = "#E9A35B";
      return (
        <>
          <path d="M-9.5 -2 L-8.5 -13 L-2 -8.5 Z" fill={f} />
          <path d="M9.5 -2 L8.5 -13 L2 -8.5 Z" fill={f} />
          <path d="M-8 -4 L-7.6 -10.5 L-3.8 -8 Z" fill={PINK} />
          <path d="M8 -4 L7.6 -10.5 L3.8 -8 Z" fill={PINK} />
          {animalFace("cat", { fill: f })}
          <path
            d="M0 -9 V-6 M-3 -8.6 L-2.4 -5.8 M3 -8.6 L2.4 -5.8"
            stroke="#c2733a"
            strokeWidth="1.2"
          />
          <ellipse cy="5" rx="4.2" ry="3" fill="#fbe3c6" />
          <path d="M-1.2 3 H1.2 L0 4.3 Z" fill={PINK} />
          <path
            d="M-5 4.2 L-12 3 M-5 5.2 L-12 6 M5 4.2 L12 3 M5 5.2 L12 6"
            stroke="#5b4a3d"
            strokeWidth=".45"
            strokeOpacity=".8"
          />
        </>
      );
    }
    case "dog": {
      const f = "#D6A774";
      const ear = "#7a4e2d";
      return (
        <>
          {animalFace("dog", { fill: f })}
          <path d="M-7 -8 Q2 -11 1 -3 Q-3 0 -6 -3 Z" fill="#c4915e" />
          <path
            d="M-8.5 -8 Q-14 -6 -13.5 3 Q-13 8 -9.5 7 Q-8 0 -6 -6 Z"
            fill={ear}
          />
          <path d="M8.5 -8 Q14 -6 13.5 3 Q13 8 9.5 7 Q8 0 6 -6 Z" fill={ear} />
          <ellipse cy="5" rx="5" ry="3.6" fill="#f3dcbf" />
          <ellipse cy="3" rx="2" ry="1.4" fill={NOSE} />
          <path
            d="M-0.6 2.5 H0.4"
            stroke="white"
            strokeOpacity=".6"
            strokeWidth=".6"
          />
        </>
      );
    }
    case "fox": {
      const f = "#E8772E";
      return (
        <>
          <path d="M-10 -1 L-9.5 -15 L-1.5 -8 Z" fill={f} />
          <path d="M10 -1 L9.5 -15 L1.5 -8 Z" fill={f} />
          <path
            d="M-9.6 -12 L-9.5 -15 L-7 -12.8 Z M9.6 -12 L9.5 -15 L7 -12.8 Z"
            fill="#2f2a2a"
          />
          <path
            d="M-8 -4 L-8 -11 L-4 -8 Z M8 -4 L8 -11 L4 -8 Z"
            fill="#fff3e4"
          />
          {animalFace("fox", { fill: f })}
          <path
            d="M-10.3 1 Q-6 0 -2 3 L0 10.5 Q-9 5.5 -10.3 1 Z M10.3 1 Q6 0 2 3 L0 10.5 Q9 5.5 10.3 1 Z"
            fill="#fff3e4"
          />
          <ellipse cy="4.4" rx="1.6" ry="1.2" fill={NOSE} />
        </>
      );
    }
    case "bear": {
      const f = "#8B5A3C";
      return (
        <>
          <circle cx="-7.8" cy="-7.8" r="3.8" fill={f} />
          <circle cx="7.8" cy="-7.8" r="3.8" fill={f} />
          <circle cx="-7.8" cy="-7.8" r="2" fill="#c9926a" />
          <circle cx="7.8" cy="-7.8" r="2" fill="#c9926a" />
          {animalFace("bear", { fill: f })}
          <ellipse cy="5" rx="4.8" ry="3.6" fill="#d9b38c" />
          <ellipse cy="3.4" rx="1.9" ry="1.3" fill={NOSE} />
        </>
      );
    }
    case "rabbit": {
      const f = "#EEE6DF";
      return (
        <>
          {/* The ear tips stay inside the chat avatar's crop (16 above
              the head centre). */}
          <ellipse
            cx="-4.4"
            cy="-10.2"
            rx="2.7"
            ry="5.6"
            fill={f}
            transform="rotate(-14 -4.4 -10.2)"
          />
          <ellipse
            cx="4.4"
            cy="-10.2"
            rx="2.7"
            ry="5.6"
            fill={f}
            transform="rotate(14 4.4 -10.2)"
          />
          <ellipse
            cx="-4.4"
            cy="-10.2"
            rx="1.3"
            ry="4.1"
            fill={PINK}
            transform="rotate(-14 -4.4 -10.2)"
          />
          <ellipse
            cx="4.4"
            cy="-10.2"
            rx="1.3"
            ry="4.1"
            fill={PINK}
            transform="rotate(14 4.4 -10.2)"
          />
          {animalFace("rabbit", { fill: f })}
          <circle cx="-6.8" cy="4.6" r="1.8" fill={PINK} opacity=".45" />
          <circle cx="6.8" cy="4.6" r="1.8" fill={PINK} opacity=".45" />
          <path d="M-1.3 3 H1.3 L0 4.3 Z" fill={PINK} />
        </>
      );
    }
    case "panda":
      return (
        <>
          <circle cx="-8" cy="-7.5" r="3.6" fill="#2a2a2e" />
          <circle cx="8" cy="-7.5" r="3.6" fill="#2a2a2e" />
          {animalFace("panda", { fill: "#F6F5F2" })}
          <ellipse
            cx="-4.2"
            cy="1.2"
            rx="3"
            ry="3.8"
            fill="#2a2a2e"
            transform="rotate(30 -4.2 1.2)"
          />
          <ellipse
            cx="4.2"
            cy="1.2"
            rx="3"
            ry="3.8"
            fill="#2a2a2e"
            transform="rotate(-30 4.2 1.2)"
          />
          {!asleep && (
            <>
              <circle cx="-4" cy="1" r="2.2" fill="white" />
              <circle cx="4" cy="1" r="2.2" fill="white" />
            </>
          )}
          <ellipse cy="4.4" rx="1.7" ry="1.1" fill="#2a2a2e" />
        </>
      );
    case "mouse": {
      const f = "#A7A7B2";
      return (
        <>
          <circle cx="-8.5" cy="-7" r="5.6" fill={f} />
          <circle cx="8.5" cy="-7" r="5.6" fill={f} />
          <circle cx="-8.5" cy="-7" r="3.6" fill={PINK} />
          <circle cx="8.5" cy="-7" r="3.6" fill={PINK} />
          {animalFace("mouse", { fill: f })}
          <circle cy="5" r="1.4" fill={PINK} />
          <path
            d="M-3 5 L-11 3.5 M-3 6 L-11 7 M3 5 L11 3.5 M3 6 L11 7"
            stroke="#4b4b55"
            strokeWidth=".45"
            strokeOpacity=".8"
          />
        </>
      );
    }
    case "pig": {
      const f = "#F2A7B3";
      return (
        <>
          <path d="M-9.5 -4 L-10 -12 L-3.5 -8.5 Z" fill="#e48b9a" />
          <path d="M9.5 -4 L10 -12 L3.5 -8.5 Z" fill="#e48b9a" />
          {animalFace("pig", { fill: f })}
          <ellipse cy="4" rx="3.6" ry="2.5" fill="#e27f90" />
          <ellipse cx="-1.2" cy="4" rx=".6" ry=".9" fill="#9c4152" />
          <ellipse cx="1.2" cy="4" rx=".6" ry=".9" fill="#9c4152" />
        </>
      );
    }
    case "raccoon": {
      const f = "#8E8E98";
      return (
        <>
          <path d="M-10 -2 L-8 -12.5 L-2.5 -8.5 Z" fill={f} />
          <path d="M10 -2 L8 -12.5 L2.5 -8.5 Z" fill={f} />
          <path
            d="M-8 -4 L-7.4 -10 L-4 -8 Z M8 -4 L7.4 -10 L4 -8 Z"
            fill="#33333b"
          />
          {animalFace("raccoon", { fill: f })}
          <path d="M-1.4 -8.5 Q0 -6 1.4 -8.5 L1 -3 H-1 Z" fill="#5e5e68" />
          <path
            d="M-10.3 -1 Q-6 -3 0 -0.5 Q6 -3 10.3 -1 L9.5 3 Q6 4.5 0 2.6 Q-6 4.5 -9.5 3 Z"
            fill="#33333b"
          />
          {!asleep && (
            <>
              <circle cx="-4" cy="1" r="2.1" fill="white" />
              <circle cx="4" cy="1" r="2.1" fill="white" />
            </>
          )}
          <path
            d="M-5 9 Q-4.5 3.5 0 3.5 Q4.5 3.5 5 9 Q0 11 -5 9 Z"
            fill="#efefef"
          />
          <ellipse cy="4.4" rx="1.5" ry="1" fill={NOSE} />
        </>
      );
    }
    case "owl": {
      const f = "#9C6B43";
      return (
        <>
          <path d="M-9.5 -3 L-10 -13 L-4.5 -8.5 Z" fill={f} />
          <path d="M9.5 -3 L10 -13 L4.5 -8.5 Z" fill={f} />
          {animalFace("owl", { fill: f })}
          <path
            d="M-6 -7 Q-3 -9 0 -6 Q3 -9 6 -7"
            fill="none"
            stroke="#6e4628"
            strokeWidth=".8"
          />
          <circle cx="-4" cy="1" r="3.6" fill="#f6e7c6" />
          <circle cx="4" cy="1" r="3.6" fill="#f6e7c6" />
          <path d="M-1.4 3.2 L1.4 3.2 L0 6.4 Z" fill="#E8A33A" />
          <path
            d="M-6 8 Q-5 7 -4 8 M-1 9 Q0 8 1 9 M4 8 Q5 7 6 8"
            fill="none"
            stroke="#6e4628"
            strokeWidth=".6"
          />
        </>
      );
    }
    case "koala": {
      const f = "#9EA4AC";
      return (
        <>
          <circle cx="-10" cy="-5" r="5.4" fill={f} />
          <circle cx="10" cy="-5" r="5.4" fill={f} />
          <circle cx="-10" cy="-5" r="3.4" fill="#eef0f3" />
          <circle cx="10" cy="-5" r="3.4" fill="#eef0f3" />
          {animalFace("koala", { fill: f })}
          <ellipse cy="3.6" rx="2.4" ry="3" fill="#3a3a42" />
          <path
            d="M-1 1.6 Q-1.4 3 -.8 4"
            stroke="white"
            strokeOpacity=".4"
            strokeWidth=".6"
            fill="none"
          />
        </>
      );
    }
    case "penguin":
      return (
        <>
          {animalFace("penguin", { fill: "#2b2f38" })}
          <path
            d="M0 -3.5 Q-2 -7 -5.5 -5.5 Q-9.5 -3.5 -8.5 2.5 Q-7 8.5 0 9.5 Q7 8.5 8.5 2.5 Q9.5 -3.5 5.5 -5.5 Q2 -7 0 -3.5 Z"
            fill="white"
          />
          <path d="M-2 3 Q0 2 2 3 L0 5.6 Z" fill="#F2A33A" />
          <circle cx="-6.5" cy="4.8" r="1.4" fill={PINK} opacity=".5" />
          <circle cx="6.5" cy="4.8" r="1.4" fill={PINK} opacity=".5" />
        </>
      );
  }
}

/** The animal's head: ears, fur, markings and nose. No eyes or mouth: the
 *  pose draws those. */
export function AnimalHead({
  animal,
  headCx,
  headCy,
  asleep = false,
}: {
  animal: Animal;
  headCx: number;
  headCy: number;
  /** The pose closes the eyes. */
  asleep?: boolean;
}) {
  return (
    <g
      transform={`translate(${headCx} ${headCy})`}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-animal-head={animal}
    >
      {shapes(animal, asleep)}
    </g>
  );
}
