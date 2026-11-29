import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { Frame, Page } from "playwright-core";
import {
  type ChallengeKind,
  classifyChallengeFrame,
  findOpenChallenge,
  probeChallengeFrame,
} from "./browser-challenge";

// Task 3874a2fa: browser control tells the agent when a page shows a check
// for humans that did not pass, so it asks the member at once.

const TURNSTILE =
  "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/abc/0x4AAAAAAA/auto/fbE/new/normal/auto/";
const HCAPTCHA = (hash: string) =>
  `https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#${hash}`;
const RECAPTCHA = (path: string, size: string) =>
  `https://www.google.com/recaptcha/${path}?ar=1&k=KEY&co=aHR0cHM6&hl=en&v=v1&size=${size}&cb=x1`;

test("classifyChallengeFrame names the provider of a check frame and nothing else", () => {
  const cases: [string, ChallengeKind | undefined][] = [
    // Cloudflare: the Turnstile widget and the managed challenge page load
    // the same frame host.
    [TURNSTILE, "cloudflare"],
    ["https://challenges.cloudflare.com/", "cloudflare"],
    ["https://challenges.cloudflare.com.evil.test/x", undefined],
    ["https://xchallenges.cloudflare.com/x", undefined],
    ["https://evil.test/challenges.cloudflare.com/x", undefined],
    ["https://cloudflare.com/x", undefined],
    // hCaptcha: the checkbox or the challenge, never the invisible one.
    [HCAPTCHA("frame=checkbox&id=0abc&host=example.test"), "hcaptcha"],
    [HCAPTCHA("id=0abc&frame=checkbox&host=example.test"), "hcaptcha"],
    [HCAPTCHA("frame=challenge&id=0abc"), "hcaptcha"],
    ["https://hcaptcha.com/x#frame=checkbox", "hcaptcha"],
    [HCAPTCHA("frame=checkbox-invisible&id=0abc"), undefined],
    [HCAPTCHA("id=0abc"), undefined],
    ["https://newassets.hcaptcha.com/x?frame=checkbox", undefined],
    ["https://hcaptcha.com.evil.test/x#frame=checkbox", undefined],
    ["https://evilhcaptcha.com/x#frame=checkbox", undefined],
    // reCAPTCHA: an anchor that is not invisible, on either host.
    [RECAPTCHA("api2/anchor", "normal"), "recaptcha"],
    [RECAPTCHA("enterprise/anchor", "compact"), "recaptcha"],
    [
      "https://www.recaptcha.net/recaptcha/api2/anchor?k=KEY&size=normal",
      "recaptcha",
    ],
    [RECAPTCHA("api2/anchor", "invisible"), undefined],
    [RECAPTCHA("enterprise/anchor", "invisible"), undefined],
    [RECAPTCHA("api2/bframe", "normal"), undefined],
    ["https://www.google.com/search?q=recaptcha+api2+anchor", undefined],
    [
      "https://www.google.com.evil.test/recaptcha/api2/anchor?size=normal",
      undefined,
    ],
    [
      "https://evil.test/recaptcha/api2/anchor?size=normal&host=www.google.com",
      undefined,
    ],
    // Not a web page, or not a URL.
    ["about:blank", undefined],
    ["", undefined],
    ["not a url", undefined],
    ["data:text/html,https://challenges.cloudflare.com/", undefined],
    ["javascript:'https://challenges.cloudflare.com/'", undefined],
  ];
  expect(cases.map(([url]) => [url, classifyChallengeFrame(url)])).toEqual(
    cases,
  );
});

// --- probeChallengeFrame, on a DOM shaped as each provider draws it ------

type Box = { width: number; height: number };
const SHOWN: Box = { width: 300, height: 65 };

function dom() {
  const window = new Window({ url: "https://example.test/" });
  const document = window.document as unknown as Document;
  // happy-dom lays nothing out: each iframe gets the box and visibility the
  // case gives it.
  const iframe = (
    parent: Node,
    box: Box = SHOWN,
    visible = true,
  ): HTMLIFrameElement => {
    const frame = document.createElement("iframe");
    Object.defineProperty(frame, "getBoundingClientRect", {
      value: () => ({ ...box, x: 0, y: 0, top: 0, left: 0, right: 0 }),
    });
    Object.defineProperty(frame, "checkVisibility", { value: () => visible });
    parent.appendChild(frame);
    return frame;
  };
  const field = (parent: Node, tag: string, name: string, value = "") => {
    const element = document.createElement(tag) as HTMLInputElement;
    element.setAttribute("name", name);
    if (tag === "input") element.setAttribute("type", "hidden");
    element.value = value;
    parent.appendChild(element);
    return element;
  };
  // Turnstile: the container holds the response input in its light DOM and
  // draws the iframe in a closed shadow root.
  const turnstile = (parent: Node, value = "", box?: Box) => {
    const container = document.createElement("div");
    container.className = "cf-turnstile";
    parent.appendChild(container);
    const shadow = container.attachShadow({ mode: "closed" });
    const inner = document.createElement("div");
    shadow.appendChild(inner);
    const frame = iframe(inner, box);
    const input = field(container, "input", "cf-turnstile-response", value);
    return { frame, input };
  };
  const recaptcha = (parent: Node, value = "") => {
    const container = document.createElement("div");
    container.className = "g-recaptcha";
    parent.appendChild(container);
    const wrap = document.createElement("div");
    container.appendChild(wrap);
    const frame = iframe(wrap);
    const textarea = field(
      container,
      "textarea",
      "g-recaptcha-response",
      value,
    );
    return { frame, textarea };
  };
  const hcaptcha = (parent: Node, value = "") => {
    const container = document.createElement("div");
    container.className = "h-captcha";
    parent.appendChild(container);
    const frame = iframe(container);
    const textarea = field(container, "textarea", "h-captcha-response", value);
    return { frame, textarea };
  };
  const form = document.createElement("form");
  document.body.appendChild(form);
  return {
    window: window as unknown as Record<string, unknown>,
    document,
    form,
    iframe,
    field,
    turnstile,
    recaptcha,
    hcaptcha,
  };
}

test("probeChallengeFrame reads the response of the widget that owns the frame", () => {
  const d = dom();
  // Two Turnstile widgets in one form: one passed, one not.
  const passed = d.turnstile(d.form, "token-a");
  const open = d.turnstile(d.form);
  expect(probeChallengeFrame(passed.frame, "cloudflare")).toEqual({
    visible: true,
    passed: true,
  });
  expect(probeChallengeFrame(open.frame, "cloudflare")).toEqual({
    visible: true,
    passed: false,
  });
  // The token arrives.
  open.input.value = "token-b";
  expect(probeChallengeFrame(open.frame, "cloudflare").passed).toBe(true);
});

test("probeChallengeFrame does not take another widget's field for the frame's own", () => {
  const d = dom();
  // A reCAPTCHA v3 badge comes first in the page with its own empty field;
  // the v2 checkbox after it passed.
  const badge = d.document.createElement("div");
  d.document.body.insertBefore(badge, d.form);
  d.field(badge, "textarea", "g-recaptcha-response");
  const checkbox = d.recaptcha(d.form, "token");
  expect(probeChallengeFrame(checkbox.frame, "recaptcha").passed).toBe(true);
  // A field of another provider next to the frame is no response to it.
  const cf = d.document.createElement("div");
  d.form.appendChild(cf);
  const frame = d.iframe(cf);
  d.field(cf, "textarea", "h-captcha-response", "token");
  expect(probeChallengeFrame(frame, "cloudflare").passed).toBe(false);
});

test("probeChallengeFrame reads the hCaptcha and reCAPTCHA fields", () => {
  const d = dom();
  const h = d.hcaptcha(d.form);
  const r = d.recaptcha(d.form);
  expect(probeChallengeFrame(h.frame, "hcaptcha")).toEqual({
    visible: true,
    passed: false,
  });
  expect(probeChallengeFrame(r.frame, "recaptcha")).toEqual({
    visible: true,
    passed: false,
  });
  h.textarea.value = "token";
  r.textarea.value = "token";
  expect(probeChallengeFrame(h.frame, "hcaptcha").passed).toBe(true);
  expect(probeChallengeFrame(r.frame, "recaptcha").passed).toBe(true);
});

test("probeChallengeFrame asks the provider's script when the widget has no field", () => {
  const cases: {
    kind: ChallengeKind;
    api: (response: unknown) => Record<string, unknown>;
  }[] = [
    {
      kind: "cloudflare",
      api: (r) => ({ turnstile: { getResponse: () => r } }),
    },
    { kind: "hcaptcha", api: (r) => ({ hcaptcha: { getResponse: () => r } }) },
    {
      kind: "recaptcha",
      api: (r) => ({ grecaptcha: { getResponse: () => r } }),
    },
    {
      kind: "recaptcha",
      api: (r) => ({ grecaptcha: { enterprise: { getResponse: () => r } } }),
    },
  ];
  const seen = cases.map(({ kind, api }) => {
    const answers: [unknown, boolean][] = [];
    for (const response of ["token", "", undefined]) {
      const d = dom();
      // Rendered with no response field (Turnstile's response-field: false).
      const container = d.document.createElement("div");
      d.form.appendChild(container);
      const frame = d.iframe(container);
      Object.assign(d.window, api(response));
      answers.push([response, probeChallengeFrame(frame, kind).passed]);
    }
    return answers;
  });
  expect(seen).toEqual(
    cases.map(() => [
      ["token", true],
      ["", false],
      [undefined, false],
    ]),
  );
  // No field and no script: not passed.
  const d = dom();
  const frame = d.iframe(d.form);
  expect(probeChallengeFrame(frame, "cloudflare")).toEqual({
    visible: true,
    passed: false,
  });
});

test("probeChallengeFrame calls a widget hidden when it is too small to see or is not visible", () => {
  const d = dom();
  const flat = d.iframe(d.form, { width: 0, height: 0 });
  const narrow = d.iframe(d.form, { width: 0, height: 65 });
  const hidden = d.iframe(d.form, SHOWN, false);
  // An invisible Turnstile: a 1 px fixed frame at opacity 0.01, which
  // checkVisibility() calls visible (seen live in Chrome).
  const pixel = d.iframe(d.form, { width: 1, height: 1 });
  const shown = d.iframe(d.form);
  // Turnstile's compact size.
  const compact = d.iframe(d.form, { width: 150, height: 140 });
  expect(
    [flat, narrow, hidden, pixel, shown, compact].map(
      (frame) => probeChallengeFrame(frame, "cloudflare").visible,
    ),
  ).toEqual([false, false, false, false, true, true]);
});

// --- findOpenChallenge, on stand-in Playwright frames --------------------

// "detach": the frame goes away while the evaluate runs, which then throws.
type Probe = { visible: boolean; passed: boolean } | Error | "hang" | "detach";

// A stand-in Playwright frame. probe answers each evaluate of the owner
// element in turn (the last answer repeats). A detached frame leaves
// page.frames() and its frameElement() throws, as Playwright's does.
// latencyMs: how long each evaluate takes to answer, as a CDP round trip.
function frame(url: string, probes: Probe[] = []) {
  const state = {
    detached: false,
    elements: 0,
    evaluates: 0,
    disposed: 0,
    kinds: [] as unknown[],
    probes,
    latencyMs: 0,
  };
  const value = {
    url: () => url,
    isDetached: () => state.detached,
    frameElement: async () => {
      if (state.detached) throw new Error("Frame was detached");
      state.elements++;
      return {
        evaluate: async (fn: unknown, kind: unknown) => {
          expect(fn).toBe(probeChallengeFrame);
          state.kinds.push(kind);
          if (state.latencyMs) await Bun.sleep(state.latencyMs);
          if (state.detached)
            throw new Error("Execution context was destroyed");
          const answer =
            state.probes[Math.min(state.evaluates, state.probes.length - 1)];
          state.evaluates++;
          if (answer instanceof Error) throw answer;
          if (answer === "hang") return new Promise(() => {});
          if (answer === "detach") {
            state.detached = true;
            throw new Error("Execution context was destroyed");
          }
          return answer;
        },
        dispose: async () => {
          state.disposed++;
        },
      };
    },
  };
  return { frame: value as unknown as Frame, state };
}

function page(...frames: { frame: Frame; state: { detached: boolean } }[]) {
  const main = frame("https://example.test/");
  const all = [main, ...frames];
  return {
    page: {
      frames: () => all.filter((f) => !f.state.detached).map((f) => f.frame),
      mainFrame: () => main.frame,
    } as unknown as Page,
    main,
  };
}

const OPEN = { visible: true, passed: false };
const PASSED = { visible: true, passed: true };
const HIDDEN = { visible: false, passed: false };

test("a page with no check frame costs no probe", async () => {
  const others = [
    frame("https://example.test/embed"),
    frame("https://www.youtube.com/embed/x"),
    frame(RECAPTCHA("api2/anchor", "invisible")),
    frame("about:blank"),
  ];
  const { page: p, main } = page(...others);
  expect(await findOpenChallenge(p, 2000, new WeakSet())).toBeUndefined();
  expect([main, ...others].map((f) => f.state.elements)).toEqual([
    0, 0, 0, 0, 0,
  ]);
});

test("an hCaptcha or reCAPTCHA checkbox that did not pass is reported at once", async () => {
  for (const [url, kind] of [
    [HCAPTCHA("frame=checkbox&id=1"), "hcaptcha"],
    [RECAPTCHA("api2/anchor", "normal"), "recaptcha"],
  ] as const) {
    const check = frame(url, [OPEN]);
    const started = performance.now();
    expect(await findOpenChallenge(page(check).page, 2000, new WeakSet())).toBe(
      kind,
    );
    // A checkbox never passes without a click: no settle.
    expect(check.state.evaluates).toBe(1);
    expect(performance.now() - started).toBeLessThan(200);
    expect(check.state.kinds).toEqual([kind]);
  }
});

test("a check that passed, or is hidden, is not reported", async () => {
  for (const probe of [PASSED, HIDDEN]) {
    const check = frame(RECAPTCHA("api2/anchor", "normal"), [probe]);
    expect(
      await findOpenChallenge(page(check).page, 2000, new WeakSet()),
    ).toBeUndefined();
    expect(check.state.evaluates).toBe(1);
  }
});

test("the walk goes past a passed check to an open one, and releases each element", async () => {
  const passed = frame(RECAPTCHA("api2/anchor", "normal"), [PASSED]);
  const open = frame(HCAPTCHA("frame=checkbox&id=1"), [OPEN]);
  expect(
    await findOpenChallenge(page(passed, open).page, 2000, new WeakSet()),
  ).toBe("hcaptcha");
  for (const f of [passed, open])
    expect(f.state.disposed).toBe(f.state.elements);
  expect(open.state.elements).toBeGreaterThan(0);
});

test("a Cloudflare check that stays open through the settle is reported, and at once the next time", async () => {
  const check = frame(TURNSTILE, [OPEN]);
  const { page: p } = page(check);
  const seen = new WeakSet<Frame>();
  const started = performance.now();
  expect(await findOpenChallenge(p, 600, seen)).toBe("cloudflare");
  const settled = performance.now() - started;
  // It polled through the budget, and the budget bounds the settle.
  expect(check.state.evaluates).toBeGreaterThan(1);
  expect(settled).toBeGreaterThanOrEqual(400);
  expect(settled).toBeLessThan(1200);
  expect(check.state.disposed).toBe(check.state.elements);
  // The next action does not wait on it again.
  const before = check.state.evaluates;
  const again = performance.now();
  expect(await findOpenChallenge(p, 600, seen)).toBe("cloudflare");
  expect(check.state.evaluates - before).toBe(1);
  expect(performance.now() - again).toBeLessThan(200);
});

test("a Cloudflare check whose token arrives during the settle is not reported", async () => {
  const check = frame(TURNSTILE, [OPEN, OPEN, PASSED]);
  const started = performance.now();
  expect(
    await findOpenChallenge(page(check).page, 2000, new WeakSet()),
  ).toBeUndefined();
  expect(check.state.evaluates).toBe(3);
  // It stops on the pass, not at the end of the budget.
  expect(performance.now() - started).toBeLessThan(1500);
});

test("a Cloudflare check whose frame goes away during the settle is not reported", async () => {
  const check = frame(TURNSTILE, [OPEN]);
  const { page: p } = page(check);
  const started = performance.now();
  setTimeout(() => {
    check.state.detached = true;
  }, 100);
  expect(await findOpenChallenge(p, 2000, new WeakSet())).toBeUndefined();
  expect(check.state.evaluates).toBeGreaterThan(0);
  expect(performance.now() - started).toBeLessThan(1500);
});

test("a check whose frame goes away during its probe is not reported", async () => {
  // A checkbox gets one probe, so no later poll sees the frame gone.
  const check = frame(HCAPTCHA("frame=checkbox&id=1"), ["detach"]);
  expect(
    await findOpenChallenge(page(check).page, 2000, new WeakSet()),
  ).toBeUndefined();
  expect(check.state.evaluates).toBe(1);
});

test("a check whose probe fails counts as not passed", async () => {
  const recaptcha = frame(RECAPTCHA("api2/anchor", "normal"), [
    new Error("Execution context was destroyed"),
  ]);
  expect(
    await findOpenChallenge(page(recaptcha).page, 2000, new WeakSet()),
  ).toBe("recaptcha");
  const turnstile = frame(TURNSTILE, [new Error("Target closed")]);
  expect(
    await findOpenChallenge(page(turnstile).page, 400, new WeakSet()),
  ).toBe("cloudflare");
  expect(turnstile.state.evaluates).toBeGreaterThan(1);
});

test("a probe that never answers ends at the budget and counts as not passed", async () => {
  const check = frame(RECAPTCHA("api2/anchor", "normal"), ["hang"]);
  const result = await Promise.race([
    findOpenChallenge(page(check).page, 300, new WeakSet()),
    Bun.sleep(1000).then(() => "still waiting"),
  ]);
  expect(result).toBe("recaptcha");
});

test("a check seen before that has since passed is not reported", async () => {
  const check = frame(TURNSTILE, [OPEN]);
  const { page: p } = page(check);
  const seen = new WeakSet<Frame>();
  expect(await findOpenChallenge(p, 400, seen)).toBe("cloudflare");
  // The member passes it: the same frame now holds a token.
  check.state.probes = [PASSED];
  check.state.evaluates = 0;
  expect(await findOpenChallenge(p, 400, seen)).toBeUndefined();
});

// A slow action leaves little budget: a goto that ends with loading:true
// reaches the check after the input reserve is spent. A probe the budget cuts
// short is no evidence that a passed or hidden check is open, and a frame that
// got no settle must get one later.
test("a check the budget leaves no time to probe is not reported when it passed or is hidden", async () => {
  for (const [url, probe] of [
    [RECAPTCHA("api2/anchor", "normal"), PASSED],
    [TURNSTILE, HIDDEN],
  ] as const) {
    const check = frame(url, [probe]);
    check.state.latencyMs = 20;
    expect(
      await findOpenChallenge(page(check).page, -1000, new WeakSet()),
    ).toBeUndefined();
  }
});

// Just over one 250 ms poll: enough to probe, not enough to wait once the
// probe's 20 ms are spent.
const POLL_BUDGET = 260;

test("a Cloudflare check that got no settle gets one on the next action", async () => {
  // No budget at all, and a budget that the first probe spends before a
  // poll could wait.
  for (const budget of [-1000, POLL_BUDGET]) {
    const check = frame(TURNSTILE, [OPEN]);
    check.state.latencyMs = 20;
    const { page: p } = page(check);
    const seen = new WeakSet<Frame>();
    await findOpenChallenge(p, budget, seen);
    // Next action, with time: it passes during the settle.
    check.state.latencyMs = 0;
    check.state.probes = [OPEN, PASSED];
    check.state.evaluates = 0;
    expect([budget, await findOpenChallenge(p, 2000, seen)]).toEqual([
      budget,
      undefined,
    ]);
    expect(check.state.evaluates).toBe(2);
  }
});
