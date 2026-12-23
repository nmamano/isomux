// The ids of the themes a member can pick (ui/themes.ts holds their colors).
// The theme is a member preference (UserRecord.theme), so the server checks
// an id against this list and never loads the palettes.

export const THEME_IDS = [
  "dark",
  "light",
  "nord",
  "dracula",
  "solarized-dark",
  "solarized-light",
] as const;

export type ThemeId = (typeof THEME_IDS)[number];

export function isThemeId(value: unknown): value is ThemeId {
  return (THEME_IDS as readonly unknown[]).includes(value);
}
