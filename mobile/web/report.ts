// "Report": the person writes to us about AI content, without leaving the app.
// Only the text goes out (api/app-report.ts takes it).

import type { HttpResult } from "./native.ts";
import { PRIVACY_URL } from "./consent.ts";
import { button, element, line, outsideLink, type MobileT } from "./parts.ts";

export const REPORT_URL = "https://isomux.com/api/app-report";

// The server refuses a longer text (APP_REPORT_LIMITS).
export const MAX_REPORT_CHARS = 5_000;

export const REPORT_TIMEOUT_MS = 15_000;

// What Capacitor's native HTTP takes (9.2.1).
export interface ReportRequest {
  method: "POST";
  url: string;
  headers: Record<string, string>;
  data: { message: string };
  disableRedirects: true;
  connectTimeout: number;
  readTimeout: number;
}

export interface ReportOptions {
  // CapacitorHttp's request: this page itself may reach no other site.
  request: (options: ReportRequest) => Promise<HttpResult>;
  // Opens a page in the phone's browser.
  openOutside: (url: string) => void;
  close: () => void;
  t: MobileT;
}

// The server took it only when it says so: a proxy or a sign-in page can also
// answer 200.
function wasSent({ status, data }: HttpResult): boolean {
  if (status !== 200) return false;
  try {
    const body: unknown = typeof data === "string" ? JSON.parse(data) : data;
    return (body as { ok?: unknown } | null)?.ok === true;
  } catch {
    return false;
  }
}

// Draws the screen in `root`, which carries data-step: "write", "sending" or
// "sent". The controls carry data-action: "send", "close", "privacy". The text
// field is the only one. A failure is an alert on the step "write".
export function mountReport(
  root: HTMLElement,
  { request, openOutside, close, t }: ReportOptions,
): void {
  // The try that runs now. A late answer to another one counts for nothing.
  let current: symbol | null = null;

  function show(step: "write" | "sending" | "sent", ...parts: Node[]): void {
    root.dataset.step = step;
    root.replaceChildren(
      element("h1", { textContent: t("mobile.report.title") }),
      ...parts,
      button(
        "close",
        t(step === "write" ? "mobile.cancel" : "mobile.report.close"),
        () => {
          current = null;
          close();
        },
      ),
      outsideLink("privacy", t("mobile.privacy"), PRIVACY_URL, openOutside),
    );
  }

  function write(text: string, failed: boolean): void {
    const field = element("textarea", {
      maxLength: MAX_REPORT_CHARS,
      rows: 6,
      value: text,
    });
    const label = element("label", {});
    label.append(line(t("mobile.report.label")), field);
    show(
      "write",
      line(t("mobile.report.about")),
      label,
      ...(failed ? [line(t("mobile.report.notSent"), "alert")] : []),
      button("send", t("mobile.report.send"), () => {
        if (field.value.trim()) void send(field.value);
        else field.focus();
      }),
    );
  }

  async function send(text: string): Promise<void> {
    if (current) return;
    const mine = (current = Symbol());
    show("sending", line(t("mobile.report.sending"), "status"));
    // The native timeouts do not cover the name lookup or a slow body.
    const late = setTimeout(() => end(false), REPORT_TIMEOUT_MS);

    function end(sent: boolean): void {
      clearTimeout(late);
      if (current !== mine) return;
      current = null;
      if (sent) show("sent", line(t("mobile.report.sent"), "status"));
      else write(text, true);
    }

    const answer = await request({
      method: "POST",
      url: REPORT_URL,
      headers: { "Content-Type": "application/json" },
      data: { message: text },
      disableRedirects: true,
      connectTimeout: REPORT_TIMEOUT_MS,
      readTimeout: REPORT_TIMEOUT_MS,
    }).catch(() => null);
    end(answer !== null && wasSent(answer));
  }

  write("", false);
}
