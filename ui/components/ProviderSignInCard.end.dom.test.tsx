// The end of a Claude sign-in on its card (task e37cfbbf), in both looks: the
// Model providers page and the chat. A connected account offers Sign in again
// only while its recorded end date is near; an ended one says so with the
// last email.

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import type { ProviderAccountWire } from "../../shared/types.ts";

setUpDomTestFile();
const { act, cleanup, fireEvent, render } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { ProviderSignInCard } = await import("./ProviderSignInCard.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const t = translatorFor("en").t;
afterEach(cleanup);
afterAll(() => setApiShim(null));

const EMAIL = "office@example.test";
const connected: ProviderAccountWire = {
  provider: "claude",
  scope: "office",
  accountStatus: "connected",
  accountLabel: EMAIL,
  loginStatus: "idle",
  canBrowserLogin: true,
};
const mayEnd: ProviderAccountWire = {
  ...connected,
  signInEnd: { state: "may_end", at: Date.parse("2027-01-19T12:00:00Z") },
};
const signedOut: ProviderAccountWire = {
  ...connected,
  accountStatus: "not_connected",
  accountLabel: undefined,
};
const expired: ProviderAccountWire = {
  ...signedOut,
  accountLabel: EMAIL,
  signInEnd: { state: "expired" },
};

for (const pageLook of [true, false])
  describe(pageLook ? "on the page" : "in the chat", () => {
    const card = (account: ProviderAccountWire, canChangeOffice = true) =>
      createElement(ProviderSignInCard, {
        provider: "claude",
        scopes: ["office"],
        canChangeOffice,
        pageLook,
        accounts: [account],
      });
    const drawn = (root: HTMLElement) => ({
      signIn: root.querySelectorAll("[data-start-provider-login]").length,
      signOut: root.querySelectorAll("[data-provider-sign-out]").length,
      mayEnd: root.querySelectorAll("[data-sign-in-may-end]").length,
      expired: root.querySelectorAll("[data-sign-in-expired]").length,
    });

    it("offers Sign in again beside Sign out only while the sign-in may end soon", () => {
      const view = render(card(connected));
      expect(drawn(view.container)).toEqual({
        signIn: 0,
        signOut: 1,
        mayEnd: 0,
        expired: 0,
      });
      view.rerender(card(mayEnd));
      expect(drawn(view.container)).toEqual({
        signIn: 1,
        signOut: 1,
        mayEnd: 1,
        expired: 0,
      });
      expect(
        view.container.querySelector("[data-sign-in-may-end]")!.textContent,
      ).toContain("19");
      // A member who may not change the office's sign-in cannot press it.
      view.rerender(card(mayEnd, false));
      expect(drawn(view.container)).toMatchObject({ signIn: 0, signOut: 0 });
    });

    it("says Expired with the last email, and offers Sign in", () => {
      const view = render(card(expired));
      expect(drawn(view.container)).toEqual({
        signIn: 1,
        signOut: 0,
        mayEnd: 0,
        expired: 1,
      });
      const mark = view.container.querySelector<HTMLElement>(
        "[data-sign-in-expired]",
      )!;
      expect(mark.textContent?.trim()).not.toBe("");
      expect(mark.style.color).toBe("var(--red-text)");
      expect(Number(mark.style.fontWeight)).toBeGreaterThanOrEqual(600);
      const state = view.container.querySelector(
        "[data-provider-account-state]",
      )!;
      expect(state.contains(mark)).toBe(true);
      expect(state.textContent).toContain(EMAIL);

      view.rerender(card(signedOut));
      expect(drawn(view.container)).toMatchObject({ signIn: 1, expired: 0 });
      // An end with no email known.
      view.rerender(card({ ...expired, accountLabel: undefined }));
      expect(drawn(view.container)).toMatchObject({ signIn: 1, expired: 1 });
    });

    it("draws the sign-in that runs over a connected account: the link, the code field and Cancel, and no Sign out", () => {
      const view = render(
        card({
          ...mayEnd,
          loginStatus: "waiting_external",
          login: { phase: "waiting", authUrl: "https://example.test/login" },
        }),
      );
      const root = view.container;
      expect(
        root
          .querySelector("[data-provider-account-state]")!
          .getAttribute("data-provider-account-state"),
      ).toBe("waiting");
      expect(drawn(root)).toMatchObject({ signIn: 0, signOut: 0 });
      const own = root.querySelector("[data-own-login-controls]")!;
      expect(own.querySelector("input")).not.toBeNull();
      // Submit and Cancel, and outside them the link's Copy.
      expect(own.querySelectorAll("button")).toHaveLength(2);
      const labels = [...root.querySelectorAll("button")]
        .filter((button) => !own.contains(button))
        .map((button) => button.textContent);
      expect(labels).toContain(t("settings.signIn.copyLink"));
    });

    it("draws another member's sign-in over a connected account as a queue, with no Sign out", () => {
      const view = render(
        card({
          ...mayEnd,
          loginStatus: "waiting_external",
          loginQueue: { holderName: "Ana", startedAt: Date.now() },
        }),
      );
      expect(
        view.container.querySelector("[data-provider-login-queue]"),
      ).not.toBeNull();
      expect(drawn(view.container)).toMatchObject({ signIn: 0, signOut: 0 });
    });

    it("says why a code was refused on the account that still works, until a sign-in succeeds", async () => {
      setApiShim(async () => {
        throw new ApiError(502, "provider_error", "Claude refused it.", {});
      });
      const view = render(
        card({
          ...mayEnd,
          loginStatus: "waiting_external",
          login: { phase: "waiting", authUrl: "https://example.test/login" },
        }),
      );
      const own = view.container.querySelector("[data-own-login-controls]")!;
      fireEvent.change(own.querySelector("input")!, {
        target: { value: "code#state" },
      });
      await act(async () => {
        fireEvent.click(
          [...own.querySelectorAll("button")].find(
            (b) => b.textContent === t("settings.signIn.submitCode"),
          )!,
        );
      });
      expect(view.getByRole("alert").textContent).toContain(
        "Claude refused it.",
      );
      view.rerender(card({ ...connected, loginStatus: "succeeded" }));
      expect(view.queryByRole("alert")).toBeNull();
      // Nor does it come back at the next push.
      view.rerender(card(mayEnd));
      expect(view.queryByRole("alert")).toBeNull();
    });

    it("keeps the reason of a Sign in again that could not start", async () => {
      const originalOpen = window.open;
      window.open = () => null;
      const sent: string[] = [];
      setApiShim(async (method, path) => {
        sent.push(`${method} ${path}`);
        throw new ApiError(502, "provider_error", "Claude did not start.", {});
      });
      try {
        const view = render(card(mayEnd));
        await act(async () => {
          fireEvent.click(
            view.container.querySelector("[data-start-provider-login]")!,
          );
        });
        expect(sent).toEqual(["POST /api/me/provider-accounts/claude/login"]);
        expect(view.getByRole("alert").textContent).toContain(
          "Claude did not start.",
        );
        expect(drawn(view.container)).toMatchObject({ signIn: 1, signOut: 1 });
      } finally {
        window.open = originalOpen;
      }
    });
  });
