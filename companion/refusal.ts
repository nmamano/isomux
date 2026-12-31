// A call that the companion refuses: core.ts answers the agent with its code
// and its message.
export class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export const refuse = (code: string, message: string): never => {
  throw new Refusal(code, message);
};
