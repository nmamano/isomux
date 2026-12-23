// Navigation in the browser session: goto and its retries, open, and pages
// the office gate refuses.

import { expect, spyOn, test } from "bun:test";
import {
  OFFICE,
  SITE,
  gateSession,
} from "./test-support/browser-extension-session-fixture.ts";

const officeRefused = {
  ok: false as const,
  status: 403 as const,
  code: "office_page_refused" as const,
  error: expect.any(String) as string,
};

test("a goto to a known office is refused before any navigation", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    const result = await h.sessions.run("agent", {
      action: "goto",
      url: `${OFFICE}/settings`,
    });
    // Exact keys: no url, title or other page data.
    expect(result).toEqual(officeRefused);
    expect(h.page.gotos).toEqual([]);
    expect(h.reached).not.toContain("Page.navigate");
  } finally {
    h.stop();
  }
});

// Task 13dd1400: Chrome keeps extensions off Chrome Web Store pages, and its
// refusal reaches the agent as the bare action_failed. The session knows the
// URL before it acts, so it fails a goto there at once with its own reason.
// The stand-in page fails every goto as Chrome fails one on a store page.
const STORE_REFUSAL =
  "page.goto: Protocol error (Page.navigate): The extensions gallery cannot be scripted.";

test("a goto to a Chrome Web Store page fails before any navigation, with its own reason", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    h.page.onGoto = async () => {
      throw new Error(STORE_REFUSAL);
    };
    // The enabling case: the same Chrome failure on a goto the session
    // cannot recognise reaches the page and gives the bare action_failed.
    const bare = await h.sessions.run("agent", {
      action: "goto",
      url: "https://other.test/x",
    });
    expect(h.page.gotos).toEqual(["https://other.test/x"]);
    expect(bare).toMatchObject({
      ok: false,
      status: 500,
      code: "action_failed",
    });
    for (const url of [
      "https://chrome.google.com/webstore/devconsole",
      "https://chromewebstore.google.com/",
    ]) {
      const result = await h.sessions.run("agent", { action: "goto", url });
      expect({ url, result }).toEqual({
        url,
        result: {
          ok: false,
          status: 500,
          code: "action_failed",
          error: expect.any(String),
        },
      });
      expect((result as { error: string }).error).not.toBe(
        (bare as { error: string }).error,
      );
      // Task 69b9e89f: the refusal sends the step to the paired computer
      // (the `computer` reference page) before any hand-off to the member.
      const error = (result as { error: string }).error;
      expect({ url, computer: error.includes("`computer`") }).toEqual({
        url,
        computer: true,
      });
      const member = error.search(/\bmember\b/);
      expect({
        url,
        computerFirst: member === -1 || error.indexOf("`computer`") < member,
      }).toEqual({ url, computerFirst: true });
    }
    // Nothing more reached the page.
    expect(h.page.gotos).toEqual(["https://other.test/x"]);
  } finally {
    h.stop();
  }
});

// Task 6bc36bc6: Chrome commits its error page after page.goto throws a
// network error, and a goto sent at once met that commit. The failed goto
// returns after the main frame's commit (an event: page.url() may already be
// an error page) or at a bound, with its own error. ERR_ABORTED commits none.
const ERROR_PAGE = "chrome-error://chromewebdata/";
const REFUSED = "net::ERR_CONNECTION_REFUSED";
for (const [name, error, from, commitMs, [least, most]] of [
  ["after its error page", REFUSED, `${SITE}/start`, 200, [190, 700]],
  ["after a new error page", REFUSED, ERROR_PAGE, 200, [190, 700]],
  ["at once after an early error page", REFUSED, `${SITE}/start`, 0, [0, 500]],
  ["at once on ERR_ABORTED", "net::ERR_ABORTED", `${SITE}/start`, -1, [0, 500]],
  ["at a bound with no error page", REFUSED, `${SITE}/start`, -1, [700, 3000]],
] as const)
  test(`a goto that fails with a network error returns ${name}`, async () => {
    const h = await gateSession();
    try {
      h.page.current = from;
      const commit = () => {
        h.page.current = ERROR_PAGE;
        h.page.emit("framenavigated", h.page.mainFrame());
      };
      let thrownAt = 0;
      h.page.onGoto = async () => {
        // A child frame's error page is not the main frame's.
        h.page.emit("framenavigated", { url: () => ERROR_PAGE });
        if (commitMs === 0) commit();
        else if (commitMs > 0) setTimeout(commit, commitMs);
        thrownAt = performance.now();
        throw new Error(`page.goto: ${error} at https://other.test/x`);
      };
      const url = "https://other.test/x";
      const result = await h.sessions.run("agent", { action: "goto", url });
      const after = performance.now() - thrownAt;
      expect(h.page.gotos).toEqual([url]);
      expect(result).toMatchObject({ error: expect.stringContaining(error) });
      expect(after).toBeGreaterThanOrEqual(least);
      expect(after).toBeLessThan(most);
      expect(h.page.listenerCount("framenavigated")).toBe(0);
    } finally {
      h.stop();
    }
  });

// Task 05f10c78: a navigation that the page started (a client redirect, the
// load of an earlier click) can commit while a goto loads, and Playwright
// then fails page.goto as interrupted. The goto sent no input, so the
// session loads its URL once more in the same action; a second interrupt
// fails with its own error. The log names no URL.
const OTHER = "https://other.test/x";
const interrupted = (url: string) =>
  new Error(
    `page.goto: Navigation to "${url}" is interrupted by another navigation to "${SITE}/next"`,
  );
// The office's log lines while run runs.
async function logged<T>(run: () => Promise<T>) {
  const lines: string[] = [];
  const info = spyOn(console, "info").mockImplementation((...args) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    return { result: await run(), lines };
  } finally {
    info.mockRestore();
  }
}
const noPageData = (lines: string[]) => {
  expect(lines.filter((l) => /other\.test|site\.test/.test(l))).toEqual([]);
};
for (const [name, url, inPage] of [
  ["from another site", OTHER, false],
  // The goto runs in the page; no navigation starts, so page.goto runs.
  ["in the page, through its page.goto", `${SITE}/x`, true],
] as const) {
  test(`a goto ${name} that a page navigation interrupts once loads on its second try`, async () => {
    const h = await gateSession();
    try {
      await h.warm();
      h.page.onGoto = async (to) => {
        if (h.page.gotos.length === 1) throw interrupted(to);
      };
      const { result, lines } = await logged(() =>
        h.sessions.run("agent", { action: "goto", url }),
      );
      // The goto took the path named.
      expect(h.page.assigned).toEqual(inPage ? [url] : []);
      expect(result).toMatchObject({ ok: true, url });
      expect(h.page.gotos).toEqual([url, url]);
      expect(h.navigated).toEqual([url]);
      // The retry is in the log, without page data.
      expect(lines.some((l) => l.includes("[browser-extension]"))).toBe(true);
      noPageData(lines);
    } finally {
      h.stop();
    }
  }, 15_000);

  test(`a goto ${name} that page navigations interrupt twice fails with its own error after two tries`, async () => {
    const h = await gateSession();
    try {
      await h.warm();
      // The enabling case: a goto failure the session does not recognise
      // gives the bare action_failed.
      h.page.onGoto = async () => {
        throw new Error("page.goto: something else");
      };
      const bare = await h.sessions.run("agent", { action: "goto", url });
      expect(bare).toMatchObject({ ok: false, code: "action_failed" });
      h.page.gotos = [];
      h.page.assigned = [];
      h.page.onGoto = async (to) => {
        throw interrupted(to);
      };
      const { result, lines } = await logged(() =>
        h.sessions.run("agent", { action: "goto", url }),
      );
      expect(h.page.assigned).toEqual(inPage ? [url] : []);
      expect(result).toEqual({
        ok: false,
        status: 500,
        code: "action_failed",
        error: expect.any(String),
      });
      expect((result as { error: string }).error).not.toBe(
        (bare as { error: string }).error,
      );
      // Two tries, never a third.
      expect(h.page.gotos).toEqual([url, url]);
      expect(lines.some((l) => l.includes("navigation_interrupted"))).toBe(
        true,
      );
      noPageData(lines);
    } finally {
      h.stop();
    }
  }, 15_000);
}

// A goto in the page waits for the main frame's next navigation. A
// navigation is the goto's own when its request is for the goto's URL (a
// request has no fragment) or a redirect of such a request. When the wait
// ends on another one, the goto runs page.goto once; its own outcomes stay.
type Nav = { url: string; from?: string };
for (const [name, steps, retried, outcome] of [
  [
    "ends on a page navigation, and the goto's own never started",
    ["request /b", "commit /b", "load"],
    true,
    { ok: true, url: `${SITE}/x#top` },
  ],
  [
    "ends on a page navigation that commits before the goto's own",
    ["request /x", "request /b", "commit /b", "load"],
    true,
    { ok: true, url: `${SITE}/x#top` },
  ],
  [
    "ends on the abort of a page navigation that the goto's own replaced",
    ["request /b", "request /x", "fail /b", "abort"],
    true,
    { ok: true, url: `${SITE}/x#top` },
  ],
  [
    "ends on the goto's own load",
    ["request /x", "commit /x#top", "load"],
    false,
    { ok: true, url: `${SITE}/x#top` },
  ],
  [
    "ends on the load of a server redirect of the goto's own",
    ["request /x", "redirect /y from /x", "commit /y", "load"],
    false,
    { ok: true, url: `${SITE}/y` },
  ],
  [
    "ends on the abort of the goto's own",
    ["request /x", "fail /x", "abort"],
    false,
    { ok: false, error: expect.stringContaining("net::ERR_ABORTED") },
  ],
  [
    "ends on the abort of the goto's own after its answer (a 204)",
    ["request /x", "respond /x", "abort"],
    false,
    { ok: false, error: expect.stringContaining("net::ERR_ABORTED") },
  ],
  [
    "ends on the goto's own load, and the page then rewrites its URL",
    ["request /x", "commit /x", "commit /x?ref=1", "load"],
    false,
    { ok: true, url: `${SITE}/x?ref=1` },
  ],
  [
    "ends on a route the page makes itself for the goto's URL (no request)",
    ["commit /x", "load"],
    false,
    { ok: true, url: `${SITE}/x` },
  ],
] as const)
  test(`a goto in the page whose wait ${name} ${retried ? "loads its URL once more" : "keeps its outcome"}`, async () => {
    const h = await gateSession();
    try {
      await h.warm();
      const url = `${SITE}/x#top`;
      const requests = new Map<string, { url: () => string }>();
      const request = ({ url: path, from }: Nav) => {
        const r = {
          url: () => `${SITE}${path}`,
          isNavigationRequest: () => true,
          frame: () => h.page.mainFrame(),
          redirectedFrom: () => (from ? requests.get(from) : null) ?? null,
          failure: () => null,
        };
        requests.set(path, r);
        h.page.emit("request", r);
      };
      h.page.onAssign = () => {
        for (const step of steps) {
          const [verb, path, , from] = step.split(" ");
          if (verb === "request") request({ url: path });
          else if (verb === "redirect") request({ url: path, from });
          else if (verb === "respond") {
            const r = requests.get(path)!;
            h.page.emit("response", { request: () => r, status: () => 204 });
          } else if (verb === "fail") {
            const r = requests.get(path)!;
            Object.assign(r, {
              failure: () => ({ errorText: "net::ERR_ABORTED" }),
            });
            h.page.emit("requestfailed", r);
          } else if (verb === "commit") {
            h.page.current = `${SITE}${path}`;
            h.page.emit("framenavigated", h.page.mainFrame());
          } else if (verb === "load") h.page.navigation.resolve();
          else
            h.page.navigation.reject(
              new Error(`page.waitForNavigation: net::ERR_ABORTED`),
            );
        }
      };
      const { result, lines } = await logged(() =>
        h.sessions.run("agent", { action: "goto", url }),
      );
      // The goto ran in the page.
      expect(h.page.assigned).toEqual([url]);
      expect(result).toMatchObject(outcome);
      expect(h.page.gotos).toEqual(retried ? [url] : []);
      noPageData(lines);
    } finally {
      h.stop();
    }
  }, 15_000);

// Agent tabs (task 73a9fb57): open makes a tab in the member's browser and
// runs a goto on it, as one action.
test("open makes a tab, navigates it, and names the tab, the browser and the member", async () => {
  const h = await gateSession(5000, true);
  try {
    const result = await h.sessions.run("agent", {
      action: "open",
      url: `${SITE}/page`,
    });
    // Read before toMatchObject: bun 1.4.4 writes an asymmetric matcher
    // into the object it compares.
    const target = (result as { target?: unknown }).target;
    if (typeof target !== "string") throw new Error("open gave no target");
    expect(result).toMatchObject({
      ok: true,
      url: `${SITE}/page`,
      browser: "Browser 1",
    });
    expect(result).toHaveProperty("member");
    expect(h.page.gotos).toEqual([`${SITE}/page`]);
    const opens = h.commands.filter((m) => m.method === "open");
    expect(opens).toHaveLength(1);
    expect(opens[0].assignment).toBe(h.grant());
    const tabs = h.service.bridge.targets("member", "agent");
    expect(tabs.map((t) => [t.target, t.scope.kind])).toEqual([
      [target, "opened"],
    ]);
    // The next action without a target uses the opened tab.
    expect(
      await h.sessions.run("agent", { action: "screenshot" }),
    ).toMatchObject({ ok: true });
  } finally {
    h.stop();
  }
});

// Task d376e203: the viewport check of an opened tab reads the page before
// the action. A page that gives no answer must still fail at the page-answer
// bound, as a read on it did before the check.
test("a read on an opened tab whose page gives no answer fails at the page-answer bound, not at the deadline", async () => {
  const h = await gateSession(4000, true, 50);
  try {
    expect(
      await h.sessions.run("agent", { action: "open", url: `${SITE}/page` }),
    ).toMatchObject({ ok: true });
    h.page.answers = false;
    const started = performance.now();
    const result = await h.sessions.run("agent", { action: "snapshot" });
    const elapsed = performance.now() - started;
    // The check ran on the page that does not answer.
    expect(h.page.calls).toContain("evaluate");
    expect(result).toMatchObject({ ok: false, code: "action_failed" });
    // Well before the 4 s deadline.
    expect(elapsed).toBeLessThan(2000);
  } finally {
    h.stop();
  }
}, 15_000);

test("an opened tab whose viewport check fails still gets the action", async () => {
  const h = await gateSession(5000, true);
  try {
    expect(
      await h.sessions.run("agent", { action: "open", url: `${SITE}/page` }),
    ).toMatchObject({ ok: true });
    // Playwright's error when a navigation replaces the document during an
    // evaluate.
    h.page.evaluateError = new Error(
      "page.evaluate: Execution context was destroyed, most likely because of a navigation",
    );
    expect(
      await h.sessions.run("agent", { action: "screenshot" }),
    ).toMatchObject({ ok: true });
    expect(h.page.calls).toContain("evaluate");
    expect(h.page.calls).toContain("screenshot");
  } finally {
    h.stop();
  }
});

test("an open whose goto fails closes the new tab and returns the goto's error", async () => {
  const h = await gateSession(5000, true);
  try {
    h.page.onGoto = async () => {
      throw new Error("net::ERR_NAME_NOT_RESOLVED at https://site.test/page");
    };
    const result = await h.sessions.run("agent", {
      action: "open",
      url: `${SITE}/page`,
    });
    expect(result).toMatchObject({ ok: false, code: "action_failed" });
    // The enabling step: the tab was made and the goto ran on it.
    expect(h.commands.filter((m) => m.method === "open")).toHaveLength(1);
    expect(h.page.gotos).toEqual([`${SITE}/page`]);
    expect(
      h.commands.find(
        (m) => m.method === "detach" && m.assignment === h.grant(),
      )?.params,
    ).toEqual({ close: true });
    expect(h.service.bridge.targets("member", "agent")).toEqual([]);
  } finally {
    h.stop();
  }
});

test("an open to a Chrome Web Store page makes no tab and fails with its own reason", async () => {
  const h = await gateSession(5000, true);
  try {
    h.page.onGoto = async () => {
      throw new Error(STORE_REFUSAL);
    };
    // The enabling case: an open whose goto Chrome fails this way makes a
    // tab and gives the bare action_failed.
    const bare = await h.sessions.run("agent", {
      action: "open",
      url: `${SITE}/page`,
    });
    expect(bare).toMatchObject({
      ok: false,
      status: 500,
      code: "action_failed",
    });
    expect(h.commands.filter((m) => m.method === "open")).toHaveLength(1);
    expect(h.page.gotos).toEqual([`${SITE}/page`]);
    for (const url of [
      "https://chromewebstore.google.com/detail/x/abcdefghijklmnopabcdefghijklmnop",
      "https://chrome.google.com/webstore/devconsole",
    ]) {
      const result = await h.sessions.run("agent", { action: "open", url });
      expect({ url, result }).toEqual({
        url,
        result: {
          ok: false,
          status: 500,
          code: "action_failed",
          error: expect.any(String),
        },
      });
      expect((result as { error: string }).error).not.toBe(
        (bare as { error: string }).error,
      );
    }
    // No tab was made and nothing reached the page.
    expect(h.commands.filter((m) => m.method === "open")).toHaveLength(1);
    expect(h.page.gotos).toEqual([`${SITE}/page`]);
    expect(h.service.bridge.targets("member", "agent")).toEqual([]);
  } finally {
    h.stop();
  }
});

test("an input whose page reaches an office during the action dispatches nothing there", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    // The agent's page redirects to the office while Playwright waits for
    // the selector; the click then targets the office document.
    h.page.onClick = async () => {
      h.navigate(`${OFFICE}/settings`);
      await h.cdp("DOM.getDocument");
      const answer = await h.cdp("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 1,
        y: 1,
        button: "left",
      });
      if (answer.error) throw new Error("Protocol error: refused");
    };
    const result = await h.sessions.run("agent", {
      action: "click",
      selector: "text=Create token",
    });
    expect(h.page.current).toBe(`${OFFICE}/settings`);
    expect(result).toEqual(officeRefused);
    expect(h.reached).not.toContain("Input.dispatchMouseEvent");
    expect(h.reached).not.toContain("DOM.getDocument");
  } finally {
    h.stop();
  }
});

test("an input that lands the page on an office returns no url or title", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    // The click is dispatched on the agent's page and its navigation commits
    // on the office before the result is read.
    h.page.onClick = async () => {
      const answer = await h.cdp("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 1,
        y: 1,
        button: "left",
      });
      expect(answer.error).toBeUndefined();
      h.navigate(`${OFFICE}/`);
    };
    const result = await h.sessions.run("agent", {
      action: "click",
      selector: "a",
    });
    expect(h.reached).toContain("Input.dispatchMouseEvent");
    expect(h.page.current).toBe(`${OFFICE}/`);
    expect(result).toEqual(officeRefused);
  } finally {
    h.stop();
  }
});

// Task 34659f31: on a page that is already gated, Playwright would wait on
// the refused page until the action timeout (30 s in the incident), so the
// action is refused before Playwright runs.
for (const action of ["screenshot", "click"] as const)
  test(`a ${action} on a gated page is refused before Playwright runs`, async () => {
    const h = await gateSession();
    try {
      await h.warm();
      // A page script took the tab to the office between two actions.
      h.navigate(`${OFFICE}/`);
      const before = h.page.calls.length;
      const captures = h.reached.filter((m) => m === "Page.captureScreenshot");
      const result = await h.sessions.run("agent", {
        action,
        ...(action === "click" ? { selector: "a" } : {}),
      });
      expect(result).toEqual(officeRefused);
      expect(h.page.calls.slice(before)).toEqual([]);
      expect(h.reached.filter((m) => m === "Page.captureScreenshot")).toEqual(
        captures,
      );
    } finally {
      h.stop();
    }
  });

// Task 34659f31: the gate closes after the action started, and Playwright
// then waits on the refused page with no command in flight (the incident's
// journal line: phase start, pending 0). The action ends at the gate close,
// not at the action timeout, and does not lock the target out of a goto away.
// The ended action's own Playwright work sends nothing after that: a real
// click retries its selector across navigations, so it would otherwise land
// on the page the agent went to next.
test("a gate that closes during an action refuses it at once, and a goto away works after", async () => {
  const actionMs = 3000;
  const h = await gateSession(actionMs);
  const hold = Promise.withResolvers<void>();
  try {
    await h.warm();
    let late: "sent" | "failed" | undefined;
    const lateDone = Promise.withResolvers<void>();
    h.page.onClick = async () => {
      const via = h.via();
      h.navigate(`${OFFICE}/`);
      await hold.promise;
      try {
        late = "sent";
        await h.cdp(
          "Input.dispatchMouseEvent",
          { type: "mousePressed", x: 1, y: 1, button: "left" },
          via,
        );
      } catch {
        late = "failed";
      } finally {
        lateDone.resolve();
      }
    };
    const started = performance.now();
    const result = await h.sessions.run("agent", {
      action: "click",
      selector: "a",
    });
    const elapsed = performance.now() - started;
    // The condition: the click started on the site and its page reached
    // the office during it.
    expect(h.page.calls.at(-1)).toBe("click");
    expect(h.page.current).toBe(`${OFFICE}/`);
    expect(result).toEqual(officeRefused);
    // Well under the settle grace (1 s) too: an action ended through the
    // timeout path waits that grace for its hung operation.
    expect(elapsed).toBeLessThan(500);
    const away = await h.sessions.run("agent", {
      action: "goto",
      url: `${SITE}/after`,
    });
    expect(away).toMatchObject({ ok: true, url: `${SITE}/after` });
    // Task 662ed08b: the goto attaches a new client, whose first commands
    // must not land on the office page; the site gets one request.
    expect(h.navigated).toEqual([`${SITE}/after`]);
    // The ended click resumes on its own client and tries its input.
    hold.resolve();
    await Promise.race([lateDone.promise, Bun.sleep(500)]);
    expect(late).toBeDefined();
    expect(h.reached).not.toContain("Input.dispatchMouseEvent");
  } finally {
    hold.resolve();
    h.stop();
  }
}, 15_000);

// Task 662ed08b: the page reached the office between two actions, with the
// client still attached. The goto leaves, the site gets one request, and the
// client that sat on the office page sends nothing after.
test("a goto away from a page that reached an office between actions works and asks the site once", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    const old = h.via();
    h.navigate(`${OFFICE}/`);
    const result = await h.sessions.run("agent", {
      action: "goto",
      url: `${SITE}/after`,
    });
    expect(result).toMatchObject({
      ok: true,
      url: `${SITE}/after`,
      title: `Title of ${SITE}/after`,
    });
    expect(h.navigated).toEqual([`${SITE}/after`]);
    // The gate is open again (the goto is ok), so a live old client would
    // reach the page.
    const before = h.reached.length;
    try {
      await Promise.race([
        h.cdp("Runtime.evaluate", { expression: "1" }, old),
        Bun.sleep(100),
      ]);
    } catch {
      // A closed transport throws at send.
    }
    expect(h.reached.slice(before)).toEqual([]);
  } finally {
    h.stop();
  }
});

// Task 3874a2fa: a check for humans the agent cannot pass. A stand-in
// Playwright child frame at url whose owner element answers probe.
const checkFrame = (
  url: string,
  probe: () => { visible: boolean; passed: boolean },
) => ({
  url: () => url,
  isDetached: () => false,
  // A screenshot's password-field mask (task 5a6b5acb).
  locator: () => ({}),
  frameElement: async () => ({
    evaluate: async () => probe(),
    dispose: async () => {},
  }),
});
const SIGNUP = "https://signup.test";
const RECAPTCHA_ANCHOR =
  "https://www.google.com/recaptcha/api2/anchor?ar=1&k=KEY&hl=en&size=normal";

test("an action on a page with a check that did not pass names its provider in the result", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    h.page.childFrames.push(
      checkFrame(RECAPTCHA_ANCHOR, () => ({ visible: true, passed: false })),
    );
    // Another origin: the goto takes page.goto.
    const result = await h.sessions.run("agent", {
      action: "goto",
      url: `${SIGNUP}/signup`,
    });
    expect(result).toMatchObject({
      ok: true,
      url: `${SIGNUP}/signup`,
      challenge: "recaptcha",
    });
    // Passed: the field goes.
    h.page.childFrames.splice(
      0,
      1,
      checkFrame(RECAPTCHA_ANCHOR, () => ({ visible: true, passed: true })),
    );
    const after = await h.sessions.run("agent", { action: "screenshot" });
    expect(after).toMatchObject({ ok: true, url: `${SIGNUP}/signup` });
    expect(after).not.toHaveProperty("challenge");
  } finally {
    h.stop();
  }
});

test("a Cloudflare check that passes by leaving its page gives the next page's url and title", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    h.navigate(`${SITE}/cdn-cgi/challenge`);
    let probes = 0;
    h.page.childFrames.push(
      checkFrame("https://challenges.cloudflare.com/cdn-cgi/x", () => {
        // The managed challenge passes: its page goes to the site.
        if (++probes === 1)
          setTimeout(() => {
            h.page.childFrames.length = 0;
            h.navigate(`${SITE}/home`);
          }, 50);
        return { visible: true, passed: false };
      }),
    );
    const result = await h.sessions.run("agent", { action: "screenshot" });
    expect(probes).toBeGreaterThan(0);
    expect(result).toMatchObject({
      ok: true,
      url: `${SITE}/home`,
      title: `Title of ${SITE}/home`,
    });
    expect(result).not.toHaveProperty("challenge");
  } finally {
    h.stop();
  }
});

// Task d5623ac5: a page script in the popup took the tab behind it to an
// office. A client that attaches then (after the first one ended: a timeout,
// a debugger recovery, an actor switch) works on the popup, but the gate
// refused its setup of the tab. Once the member closes the popup and takes
// the tab to a site, that client must not act there: Playwright would wait
// on a page it never set up until the action timeout, on every action.
test("a client whose setup of the tab behind a popup was refused is replaced once the tab opens", async () => {
  const h = await gateSession(1000);
  try {
    await h.warm();
    h.openPopup();
    h.navigate(`${OFFICE}/`);
    h.via().wire.close();
    expect(
      await h.sessions.run("agent", { action: "screenshot" }),
    ).toMatchObject({ ok: true, url: `${SITE}/pop` });
    // The condition: a second client attached beside the popup, with its
    // setup of the tab refused.
    expect(h.clients).toHaveLength(2);
    expect([...h.clients[1].refused]).toEqual(["root"]);
    const stale = h.via();
    h.closePopup();
    h.navigate(`${SITE}/next`);
    const result = await h.sessions.run("agent", { action: "screenshot" });
    expect(result).toMatchObject({ ok: true, url: `${SITE}/next` });
    expect(h.clients).toHaveLength(3);
    expect([...h.clients[2].refused]).toEqual([]);
    // The replaced client sends nothing after.
    const before = h.reached.length;
    try {
      await Promise.race([
        h.cdp("Runtime.evaluate", { expression: "1" }, stale),
        Bun.sleep(100),
      ]);
    } catch {
      // A closed transport throws at send.
    }
    expect(h.reached.slice(before)).toEqual([]);
  } finally {
    h.stop();
  }
});

// Task d5623ac5, the control: a client that set the tab up before the gate
// closed keeps working once the tab opens, also after the gate refused one
// of its commands there.
test("a client that set the tab up before its gate closed behind a popup stays", async () => {
  const h = await gateSession(1000);
  try {
    await h.warm();
    h.openPopup();
    h.navigate(`${OFFICE}/`);
    // The condition: a command of this client on the gated tab is refused.
    expect(
      (await h.cdp("Runtime.evaluate", { expression: "1" })).error,
    ).toBeDefined();
    h.closePopup();
    h.navigate(`${SITE}/next`);
    const result = await h.sessions.run("agent", { action: "screenshot" });
    expect(result).toMatchObject({ ok: true, url: `${SITE}/next` });
    expect(h.clients).toHaveLength(1);
  } finally {
    h.stop();
  }
});

// Task 662ed08b: a leave whose navigation never commits ends with the
// action, and does not hold the grant: the next action is sent.
test("a goto away that never commits does not lock the target out", async () => {
  const actionMs = 300;
  const h = await gateSession(actionMs);
  try {
    await h.warm();
    h.navigate(`${OFFICE}/`);
    h.chrome.commits = false;
    const before = h.reached.length;
    const stuck = await h.sessions.run("agent", {
      action: "goto",
      url: `${SITE}/slow`,
    });
    // The condition: the navigation reached Chrome and did not commit.
    expect(h.navigated).toEqual([`${SITE}/slow`]);
    expect(h.page.current).toBe(`${OFFICE}/`);
    expect(stuck.ok).toBe(false);
    // The leave that ran out stops its load, so it cannot commit later
    // behind the agent's next action.
    expect(h.reached.slice(before)).toContain("Page.stopLoading");
    h.chrome.commits = true;
    const away = await h.sessions.run("agent", {
      action: "goto",
      url: `${SITE}/after`,
    });
    expect(away).toMatchObject({ ok: true, url: `${SITE}/after` });
    expect(h.navigated).toEqual([`${SITE}/slow`, `${SITE}/after`]);
  } finally {
    h.stop();
  }
});

test("an action that fails on a refused command is refused, even when its first command was refused at once", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    let first: { error?: unknown } | undefined;
    // The gate stays open: the first command, a navigation to the office,
    // leaves in the same tick the action starts and is refused without
    // closing the gate.
    h.page.onClick = async () => {
      const sent = h.cdp("Page.navigate", { url: `${OFFICE}/` });
      first = await sent;
      throw new Error("Protocol error (Page.navigate): refused");
    };
    const result = await h.sessions.run("agent", {
      action: "click",
      selector: "button",
    });
    expect(first?.error).toBeDefined();
    expect(h.page.current).toBe(`${SITE}/start`);
    expect(result).toEqual(officeRefused);
  } finally {
    h.stop();
  }
});

// Task 34659f31: the member turned the offer off (here, the agent's close),
// so the target the agent holds is gone. The answer points the agent at the
// tabs action: a tab the member offers again has a new target.
test("an action on a target that is no longer offered points to tabs", async () => {
  const h = await gateSession();
  try {
    await h.warm();
    const listed = await h.sessions.run("agent", { action: "tabs" });
    const target = (listed as { tabs: { target: string }[] }).tabs[0].target;
    expect(await h.sessions.run("agent", { action: "close" })).toMatchObject({
      ok: true,
      closed: true,
    });
    // The condition: the target is no longer offered.
    expect(await h.sessions.run("agent", { action: "tabs" })).toMatchObject({
      ok: true,
      tabs: [],
    });
    const stale = await h.sessions.run("agent", {
      action: "screenshot",
      target,
    });
    expect(stale).toMatchObject({ ok: false, code: "browser_control_ended" });
    expect((stale as { error: string }).error).toMatch(/\btabs\b/);
    const untargeted = await h.sessions.run("agent", { action: "screenshot" });
    expect(untargeted).toMatchObject({
      ok: false,
      code: "browser_control_ended",
    });
    expect((untargeted as { error: string }).error).not.toBe(
      (stale as { error: string }).error,
    );
  } finally {
    h.stop();
  }
});
