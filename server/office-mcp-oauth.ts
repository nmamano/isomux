// The token refreshes of OAuth MCP servers (mcp-oauth.ts) in the office that
// runs: a pass at the boot (the access tokens are in memory only), one a
// minute for tokens near their expiry, and the stop.

import { noteLoopActivity } from "./event-loop-stall.ts";
import type { McpOAuth } from "./mcp-oauth.ts";
import { runAtServerStop } from "./server-stop.ts";

const MCP_OAUTH_TICK_MS = 60_000;
// How long a stop of the office waits for the answers of sent refreshes.
const MCP_OAUTH_STOP_WAIT_MS = 5_000;

let running: {
  oauth: McpOAuth;
  timer: ReturnType<typeof setInterval>;
} | null = null;

// `passed` runs after each pass.
export function startMcpOAuthRefresh(
  oauth: McpOAuth,
  passed: () => void,
): void {
  endMcpOAuthRefresh();
  // A backstop: the refresher catches its own failures.
  const refresh = () => {
    noteLoopActivity("timer", "mcp-oauth-refresh");
    void oauth
      .refreshDue()
      .catch(() => {
        console.error("[mcp] an OAuth refresh pass failed");
      })
      .then(passed);
  };
  refresh();
  running = { oauth, timer: setInterval(refresh, MCP_OAUTH_TICK_MS) };
}

export function endMcpOAuthRefresh(): void {
  if (running) clearInterval(running.timer);
  running = null;
}

runAtServerStop(async () => {
  const oauth = running?.oauth;
  endMcpOAuthRefresh();
  if (!oauth) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    oauth.stopRefreshes(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, MCP_OAUTH_STOP_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
});
