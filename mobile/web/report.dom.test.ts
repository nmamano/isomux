// "Report" (mobile/web/report.ts, task fc77b54c) with a fake phone around it:
// only the text goes out, the screen says "sent" only when it was, and no
// failure loses what the person wrote.

import { afterEach, describe, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../../ui/test-support/dom.ts";
import { APP_REPORT_LIMITS } from "../../api/app-report.ts";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import type { HttpResult } from "./native.ts";
import type { ReportRequest } from "./report.ts";

setUpDomTestFile();
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { mountReport, REPORT_TIMEOUT_MS } = await import("./report.ts");
const { PRIVACY_URL } = await import("./consent.ts");

const MAILBOX = "llc@isomux.com";
const TEXT = "An agent wrote something bad.\nTwice.";

const answer = (status: number, data: unknown): HttpResult => ({
  status,
  headers: { "content-type": "application/json" },
  data,
});
const OK = answer(200, { ok: true });

afterEach(() => {
  jest.useRealTimers();
  document.body.replaceChildren();
});

// Lets every promise that is ready run, also under fake timers.
async function settled(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function start(language: (typeof SUPPORTED_LANGUAGES)[number]["code"] = "en") {
  const requests: {
    asked: ReportRequest;
    resolve(value: HttpResult): void;
    reject(reason: Error): void;
  }[] = [];
  const outside: string[] = [];
  let closed = 0;
  const root = document.createElement("div");
  document.body.append(root);
  mountReport(root, {
    request(asked) {
      const { promise, resolve, reject } = Promise.withResolvers<HttpResult>();
      requests.push({ asked, resolve, reject });
      return promise;
    },
    openOutside: (url) => void outside.push(url),
    close: () => void closed++,
    t: translatorFor(language).t,
  });
  const find = (action: string) =>
    root.querySelector<HTMLElement>(`[data-action="${action}"]`);
  const screen = {
    root,
    requests,
    outside,
    closed: () => closed,
    find,
    step: () => root.dataset.step,
    field: () => root.querySelector("textarea"),
    alert: () => root.querySelector('[role="alert"]')?.textContent ?? null,
    // Returns true when the page may not follow a link itself.
    press(action: string): boolean {
      const control = find(action);
      if (!control) throw new Error(`no "${action}" at ${root.dataset.step}`);
      return !control.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    },
    write(text: string) {
      const field = screen.field()!;
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    },
    send(text: string) {
      screen.write(text);
      screen.press("send");
    },
    async end(result: HttpResult | Error, index = requests.length - 1) {
      const request = requests[index]!;
      if (result instanceof Error) request.reject(result);
      else request.resolve(result);
      await settled();
    },
  };
  return screen;
}

for (const [name, sent] of [
  ["the parsed answer", OK],
  ["the answer as a string", answer(200, '{"ok":true}')],
] as const)
  it(`sends the text and nothing else, and takes ${name}`, async () => {
    const app = start();
    expect(app.step()).toBe("write");
    app.send(TEXT);
    expect(app.step()).toBe("sending");
    expect(app.requests).toHaveLength(1);
    const { asked } = app.requests[0]!;
    expect(asked).toMatchObject({
      method: "POST",
      url: "https://isomux.com/api/app-report",
      disableRedirects: true,
    });
    expect(asked.data).toEqual({ message: TEXT });
    // No header tells more about the person or the office.
    const headers = new Headers(asked.headers);
    expect(headers.get("content-type")).toBe("application/json");
    headers.delete("content-type");
    headers.delete("accept");
    expect([...headers.keys()]).toEqual([]);

    await app.end(sent);
    expect(app.step()).toBe("sent");
    expect(app.alert()).toBeNull();
    app.press("close");
    expect(app.closed()).toBe(1);
  });

it("sends once, however often the person presses", () => {
  const app = start();
  app.write(TEXT);
  const button = app.find("send")!;
  button.click();
  button.click();
  app.find("send")?.click();
  expect(app.requests).toHaveLength(1);
});

it("sends no blank text", () => {
  const app = start();
  for (const text of ["", " \n\t "]) {
    app.send(text);
    expect([app.step(), app.requests.length]).toEqual(["write", 0]);
  }
  app.send(TEXT);
  expect(app.requests).toHaveLength(1);
});

it("lets nobody write more than the server takes", () => {
  expect(start().field()!.maxLength).toBe(APP_REPORT_LIMITS.maxMessageChars);
});

describe("a report that did not go out keeps the text and names the mailbox", () => {
  for (const [name, result] of [
    ["over the limit", answer(429, { error: { code: "rate_limit_exceeded" } })],
    ["a failed mail", answer(502, { error: { code: "send_failed" } })],
    ["another status with a yes", answer(201, { ok: true })],
    ["a redirect", answer(302, "")],
    ["a page of somebody else", answer(200, "<html>Sign in</html>")],
    ["a no", answer(200, { ok: false })],
    ["a yes that is not true", answer(200, { ok: "true" })],
    ["an empty answer", answer(200, null)],
    ["no connection", new Error("offline")],
  ] satisfies [string, HttpResult | Error][])
    it(name, async () => {
      const app = start();
      app.send(TEXT);
      await app.end(result);
      expect(app.step()).toBe("write");
      expect(app.field()!.value).toBe(TEXT);
      expect(app.alert()).toContain(MAILBOX);

      // The next try is a new one.
      app.press("send");
      expect(app.alert()).toBeNull();
      await app.end(OK);
      expect(app.requests.map((request) => request.asked.data)).toEqual([
        { message: TEXT },
        { message: TEXT },
      ]);
      expect(app.step()).toBe("sent");
    });

  it("in every language", async () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      const app = start(code);
      app.send(TEXT);
      await app.end(new Error("offline"));
      expect([code, app.alert()?.includes(MAILBOX)]).toEqual([code, true]);
    }
  });

  // The native timeouts do not cover the name lookup or a slow body.
  it("no answer in time, and a late one counts for nothing", async () => {
    jest.useFakeTimers();
    const app = start();
    app.send(TEXT);
    jest.advanceTimersByTime(REPORT_TIMEOUT_MS - 1);
    await settled();
    expect(app.step()).toBe("sending");
    jest.advanceTimersByTime(1);
    await settled();
    expect([app.step(), app.field()?.value]).toEqual(["write", TEXT]);
    expect(app.alert()).toContain(MAILBOX);

    // The first answer comes while the second try runs.
    app.send("Another text");
    await app.end(OK, 0);
    expect(app.step()).toBe("sending");
    await app.end(answer(502, null), 1);
    expect([app.step(), app.field()?.value]).toEqual(["write", "Another text"]);
  });
});

it("leaves the page alone after Close", async () => {
  jest.useFakeTimers();
  for (const end of [OK, new Error("offline"), "no answer"] as const) {
    const app = start();
    app.send(TEXT);
    app.press("close");
    expect(app.closed()).toBe(1);
    // The next screen is in its place.
    app.root.dataset.step = "type";
    app.root.replaceChildren("the next screen");
    if (end === "no answer") {
      jest.advanceTimersByTime(REPORT_TIMEOUT_MS + 1);
      await settled();
    } else await app.end(end);
    expect([app.step(), app.root.textContent]).toEqual([
      "type",
      "the next screen",
    ]);
    expect(app.closed()).toBe(1);
  }
});

it("opens the privacy page at every step and changes nothing", async () => {
  const app = start();
  const look = () => {
    const before = app.root.innerHTML;
    const field = app.field();
    expect(app.press("privacy")).toBe(true);
    expect(app.root.innerHTML).toBe(before);
    expect(app.field()).toBe(field);
    expect(app.outside.splice(0)).toEqual([PRIVACY_URL]);
  };
  app.write(TEXT);
  look();
  expect(app.field()!.value).toBe(TEXT);
  app.press("send");
  look();
  await app.end(OK);
  expect(app.step()).toBe("sent");
  look();
});
