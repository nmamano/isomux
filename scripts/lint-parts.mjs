// The files that the root ESLint config lints without types. One list for
// eslint.config.js, which turns the typed rules off on them, and for
// scripts/lint.ts, which lints them in a process that builds no TypeScript
// program. JavaScript, because Node loads it from the ESLint config.

/**
 * Tests. Typing them cost about 1 GB of ESLint's 3 GB heap (task abf51744,
 * 2026-11-02), and any one type-aware rule left on them brings most of it back.
 */
export const TEST_FILES = [
  "**/*.test.{ts,tsx}",
  "server/test-support/**",
  "ui/test-support/**",
];

/** Tests that keep typed rules all the same: control-plane's promise fence. */
export const TYPED_TESTS = ["control-plane/**/*.test.{ts,tsx}"];

/** The models that run the server's own code, and their search. */
export const MODEL_FILES = ["formal/server-code/**"];

/** Scripts that run on Node or Bun, outside the server and the UI. */
export const SCRIPT_FILES = [
  "**/*.cjs",
  "scripts/**/*",
  "deploy/**/*",
  "eslint.config.js",
];
