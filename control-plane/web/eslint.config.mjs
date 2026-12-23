// Lint config for the nested web package.
//
// It imports its plugins from the repository root's node_modules (this package
// installs Next and Auth.js, not a second copy of the toolchain), and it is
// invoked from the root by `bun run lint:web`. The root config ignores this
// directory, because typed linting here needs the Next types that only exist
// once the nested install has run.

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { requireInstalledPackages } from "../../scripts/installed-packages.mjs";

// As in the root config: this lint uses the root's packages too.
requireInstalledPackages();

export default tseslint.config(
  // Globstars, not bare directory names: ESLint resolves ignore patterns
  // against the INVOKING cwd, and this config is run from the repository root
  // by `bun run lint:web`, where ".next/" would mean the wrong directory - and
  // silently lint 200 generated files.
  { ignores: ["**/node_modules/**", "**/.next/**", "**/next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  // The config file itself is not in the TypeScript project, so type-aware
  // rules cannot run on it.
  {
    files: ["**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: {
        // One program from this package's tsconfig, which holds every file
        // linted here. The project service gave the same findings with about
        // 0.4 GB more peak memory and a quarter more time (task 95b8f29f).
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Same demotions as the root config: the v7 compiler-derived rules flag
      // forward-looking patterns rather than defects.
      "react-hooks/refs": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/set-state-in-render": "warn",
      "react-hooks/purity": "warn",
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // The control-plane store fence, repeated here because the ROOT config
      // ignores this directory: a block written there cannot reach these
      // files, and the facade awaits the same Promise-based store. See the
      // matching block in the repository root's eslint.config.js.
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/return-await": [
        "error",
        "error-handling-correctness-only",
      ],
    },
  },
  // Same rule as the root config: the no-unsafe-* family is off for test code
  // only. Globstars, for the same invoking-cwd reason as the ignores above.
  {
    files: ["**/*.test.{ts,tsx}", "**/e2e/**"],
    rules: {
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
    },
  },
  // Same ban as the root config: bun's expect(fn).not.toThrow() also hides a
  // promise rejection fn creates.
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name=/^toThrow(Error)?$/][callee.object.property.name='not']",
          message:
            "Call the function directly: a throw fails the test, and expect(fn).not.toThrow() also hides a promise rejection the call creates.",
        },
      ],
    },
  },
);
