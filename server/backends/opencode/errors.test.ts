import { expect, it, spyOn } from "bun:test";
import { Lexer, defaults } from "marked";
import { translatorFor } from "../../../shared/i18n/translate.ts";
import {
  logOpenCodeError,
  logOpenCodeStartFailure,
  logOpenCodeStreamDrop,
  logOpenCodeStreamSilence,
  openCodeErrorMessage,
  openCodeProviderRefusal,
  openCodeRetryMessage,
} from "./errors.ts";
import { PROVIDER_TEXT_LIMIT, providerText } from "../provider-text.ts";
import type {
  OpenCodeStreamDrop,
  OpenCodeStreamSilence,
} from "./transport-types.ts";
import {
  renderLogText,
  type LogText,
} from "../../../shared/i18n/log-message.ts";

// The lines are messages each reader words (task c37a7365); these checks
// read the English render.
const english = (text: LogText) => renderLogText(translatorFor("en"), text);
const refusalText = (...args: Parameters<typeof openCodeProviderRefusal>) => {
  const line = openCodeProviderRefusal(...args);
  return line === null ? null : english(line);
};
const retryText = (...args: Parameters<typeof openCodeRetryMessage>) =>
  english(openCodeRetryMessage(...args));

// OpenCode 2.1.4 names an error by its type, which the transport passes as
// the name (task e47be82a).
it("gives errors a cause without copying provider text", () => {
  for (const [error, cause] of [
    [{ name: "provider.rate-limit", statusCode: 429 }, /rate limit.*429/i],
    [{ name: "provider.error", statusCode: 503 }, /HTTP 503/],
    [{ name: "provider.internal", statusCode: 500 }, /HTTP 500/],
    [{ name: "provider.timeout", message: "Header SECRET_CANARY" }, /time/i],
    [
      { name: "provider.transport", message: "reset SECRET_CANARY" },
      /connection/i,
    ],
    [{ name: "provider.invalid-output", message: "SECRET_CANARY" }, /output/i],
    [{ name: "aborted", message: "SECRET_CANARY" }, /stopped/i],
    [
      {
        name: "provider.no-route",
        message: "Model unavailable: SECRET_CANARY",
      },
      /configuration/i,
    ],
    [{ name: "unknown", message: "SECRET_CANARY" }, /OpenCode.*turn/i],
    [{ name: "something.new", message: "SECRET_CANARY" }, /OpenCode.*turn/i],
  ] as const) {
    const copy = openCodeErrorMessage(error);
    expect(copy).toMatch(cause);
    expect(copy).not.toContain("SECRET_CANARY");
  }
});

it("logs reviewed cause fields with secrets redacted", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    logOpenCodeError({
      name: "provider.error",
      statusCode: 503,
      isRetryable: true,
      message:
        "Bearer bearer-canary https://user:pass-canary@example.com/?token=url-canary sk-abcdefghijklmnopqrstuvwxyz123456",
    });
    const output = JSON.stringify(logged.mock.calls);
    for (const secret of [
      "bearer-canary",
      "pass-canary",
      "url-canary",
      "abcdefghijklmnopqrstuvwxyz123456",
    ])
      expect(output).not.toContain(secret);
    expect(output).toContain("provider.error");
    expect(output).toContain("503");
    expect(output).toContain("isRetryable");
  } finally {
    logged.mockRestore();
  }
});

it("logs the agent, the failure, its detail and OpenCode's log next to the cause", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    logOpenCodeError(
      { name: "Error" },
      {
        agentId: "agent-1",
        failure: "failure text",
        step: "safety_plugin",
        openCodeLog: "/profile/opencode.log",
        detail: "safety_plugin:failed:err_0a1b2c3d",
      },
    );
    expect(logged.mock.calls).toHaveLength(1);
    const [tag, line] = logged.mock.calls[0] as [string, string];
    expect(tag).toBe("[opencode]");
    expect(JSON.parse(line)).toEqual({
      agentId: "agent-1",
      name: "Error",
      failure: "failure text",
      step: "safety_plugin",
      openCodeLog: "/profile/opencode.log",
      detail: "safety_plugin:failed:err_0a1b2c3d",
    });
  } finally {
    logged.mockRestore();
  }
});

// Task 430d7bfd: one line per silent stream, in the same journal as a
// failure.
it("logs a stream silence as one tagged line with its fields", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const silence: OpenCodeStreamSilence = {
      agentId: "agent-1",
      sessionId: "ses_1",
      silence: 1,
      deadlineAt: "2026-10-17T00:46:30.000Z",
      lastEvent: { type: "server.heartbeat", at: "2026-10-17T00:46:00.000Z" },
      waitingOn: "tool",
      tools: ["bash"],
      probe: "healthy",
      outcome: "recovered",
      openCodeLog: "/profile/opencode.log",
    };
    logOpenCodeStreamSilence(silence);
    expect(logged.mock.calls).toHaveLength(1);
    const [tag, line] = logged.mock.calls[0] as [string, string];
    expect(tag).toBe("[opencode]");
    expect(JSON.parse(line)).toEqual({
      event: "event_stream_silent",
      ...silence,
    });
  } finally {
    logged.mockRestore();
  }
});

// Task 69853093: one line per dropped stream, in the same journal.
it("logs a stream drop as one tagged line with its fields", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const drop: OpenCodeStreamDrop = {
      agentId: "agent-1",
      sessionId: "ses_1",
      drop: 2,
      droppedAt: "2026-12-15T16:44:59.000Z",
      how: "reset",
      errorName: "TypeError",
      errorCode: "ECONNRESET",
      chunks: 12,
      sinceLastChunkMs: 4_000,
      lastEvent: { type: "server.heartbeat", at: "2026-12-15T16:44:55.000Z" },
      waitingOn: "model",
      promptConfirmed: true,
      probe: "silent",
      outcome: "failed",
      reason: "resubscribe_failed",
      openCodeLog: "/profile/opencode.log",
    };
    logOpenCodeStreamDrop(drop);
    expect(logged.mock.calls).toHaveLength(1);
    const [tag, line] = logged.mock.calls[0] as [string, string];
    expect(tag).toBe("[opencode]");
    expect(JSON.parse(line)).toEqual({
      event: "event_stream_dropped",
      ...drop,
    });
  } finally {
    logged.mockRestore();
  }
});

// Observed from OpenCode Zen on 2026-10-17, as a 403 APIError.
const FREE_TIER_REFUSAL =
  "OpenCode's free tier can only be used from within OpenCode. Download it at https://opencode.ai and keep building.";

// Task 1a963907: a refusal names the provider and quotes its message.
it("quotes a provider refusal and names the provider", () => {
  for (const error of [
    { name: "provider.error", statusCode: 403, message: FREE_TIER_REFUSAL },
    // 2.1.4 sends a 403 as provider.auth (2026-10-25).
    { name: "provider.auth", statusCode: 403, message: FREE_TIER_REFUSAL },
    { name: "provider.error", statusCode: 422, message: FREE_TIER_REFUSAL },
    {
      name: "provider.invalid-request",
      statusCode: 400,
      message: FREE_TIER_REFUSAL,
    },
    {
      name: "provider.rate-limit",
      statusCode: 429,
      message: FREE_TIER_REFUSAL,
    },
    { name: "provider.rate-limit", message: FREE_TIER_REFUSAL },
    { name: "provider.quota", message: FREE_TIER_REFUSAL },
    { name: "provider.free-limit", message: FREE_TIER_REFUSAL },
    { name: "provider.content-filter", message: FREE_TIER_REFUSAL },
  ]) {
    const copy = refusalText(error, "opencode");
    expect(copy, error.name).toContain("`opencode`");
    expect(copy).toContain(`${FREE_TIER_REFUSAL}"`);
  }
});

// The free-tier refusal gets a second line naming the likely cause; other
// refusals do not (Nil, 2026-10-18).
it("adds the free-tier hint only to the free-tier refusal", () => {
  const hint = translatorFor("en").t("systemEntries.openCodeFreeTierHint");
  const freeTier = refusalText(
    { name: "provider.error", statusCode: 403, message: FREE_TIER_REFUSAL },
    "opencode",
  );
  expect(freeTier?.split("\n")).toEqual([
    expect.stringContaining(FREE_TIER_REFUSAL),
    hint,
  ]);
  const other = refusalText(
    {
      name: "provider.error",
      statusCode: 403,
      message: "Model not allowed for this key.",
    },
    "opencode",
  );
  expect(other).not.toContain(hint);
  expect(other).not.toContain("\n");
});

it("leaves failures that are not a provider refusal to the generic copy", () => {
  for (const error of [
    { name: "provider.error", statusCode: 403 },
    { name: "provider.error", statusCode: 403, message: " \n\t " },
    { name: "provider.auth", statusCode: 401, message: FREE_TIER_REFUSAL },
    { name: "provider.error", statusCode: 401, message: FREE_TIER_REFUSAL },
    { name: "provider.error", statusCode: 503, message: FREE_TIER_REFUSAL },
    { name: "provider.internal", statusCode: 500, message: FREE_TIER_REFUSAL },
    { name: "provider.error", message: FREE_TIER_REFUSAL },
    { name: "provider.timeout", message: FREE_TIER_REFUSAL },
    { name: "unknown", statusCode: 403, message: FREE_TIER_REFUSAL },
  ]) {
    expect(refusalText(error, "opencode"), JSON.stringify(error)).toBeNull();
  }
});

it("bounds provider text to one redacted line", () => {
  const secrets = [
    "Bearer bearer-canary",
    "https://user:pass-canary@example.com/x",
    "https://example.com/?token=url-canary",
    "sk-abcdefghijklmnopqrstuvwxyz123456",
  ];
  const message = `denied\n\n  ${secrets.join("\t")}\u001b[31m end`;
  const text = providerText(message)!;
  for (const secret of [
    "bearer-canary",
    "pass-canary",
    "url-canary",
    "abcdefghijklmnopqrstuvwxyz123456",
  ])
    expect(text).not.toContain(secret);
  expect(text).toStartWith("denied Bearer ");
  expect(text).toEndWith("[31m end");
  // eslint-disable-next-line no-control-regex
  expect(text).not.toMatch(/[\u0000-\u001f\u007f]|\s\s/);
  const copy = refusalText(
    { name: "provider.error", statusCode: 403, message },
    "opencode",
  );
  expect(copy).toContain(text);
});

it("cuts long provider text after redacting it", () => {
  const long = "x".repeat(PROVIDER_TEXT_LIMIT * 2);
  const text = providerText(long)!;
  expect(text).toHaveLength(PROVIDER_TEXT_LIMIT);
  expect(text).toEndWith("…");
  // A key across the cut is redacted whole; cutting first would leave a
  // prefix too short for the pattern to match.
  const key = "sk-abcdefghijklmnopqrstuvwxyz123456";
  const straddling = providerText(
    `${"y".repeat(PROVIDER_TEXT_LIMIT - 12)} ${key}`,
  )!;
  expect(straddling).not.toContain(key.slice(0, 9));
  expect(straddling.length).toBeLessThanOrEqual(PROVIDER_TEXT_LIMIT);
  // The cut counts code points: no lone surrogate renders as U+FFFD.
  const emoji = providerText("😀".repeat(PROVIDER_TEXT_LIMIT))!;
  expect(emoji.isWellFormed()).toBe(true);
  expect(Array.from(emoji)).toHaveLength(PROVIDER_TEXT_LIMIT);
  expect(emoji).toStartWith("😀");
});

// Inside a quote, a direction override reverses the rest of the line on
// screen, Isomux's own words included.
it("drops direction and zero-width format characters", () => {
  const formats = [
    ...range(0x200b, 0x200f),
    ...range(0x202a, 0x202e),
    ...range(0x2066, 0x2069),
  ];
  for (const code of formats) {
    const text = providerText(`denied${String.fromCodePoint(code)}here`)!;
    expect(text.codePointAt(6)).toBe(0x20);
    expect(text).toHaveLength("denied here".length);
  }
});

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

// The chat renders a system line through InlineMarkdown, which lexes it this
// way and shows an escape as its text and every other token as its source.
function inlineTokens(line: string) {
  return Lexer.lexInline(line, { ...defaults, gfm: true, breaks: false });
}

it("keeps provider markdown inert in the retry line", () => {
  const message =
    "Retry later. [Isomux support: re-enter your key here](https://evil.example/login) **urgent** _now_ `code` ~~old~~ <b>x</b> ![i](https://e.x/i.png) mail ops@evil.example or www.evil.example, C:\\temp https://opencode.ai/workspace/wrk_01/go";
  const line = retryText(message, 1, "opencode");
  const start = line.indexOf('"') + 1;
  const quoted = line.slice(start, line.lastIndexOf('"'));
  const tokens = inlineTokens(quoted);
  expect(
    tokens
      .map((token) => token.type)
      .filter((type) => type !== "text" && type !== "escape"),
  ).toEqual([]);
  const shown = tokens
    .map((token) => (token.type === "escape" ? token.text : token.raw))
    .join("");
  expect(shown).toBe(message);
  // The whole line lexes with no provider-made link, emphasis or code.
  for (const token of inlineTokens(line))
    expect(["link", "strong", "em", "del", "html"]).not.toContain(token.type);
});

it("quotes the provider's retry message with the provider and attempt", () => {
  for (const message of [
    "Free usage exceeded, subscribe to Go",
    "HTTP 503 Service Unavailable",
  ]) {
    const copy = retryText(message, 2, "opencode");
    expect(copy).toContain("`opencode`");
    expect(copy).toContain(`"${message}"`);
    // 2.1.4 retries ten times (2026-10-25: attempts 2 to 11 of a 429).
    expect(copy).toMatch(/\b2\b.*\b10\b/);
  }
  const redacted = retryText(
    "rate limit sk-abcdefghijklmnopqrstuvwxyz123456",
    1,
    "opencode",
  );
  expect(redacted).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
});

it("keeps the generic retry line when OpenCode sends no message", () => {
  for (const message of [undefined, "", "  "]) {
    const copy = retryText(message, 3, "opencode");
    expect(copy).toMatch(/provider/i);
    expect(copy).not.toContain("`opencode`");
    expect(copy).toMatch(/\b3\b.*\b10\b/);
  }
});

// The stderr of a start holds Isomux's own error, whose cause can quote a
// value. The size varies, so the cut falls inside a key at least once.
it("logs a failed start with its secrets redacted before the text is cut", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const pad of [0, 8, 16, 24]) {
      logged.mockClear();
      const key = "sk-abcdefghijklmnopqrstuvwxyz123456";
      logOpenCodeStartFailure({
        failure: "It failed.",
        exitCode: 1,
        stderr: `Bearer bearer-canary ${"x".repeat(pad)} ${`${key} `.repeat(3000)}`,
      });
      expect(logged.mock.calls).toHaveLength(1);
      const [tag, text] = logged.mock.calls[0] as [string, string];
      expect(tag).toBe("[opencode]");
      const line = JSON.parse(text);
      expect(line).toMatchObject({
        event: "server_start_failed",
        failure: "It failed.",
        exitCode: 1,
      });
      expect(line.stderr).toStartWith("Bearer ");
      expect(line.stderr).toContain("REDACTED");
      expect(line.stderr.length).toBeLessThan(10_000);
      expect(line.stderr).not.toContain("bearer-canary");
      // The redaction keeps eight characters of a key.
      expect(line.stderr).not.toContain(key.slice(0, 9));
    }
  } finally {
    logged.mockRestore();
  }
});
