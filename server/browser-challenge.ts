import type { ElementHandle, Frame, Page } from "playwright-core";
import { withinDeadline } from "./browser-frames";

/** A provider whose check for humans an agent tab cannot pass. */
export type ChallengeKind = "cloudflare" | "hcaptcha" | "recaptcha";

/** How long an unpassed Cloudflare check may take to pass on its own. */
export const CHALLENGE_SETTLE_MS = 4000;
const POLL_MS = 250;

/** The provider of a check frame, from its URL; undefined for any other frame. */
export function classifyChallengeFrame(url: string): ChallengeKind | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return undefined;
  const host = parsed.hostname;
  // Turnstile and the managed challenge page load the same frame host.
  if (host === "challenges.cloudflare.com") return "cloudflare";
  if (host === "hcaptcha.com" || host.endsWith(".hcaptcha.com")) {
    // The frame role is in the hash; the invisible checkbox never shows.
    const role = new URLSearchParams(parsed.hash.slice(1)).get("frame");
    return role === "checkbox" || role === "challenge" ? "hcaptcha" : undefined;
  }
  if (
    (host === "www.google.com" || host === "www.recaptcha.net") &&
    /^\/recaptcha\/(api2|enterprise)\/anchor$/.test(parsed.pathname) &&
    // The v3 badge and the invisible v2 are on many normal pages.
    parsed.searchParams.get("size") !== "invisible"
  )
    return "recaptcha";
  return undefined;
}

/** Runs in the page, on the frame's owner element: is the widget drawn, and
 * did it get a response? Playwright sends it to the page as source, so it
 * uses nothing from this module. */
export function probeChallengeFrame(
  iframe: Element,
  kind: ChallengeKind,
): { visible: boolean; passed: boolean } {
  const box = iframe.getBoundingClientRect();
  // Invisible Turnstile draws a 1x1 frame at opacity 0.01, which
  // checkVisibility() calls visible; the smallest real widget (a compact
  // checkbox) is about 150 px wide. Under 10 px a side, nothing shows.
  const minSide = 10;
  const visible =
    box.width >= minSide &&
    box.height >= minSide &&
    (typeof iframe.checkVisibility !== "function" || iframe.checkVisibility());
  const name =
    kind === "cloudflare"
      ? "cf-turnstile-response"
      : kind === "hcaptcha"
        ? "h-captcha-response"
        : "g-recaptcha-response";
  // The widget's own field: the nearest ancestor that holds one. Turnstile
  // draws its frame in a closed shadow root, so the walk crosses each root
  // to its host.
  let node: Element | null = iframe;
  while (node) {
    const fields = node.querySelectorAll(`[name="${name}"]`);
    if (fields.length)
      return {
        visible,
        passed: Array.from(fields).every(
          (field) => ((field as HTMLInputElement).value ?? "") !== "",
        ),
      };
    node =
      node.parentElement ??
      (node.getRootNode() as Partial<ShadowRoot>).host ??
      null;
  }
  // No field (for example Turnstile's response-field: false): ask the
  // provider's script.
  type Api = { getResponse?: () => unknown; enterprise?: Api };
  const win = iframe.ownerDocument.defaultView as unknown as Record<
    string,
    Api | undefined
  > | null;
  let api =
    win?.[
      kind === "cloudflare"
        ? "turnstile"
        : kind === "hcaptcha"
          ? "hcaptcha"
          : "grecaptcha"
    ];
  if (kind === "recaptcha" && typeof api?.getResponse !== "function")
    api = api?.enterprise;
  let response: unknown;
  try {
    response =
      typeof api?.getResponse === "function" ? api.getResponse() : undefined;
  } catch {
    response = undefined;
  }
  return {
    visible,
    passed: typeof response === "string" && response !== "",
  };
}

type ProbeState = "gone" | "hidden" | "passed" | "open";

async function probeFrame(
  page: Page,
  frame: Frame,
  kind: ChallengeKind,
  deadline: number,
): Promise<ProbeState> {
  const gone = () => frame.isDetached() || !page.frames().includes(frame);
  if (gone()) return "gone";
  const bound = () => Math.max(1, deadline - performance.now());
  let handle: ElementHandle | undefined;
  try {
    const element = frame.frameElement();
    try {
      handle = await withinDeadline(element, bound());
    } catch (error) {
      // A handle that arrives after the bound is released at once.
      element.then(
        (late) => void late.dispose().catch(() => {}),
        () => {},
      );
      throw error;
    }
    const answer = await withinDeadline(
      handle.evaluate(probeChallengeFrame, kind),
      bound(),
    );
    if (!answer.visible) return "hidden";
    return answer.passed ? "passed" : "open";
  } catch {
    // A frame that went away is no check; any other failure counts as not
    // passed, so the agent hears of it and can look.
    return gone() ? "gone" : "open";
  } finally {
    if (handle) void handle.dispose().catch(() => {});
  }
}

/** The kind of the first visible check on the page that did not pass within
 * the budget. A Cloudflare check gets up to CHALLENGE_SETTLE_MS to pass once;
 * a frame in `seen` already stayed open through a settle and is reported at
 * once. */
export async function findOpenChallenge(
  page: Page,
  budgetMs: number,
  seen: WeakSet<Frame>,
): Promise<ChallengeKind | undefined> {
  // A probe cut short is no evidence that a check is open: with less than
  // one poll left (a slow action spent the reserve), the next action checks.
  if (budgetMs < POLL_MS) return undefined;
  const deadline = performance.now() + Math.min(budgetMs, CHALLENGE_SETTLE_MS);
  const main = page.mainFrame();
  for (const frame of page.frames()) {
    if (frame === main) continue;
    const kind = classifyChallengeFrame(frame.url());
    if (!kind) continue;
    // A checkbox never passes without a click, and a seen frame already
    // had its settle: one probe each.
    const settle = kind === "cloudflare" && !seen.has(frame);
    let waited = false;
    for (;;) {
      const state = await probeFrame(page, frame, kind, deadline);
      if (state !== "open") break;
      if (!settle || deadline - performance.now() < POLL_MS) {
        // Only a frame that had time to pass skips the settle later.
        if (settle && waited) seen.add(frame);
        return kind;
      }
      await Bun.sleep(POLL_MS);
      waited = true;
    }
  }
  return undefined;
}
