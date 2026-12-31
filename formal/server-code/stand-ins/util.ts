// Model only: not available.
export const promisify = (run: unknown): any => run;
export const isDeepStrictEqual = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);
