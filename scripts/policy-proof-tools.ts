// The Cedar CLI and cvc5 of the policy proofs (scripts/policy-proofs.ts),
// apart so scripts/ci.ts can ask for them without loading the policy core.

import { statSync } from "node:fs";

export interface ProofTools {
  cedar: string;
  cvc5: string;
}

function file(path: string): string | null {
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

// The binaries from CEDAR / CVC5, else PATH; null when either is missing.
export function findProofTools(
  env: Record<string, string | undefined>,
): ProofTools | null {
  const find = (name: string, override: string | undefined) =>
    override !== undefined
      ? file(override)
      : Bun.which(name, { PATH: env.PATH ?? "" });
  const cedar = find("cedar", env.CEDAR);
  const cvc5 = find("cvc5", env.CVC5);
  return cedar && cvc5 ? { cedar, cvc5 } : null;
}
