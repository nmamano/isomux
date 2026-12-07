// Test support: make one facts-invalid rule of the shipped Cedar set fire,
// so a site meets a failure of the policy core (task 00d83732). Always, or
// only on one `use` of its action. restorePlantedPolicies puts the shipped
// set back; each test file calls it in its afterEach.

import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "../policy/cedar.ts";

let planted = false;

// `only`: a use of the action (resource.use), or with `action` the one
// action of a rule that covers several (the others keep the shipped rule).
export function plantFactsInvalid(
  id: string,
  onlyUse?: string,
  action?: string,
): void {
  let text = shippedPolicyText();
  const at = text.indexOf(`@id("${id}")`);
  let unless = text.indexOf("unless {", at);
  if (at < 0 || unless < at) throw new Error(`no facts-invalid rule ${id}`);
  if (action) {
    const head = text.slice(at, unless);
    const narrowed = head.replace(
      /action in \[[^\]]*\]/,
      `action == Action::"${action}"`,
    );
    if (narrowed === head) throw new Error(`${id} covers one action only`);
    text = text.slice(0, at) + narrowed + text.slice(unless);
    unless = text.indexOf("unless {", at);
  }
  const cond = onlyUse ? `resource.use != "${onlyUse}" && ` : "false && ";
  // The rule's own condition goes in parentheses: a top-level || in it
  // (task-see-facts-invalid) would otherwise bind looser than the planted
  // &&, and the rule would not fire. A ; only ends a policy.
  const end = text.lastIndexOf("}", text.indexOf(";", unless));
  setCedarPoliciesForTest(
    text.slice(0, unless) +
      "unless { " +
      cond +
      "(" +
      text.slice(unless + "unless {".length, end) +
      ") " +
      text.slice(end),
  );
  planted = true;
}

export function restorePlantedPolicies(): void {
  if (planted) restoreShippedCedarPolicies();
  planted = false;
}
