// The look of a submit button on a pre-auth page (auth-middleware.ts): its
// class, "" for the browser's own button. `primary` is the filled button of
// the sign-in page, `quiet` the one that stands beside it.

import { expect } from "bun:test";

export function submitLook(html: string, action: string): string {
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)]
    .map((m) => m[0])
    .find((f) => f.includes(`action="${action}"`));
  expect(form).toBeDefined();
  const submit = /<button\b[^>]*type="submit"[^>]*>/.exec(form!);
  expect(submit).not.toBeNull();
  return /\bclass="([^"]*)"/.exec(submit![0])?.[1] ?? "";
}
