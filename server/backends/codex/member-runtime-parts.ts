// What a member runtime carries for Codex: the safety hook and the model
// catalog of an agent below Standard. member-runtime.ts imports no engine, so
// the server registers them.
import {
  setMemberRuntimeCodexCatalog,
  setMemberRuntimeCodexHook,
} from "../../member-runtime.ts";
import { codexCatalogArtifact } from "./below-standard-catalog.ts";
import { codexHookArtifact } from "./safety-hook-install.ts";

// Stores the functions only: no boot work.
export function registerCodexMemberRuntimeParts(): void {
  setMemberRuntimeCodexHook(codexHookArtifact);
  setMemberRuntimeCodexCatalog(codexCatalogArtifact);
}
