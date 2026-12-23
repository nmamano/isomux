// A Claude .credentials.json with a sign-in in it, as Claude Code writes one.
// A file with no tokens counts as signed out (backends/claude/credentials-file.ts).
export const CLAUDE_SIGNED_IN = JSON.stringify({
  claudeAiOauth: {
    accessToken: "test-access",
    refreshToken: "test-refresh",
    expiresAt: 4102444800000,
  },
});
