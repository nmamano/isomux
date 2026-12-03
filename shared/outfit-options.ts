import type { AgentOutfit } from "./types.ts";

export const COSTUMES = [
  "none",
  "doctor",
  "police",
  "firefighter",
  "chef",
  "construction",
  "astronaut",
] as const;

// Old records omit the field; permissive API clients can also send unknown ids.
export function costumeOf(value: unknown): NonNullable<AgentOutfit["costume"]> {
  return COSTUMES.includes(value as (typeof COSTUMES)[number])
    ? (value as (typeof COSTUMES)[number])
    : "none";
}

// An animal head in place of the human head, hair and beard. An outfit
// without the field has a human head.
export const ANIMALS = [
  "cat",
  "dog",
  "fox",
  "bear",
  "rabbit",
  "panda",
  "mouse",
  "pig",
  "raccoon",
  "owl",
  "koala",
  "penguin",
] as const;
export type Animal = (typeof ANIMALS)[number];

// Absent or unknown (the agents route takes the outfit's inner shape as is)
// gives null: a human head.
export function animalOf(value: unknown): Animal | null {
  return typeof value === "string" &&
    (ANIMALS as readonly string[]).includes(value)
    ? (value as Animal)
    : null;
}

export const SHIRT_COLORS = [
  "#4A90D9",
  "#E85D75",
  "#50B86C",
  "#D4A843",
  "#9B6DFF",
  "#FF8C42",
  "#45B7D1",
  "#FF6B9D",
];

export const HAIR_COLORS = [
  "#3a2a1a",
  "#8B4513",
  "#1a1a2e",
  "#C4A265",
  "#222",
  "#8a5a3a",
  "#E84393",
  "#6C5CE7",
];

export const SKIN_COLORS = ["#FDEBD0", "#FFD5B8", "#C68642", "#5C3A28"];

export const HAIR_STYLES: AgentOutfit["hairStyle"][] = [
  "short",
  "long",
  "ponytail",
  "bun",
  "pigtails",
  "curly",
  "bald",
];

export const BEARDS: AgentOutfit["beard"][] = [
  "none",
  "stubble",
  "full",
  "goatee",
  "mustache",
];

const BEARD_STYLES = BEARDS.filter((b) => b !== "none");

export const HATS: AgentOutfit["hat"][] = [
  "none",
  "cap",
  "beanie",
  "bow",
  "headband",
];
export const ACCESSORIES: AgentOutfit["accessory"][] = [
  null,
  "glasses",
  "headphones",
  "bow_tie",
  "tie",
  "earrings",
];

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

// Half of random outfits have no beard; the other half pick a beard style
// (a uniform pick over BEARDS gave a beard four times in five). The result
// has no costume key, so the costume is None.
export function randomOutfit(): AgentOutfit {
  return {
    hat: pick(HATS),
    color: pick(SHIRT_COLORS),
    hair: pick(HAIR_COLORS),
    hairStyle: pick(HAIR_STYLES),
    skin: pick(SKIN_COLORS),
    beard: Math.random() < 0.5 ? "none" : pick(BEARD_STYLES),
    accessory: pick(ACCESSORIES),
  };
}
