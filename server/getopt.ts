// Long options as GNU getopt_long, git parse-options and curl read them
// (task e2daebfa): a word names an option by its full name or by any prefix
// of it. A prefix that more than one option shares makes the program refuse
// the command, but the hook cannot know which program or version runs (a
// newer version adds options, and a shell function can stand in for the
// program), so such a prefix reads as each option it can name. A check then
// refuses the command when any reading refuses it. The refusal costs nothing:
// the program would refuse the command as well.

/**
 * The long options a word can name: its exact name, or else every option the
 * word is a prefix of. `name` is without the leading `--` and without any
 * `=value`. Empty when it names no option the list holds.
 */
export function longReadings(
  name: string,
  options: readonly string[],
): string[] {
  if (!name) return [];
  if (options.includes(name)) return [name];
  return options.filter((option) => option.startsWith(name));
}
