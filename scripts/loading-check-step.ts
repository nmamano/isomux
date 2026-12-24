// One step of the loading check (loading-check.mjs), as its command line gives
// it: a selector to click, or `<selector> -> <option label>`, which picks the
// option with that label in a select. Split at the last ` -> `.

const ARROW = " -> ";

export type LoadingCheckStep =
  | { kind: "click"; selector: string }
  | { kind: "select"; selector: string; option: string };

export function parseLoadingCheckStep(step: string): LoadingCheckStep {
  const at = step.lastIndexOf(ARROW);
  const selector = at === -1 ? step : step.slice(0, at);
  if (!selector) throw new Error(`a step with an empty selector: "${step}"`);
  if (at === -1) return { kind: "click", selector };
  const option = step.slice(at + ARROW.length);
  if (!option) throw new Error(`a step with an empty option: "${step}"`);
  return { kind: "select", selector, option };
}
