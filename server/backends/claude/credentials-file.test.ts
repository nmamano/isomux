// The state of a Claude sign-in as its .credentials.json tells it (task
// e37cfbbf). The shapes are the ones Claude Code 2.1.354 writes.

import { expect, it } from "bun:test";
import {
  parseClaudeCredentials,
  type ClaudeSignInReading,
} from "./credentials-file.ts";

const END = 1_800_000_000_000;
const file = (claudeAiOauth?: unknown) =>
  JSON.stringify({ mcpOAuth: { server: { accessToken: "m" } }, claudeAiOauth });

it("reads live, ended and signed out, and learns nothing from a text that is not JSON", () => {
  const cases: [string, string | null, ClaudeSignInReading][] = [
    ["no file", null, { kind: "signed_out" }],
    ["only MCP sign-ins", file(), { kind: "signed_out" }],
    ["a null sign-in", file(null), { kind: "signed_out" }],
    ["a JSON value that is no object", "null", { kind: "signed_out" }],
    [
      "tokens and a date",
      file({ accessToken: "a", refreshToken: "r", refreshTokenExpiresAt: END }),
      { kind: "live", endsAt: END },
    ],
    [
      "tokens and no date",
      file({ accessToken: "a", refreshToken: "r" }),
      { kind: "live", endsAt: null },
    ],
    [
      "a date that is no number",
      file({ accessToken: "a", refreshTokenExpiresAt: "soon" }),
      { kind: "live", endsAt: null },
    ],
    [
      "an access token alone",
      file({ accessToken: "a", refreshToken: "" }),
      { kind: "live", endsAt: null },
    ],
    [
      "a refresh token alone",
      file({ accessToken: "", refreshToken: "r" }),
      { kind: "live", endsAt: null },
    ],
    [
      "the time limit",
      file({
        accessToken: "",
        refreshToken: "",
        expiresAt: 0,
        refreshTokenExpiresAt: END,
        loginEnded: "time_limit",
      }),
      { kind: "ended", endsAt: END },
    ],
    // Other refusals empty the tokens too: signed out, never "ended".
    [
      "empty tokens and no reason",
      file({ accessToken: "", refreshToken: "", refreshTokenExpiresAt: END }),
      { kind: "signed_out" },
    ],
    [
      "empty tokens and another reason",
      file({ accessToken: "", refreshToken: "", loginEnded: "revoked" }),
      { kind: "signed_out" },
    ],
    // Tokens win over a reason left from the last sign-in.
    [
      "tokens and an old reason",
      file({ accessToken: "a", refreshToken: "r", loginEnded: "time_limit" }),
      { kind: "live", endsAt: null },
    ],
    ["half a file", '{"claudeAiOauth":{"acc', { kind: "unknown" }],
    ["an empty file", "", { kind: "unknown" }],
  ];
  expect(
    cases.map(([name, text]) => [name, text, parseClaudeCredentials(text)]),
  ).toEqual(cases);
});
