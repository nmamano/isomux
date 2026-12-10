import { describe, expect, test } from "bun:test";
import {
  setUpDomTestFile,
  stubGlobal,
} from "../../../../ui/test-support/dom.ts";

setUpDomTestFile();

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AccountView } = await import("./account-view.tsx");

describe("Apps with access", () => {
  test("Revoke asks for an in-page confirmation before ending a grant", async () => {
    const requests: { url: string; body: BodyInit | null | undefined }[] = [];
    let nativeConfirms = 0;
    stubGlobal("confirm", () => {
      nativeConfirms += 1;
      return true;
    });
    stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: input instanceof Request ? input.url : String(input),
          body: init?.body,
        });
        return new Response(null, { status: 200 });
      },
    );

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(AccountView, {
            language: "en",
            email: "owner@example.test",
            google: false,
            apps: [
              {
                grantId: "grant-1",
                clientName: "Assistant",
                clientHost: "assistant.example",
                scopes: ["read"],
                createdAt: 1_800_000_000_000,
                lastUsedAt: null,
              },
            ],
          }),
        );
      });
      const getButton = () =>
        container.querySelector<HTMLButtonElement>(
          '[data-testid="app-revoke"]',
        );
      const initial = getButton();
      if (!initial) throw new Error("the app revoke control did not render");
      const labelBefore = initial.textContent;

      await act(async () => {
        initial.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(requests.length).toBe(0);
      expect(nativeConfirms).toBe(0);
      const confirmButton = getButton();
      if (!confirmButton) throw new Error("the revoke control disappeared");
      expect(confirmButton.textContent).not.toBe(labelBefore);

      await act(async () => {
        confirmButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(requests.length).toBe(1);
      expect(requests[0]?.url).toBe("/api/apps/revoke");
      expect(requests[0]?.body).toBe(JSON.stringify({ grantId: "grant-1" }));
      expect(nativeConfirms).toBe(0);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
