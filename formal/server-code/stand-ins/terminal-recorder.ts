// Model only: a recording that keeps nothing.
export const startTerminalRecording = (_options: unknown): any => ({
  id: "recording",
  input: () => {},
  output: () => {},
  resize: () => {},
  close: () => Promise.resolve(),
});
