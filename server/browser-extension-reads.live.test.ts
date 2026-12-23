// Agents' reads through the extension in a real Chrome: a prerendered page, a
// frame, a scoped read, and an answer that is too large.

import { test, expect, spyOn } from "bun:test";
import { ExtensionConnection } from "./browser-extension-connection";
import { ANSWER_TOO_LARGE_ERROR } from "./browser-extension-failures";
import { BROWSER_ACTION_DEADLINE_MS } from "./browser-actions";
import { SCOPED_READ_ATTACH_MS } from "./browser-frames";
import { CLICK_REASON } from "./browser-input";
import { EXTENSION_MAX_BYTES } from "../shared/browser-extension-protocol";
import { expectations, html, withOfferedTab } from "./test-support/offered-tab";

// Task 69602671: every read on a LinkedIn tab failed with page_unanswered.
// Chrome had activated a prerendered page in the tab before the offer, so the
// tab's main frame id was not its target id, and Playwright never saw the
// main frame commit (microsoft/playwright#41397).
test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a tab Chrome activated from a prerender before the offer answers every read",
  async () => {
    await withOfferedTab(
      (url) =>
        url.pathname === "/activated"
          ? html(
              `<!doctype html><title>Activated</title><p id="text">from the prerender</p>`,
            )
          : html(
              `<!doctype html><title>Start</title><script type="speculationrules">{"prerender":[{"source":"list","urls":["/activated"],"eagerness":"immediate"}]}</script><script>setTimeout(() => { location.href = "/activated"; }, 2000)</script>`,
            ),
      async ({ act }) => {
        const { ok, read } = expectations(act);
        expect(await read("#text")).toBe("from the prerender");
        expect(ok(await act({ action: "snapshot" })).snapshot).toContain(
          "from the prerender",
        );
        const shot = ok(await act({ action: "screenshot" }));
        // The PNG signature.
        expect(shot.png!.subarray(1, 4).toString()).toBe("PNG");
      },
      DEADLINE_MS,
      undefined,
      { start: "/start", activated: "/activated" },
    );
  },
  60_000,
);

const DEADLINE_MS = 5000;

const FRAME_TEXT = "Cross-site frame content";

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a cross-site frame stays readable and rendered across agent client sessions",
  async () => {
    await withOfferedTab(
      (url) => {
        const frame = `http://localhost:${url.port}/frame`;
        return html(
          url.pathname === "/frame"
            ? `<p>${FRAME_TEXT}</p>`
            : url.pathname === "/present"
              ? `<main>Shell</main><iframe src="${frame}"></iframe>`
              : url.pathname === "/later"
                ? `<main>Shell</main><script>setTimeout(() => { const f = document.createElement("iframe"); f.src = ${JSON.stringify(frame)}; document.querySelector("main").append(f); }, 1500)</script>`
                : "<title>Start</title>",
        );
      },
      async ({ origin, act, setupPage, stopClient }) => {
        const { ok } = expectations(act);
        // Counts closes of the agent's bridge clients.
        let closes = 0;
        const prototype = ExtensionConnection.prototype as unknown as {
          assign: (...args: unknown[]) => { close(): void };
        };
        const original = prototype.assign;
        const assign = spyOn(prototype, "assign").mockImplementation(function (
          this: unknown,
          ...args: unknown[]
        ) {
          const client = original.apply(this, args);
          return {
            ...client,
            close() {
              closes++;
              client.close();
            },
          };
        });
        const waitFor = async (
          check: () => boolean | Promise<boolean>,
          what: string,
        ) => {
          const deadline = Date.now() + 8000;
          while (!(await check())) {
            if (Date.now() >= deadline) throw new Error(`Timed out: ${what}`);
            await Bun.sleep(100);
          }
        };
        const endClient = async () => {
          const before = closes;
          stopClient();
          await waitFor(() => closes > before, "agent client closed");
        };
        try {
          // A frame that attached under an earlier client.
          ok(await act({ action: "goto", url: `${origin}/present` }));
          await waitFor(
            async () =>
              ok(await act({ action: "text" })).text!.includes(FRAME_TEXT),
            "first client reads the frame",
          );
          await endClient();
          const again = ok(await act({ action: "text" })).text!;
          expect(again).toContain("framePath=[0]");
          expect(again).toContain(FRAME_TEXT);
          expect(
            ok(await act({ action: "text", framePath: [0] })).text,
          ).toContain(FRAME_TEXT);

          // A frame that starts while no agent client is connected.
          ok(await act({ action: "goto", url: `${origin}/later` }));
          await endClient();
          expect(setupPage.frames()).toHaveLength(1);
          await waitFor(
            () => setupPage.frames().length === 2,
            "frame inserted",
          );
          // The member's page renders it: nobody left it waiting.
          await waitFor(
            async () =>
              (
                await setupPage
                  .frames()[1]
                  .locator("body")
                  .innerText({ timeout: 500 })
                  .catch(() => "")
              ).includes(FRAME_TEXT),
            "frame renders for the member",
          );
          expect(ok(await act({ action: "text" })).text).toContain(FRAME_TEXT);
        } finally {
          assign.mockRestore();
        }
      },
    );
  },
  60_000,
);

// Task f63edd81: a scoped read whose selector matched nothing waited out the
// whole action deadline. The production deadline makes that wait visible.
test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a scoped read whose selector matches nothing fails fast, and one that matches soon still answers",
  async () => {
    await withOfferedTab(
      () =>
        html(
          `<!doctype html><title>Scoped</title><main id="main"><p>here</p></main><button id="arm">arm</button><script>document.getElementById("arm").onclick = () => setTimeout(() => { const p = document.createElement("p"); p.id = "late"; p.textContent = "late text"; document.body.append(p); }, 1000)</script>`,
        ),
      async ({ act }) => {
        const { ok, failed, read } = expectations(act);
        for (const action of ["snapshot", "text"]) {
          const missing = await act({
            action,
            selector: ".scaffold-layout__main >> nth=0",
          });
          const result = failed(missing);
          expect({ action, code: result.code }).toEqual({
            action,
            code: "action_failed",
          });
          expect(result.error).toContain(CLICK_REASON.missing);
          expect(missing.elapsed).toBeLessThan(SCOPED_READ_ATTACH_MS + 2000);
        }
        // Control stays on: the next reads on the tab answer.
        expect(await read("#main")).toBe("here");
        expect(ok(await act({ action: "snapshot" })).snapshot).toContain(
          "here",
        );
        // An element that appears 1 s after the call is waited for.
        ok(await act({ action: "click", selector: "#arm" }));
        const late = await act({ action: "text", selector: "#late" });
        expect(ok(late).text).toBe("late text");
        expect(late.elapsed).toBeLessThan(SCOPED_READ_ATTACH_MS + 2000);
      },
      BROWSER_ACTION_DEADLINE_MS,
    );
  },
  120_000,
);

// Task f63edd81: an extension message over the office's size cap refused the
// whole browser, which then stayed off until the member paired again. The
// service routes such a message to receiveOversized (its unit tests prove
// that); here a lower threshold stands in for the cap, so that a real read
// on a real tab crosses it.
test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a read whose answer is too large fails that read only, and control stays on",
  async () => {
    const threshold = 200_000;
    let armed = false;
    let oversized = 0;
    const connections = new Set<unknown>();
    const routed = new WeakSet<object>();
    const prototype = ExtensionConnection.prototype as unknown as {
      receive: (message: unknown) => void;
      receiveOversized: (message: unknown, bytes: number) => void;
    };
    const original = prototype.receive;
    const receive = spyOn(prototype, "receive").mockImplementation(function (
      this: typeof prototype,
      message: unknown,
    ) {
      connections.add(this);
      const bytes = Buffer.byteLength(JSON.stringify(message));
      // receiveOversized hands a trimmed event back to receive, which must
      // not route it there again (task a42c729b).
      if (armed && bytes > threshold && !routed.has(message as object)) {
        routed.add(message as object);
        oversized++;
        return this.receiveOversized(message, bytes);
      }
      return original.call(this, message);
    });
    try {
      await withOfferedTab(
        () =>
          html(
            `<!doctype html><title>Large</title><p id="small">small</p><pre id="big">${"large text ".repeat(40_000)}</pre>`,
          ),
        async ({ act }) => {
          const { failed, read } = expectations(act);
          armed = true;
          const large = await act({ action: "text" });
          const result = failed(large);
          // The condition: the answer did cross the threshold.
          expect(oversized).toBeGreaterThan(0);
          expect(result.code).toBe("action_failed");
          expect(result.error).toBe(ANSWER_TOO_LARGE_ERROR);
          // At once: a retry gets the same answer, so none is made.
          expect(large.elapsed).toBeLessThan(DEADLINE_MS / 2);
          // The same tab answers the next read, on the same connection.
          expect(await read("#small")).toBe("small");
          expect(connections.size).toBe(1);
        },
      );
    } finally {
      receive.mockRestore();
    }
  },
  60_000,
);

// Task 694e958e: the office's socket ends the whole connection, and so every
// offered tab, for a frame over its payload limit, before the bridge sees it.
// The fixture's limit is EXTENSION_MAX_BYTES, under Bun's default in the
// office: a real read whose answer crosses it must fail alone.
test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a read whose answer is over the socket's payload limit fails that read only, and the connection stays",
  async () => {
    const closes = spyOn(ExtensionConnection.prototype, "close");
    try {
      await withOfferedTab(
        () =>
          html(
            `<!doctype html><title>Over the limit</title><p id="small">small</p><pre id="big">${"x".repeat(EXTENSION_MAX_BYTES + 1024 * 1024)}</pre>`,
          ),
        async ({ act }) => {
          const { failed, read } = expectations(act);
          // The enabling condition: the tab answers on this connection.
          expect(await read("#small")).toBe("small");
          const large = await act({ action: "text" });
          const result = failed(large);
          expect(result.code).toBe("action_failed");
          expect(result.error).toBe(ANSWER_TOO_LARGE_ERROR);
          expect(closes).toHaveBeenCalledTimes(0);
          // The same tab answers the next read, on the same connection.
          expect(await read("#small")).toBe("small");
          expect(closes).toHaveBeenCalledTimes(0);
        },
      );
    } finally {
      closes.mockRestore();
    }
  },
  60_000,
);
