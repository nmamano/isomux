// The one text a page shows for a caught error (task c7fadbcf): the server's
// words when the office answered, the catalog's when it did not, and never
// what the browser or the HTTP status line says.
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { ApiError, NoConnectionError } from "./api.ts";
import { errorText } from "./error-text.ts";
import { sendFailureText } from "./send-failure.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";

let logged: unknown[] = [];
let quiet: ReturnType<typeof spyOn> | null = null;
beforeEach(() => {
  logged = [];
  quiet = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(...args);
  });
});
afterEach(() => quiet?.mockRestore());

const FALLBACK = "PAGE WORDS";

it("keeps the server's words, with and without the page's own", () => {
  const { t } = translatorFor("en");
  const closed = new ApiError(409, "ask_closed", "Ana answered first.");
  expect(errorText(t, closed)).toBe("Ana answered first.");
  expect(errorText(t, closed, FALLBACK)).toBe("Ana answered first.");
  const lock = new ApiError(409, "enterprise_secret_needed", "SERVER WORDS");
  expect(errorText(t, lock, FALLBACK)).toBe(sendFailureText(t, lock));
});

it("says in each language that the office gave no answer, also on a page with its own words", () => {
  const lines = SUPPORTED_LANGUAGES.map(({ code }) => {
    const { t } = translatorFor(code);
    const err = new NoConnectionError(new TypeError("Load failed"));
    const text = errorText(t, err);
    expect([code, text]).toEqual([code, t("common.noConnection")]);
    expect([code, errorText(t, err, FALLBACK)]).toEqual([code, text]);
    return text;
  });
  expect(new Set(lines).size).toBe(lines.length);
});

it("shows no raw words of any other error, and logs that error", () => {
  const { t } = translatorFor("es");
  const cases: [string, unknown][] = [
    ["a browser's error", new TypeError("Load failed")],
    ["a bug", new Error("x is undefined")],
    ["not an Error", "Load failed"],
    // An answer with no envelope: its message is the HTTP status line's.
    ["a bare 500", new ApiError(500, "http_500", "Internal Server Error")],
    ["a bare 413", new ApiError(413, "http_413", "Payload Too Large")],
    ["an answer with no words", new ApiError(500, "upload_failed", "")],
  ];
  for (const [label, err] of cases) {
    expect([label, errorText(t, err)]).toEqual([
      label,
      t("common.unexpectedError"),
    ]);
    expect([label, errorText(t, err, FALLBACK)]).toEqual([label, FALLBACK]);
  }
  // The raw error is for the console, where a report can quote it.
  expect(logged).toContain(cases[0][1]);
  expect(logged).toContain(cases[1][1]);
});
