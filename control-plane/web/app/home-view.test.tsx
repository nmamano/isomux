import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeView } from "./home-view";
import { SignInForm } from "./signin/signin-form";

/**
 * THE FIRST PAINT, which is the whole product of the static shell.
 *
 * `app/page.tsx` is prerendered, so the bytes a CDN holds - and the bytes a
 * signed-out visitor reads, and the bytes a crawler with no JavaScript reads -
 * are whatever `HomeView` renders before its probe has answered.
 * `renderToStaticMarkup` runs no effects, so it renders exactly that moment:
 * the plain sign-in page and nothing else, so no signed-in fragment leaks into
 * the shell, and no landing page of its own either (task 4a606f6b).
 */
test("the first paint is the plain sign-in page", () => {
  const shell = renderToStaticMarkup(<SignInForm />);
  expect(shell).toContain('data-testid="signin-google"');
  expect(renderToStaticMarkup(<HomeView />)).toBe(shell);
});
