// Codex's built-in model list (`codex debug models --bundled`), cut to what
// the catalog of a Codex below Standard reads
// (backends/codex/below-standard-catalog.ts), so a test of a launch starts no
// real codex. The shapes are those of Codex 0.179.0: the models after gpt-5.5
// get their tools through one script tool, and gpt-5.5 names no tool_mode.

import { afterAll, beforeAll } from "bun:test";
import { join } from "path";
import { setCodexCatalogDeps } from "../backends/codex/below-standard-catalog.ts";
import { _test as hookInstall } from "../backends/codex/safety-hook-install.ts";
import { SHARE_ROOT } from "../split/roots.ts";

// Written out, not taken from the code: where the office's catalog is.
export const OFFICE_CATALOG_PATH = join(
  SHARE_ROOT,
  "bin",
  "isomux-codex-models.json",
);

const scripted = (slug: string) => ({
  slug,
  display_name: slug,
  shell_type: "unified_exec",
  tool_mode: "code_mode_only",
  use_responses_lite: true,
  experimental_supported_tools: ["send_user_message_async", "clock"],
  base_instructions: `instructions of ${slug}`,
});

export const BUILT_IN_MODELS = [
  scripted("gpt-6.3-astra"),
  scripted("gpt-6.2-sol"),
  scripted("gpt-6.2-astra"),
  scripted("gpt-6.1-terra"),
  scripted("gpt-6.1-sol"),
  scripted("gpt-6-luna"),
  scripted("gpt-5.6-sol"),
  scripted("gpt-5.6-luna"),
  {
    slug: "gpt-5.5",
    display_name: "gpt-5.5",
    shell_type: "unified_exec",
    use_responses_lite: false,
    experimental_supported_tools: [],
    base_instructions: "instructions of gpt-5.5",
  },
];

export const builtInList = (): string =>
  JSON.stringify({ models: BUILT_IN_MODELS });

// For a file or a describe that launches Codex below Standard: the list above,
// in a process that may write the office's catalog, as the office server may.
export function useFakeCodexCatalog(): void {
  let writer = false;
  beforeAll(() => {
    writer = hookInstall.isHookWriter();
    hookInstall.setHookWriter(true);
    setCodexCatalogDeps({ readBuiltIn: async () => builtInList() });
  });
  afterAll(() => {
    hookInstall.setHookWriter(writer);
    setCodexCatalogDeps(null);
  });
}
