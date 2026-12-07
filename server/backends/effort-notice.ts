// The chat notice of an agent whose stored effort its model does not list
// (issue #94): the engine runs at the model's default effort instead, and
// the stored effort stays until the member picks one. OpenCode posts it on
// each turn, Codex once per session.
export function effortUnavailableNotice(model: string, effort: string): string {
  return `\`${model}\` has no \`${effort}\` effort, so the agent runs at the model's default effort. Pick an effort in the agent settings.`;
}
