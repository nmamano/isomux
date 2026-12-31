// The Caddyfiles that deploy/install.sh writes, rendered by its own functions.

import { readFileSync } from "fs";

export const INSTALL_SH = readFileSync(
  new URL("./install.sh", import.meta.url),
  "utf8",
);

// Every renderer, the shipped older ones first.
const RENDERERS = INSTALL_SH.slice(
  INSTALL_SH.indexOf("render_caddyfile_without_access_log() {"),
  INSTALL_SH.indexOf("\nconfigure_caddy() {"),
);

export const CADDY_MARKER = "# Managed by the isomux installer";

export type CaddyKind = "hosted" | "self-hosted";
export type CaddyRenderer =
  | "render_caddyfile"
  | "render_caddyfile_without_down_page"
  | "render_caddyfile_without_access_log"
  | "render_caddyfile_hosted_forward_auth"
  | "render_caddyfile_self_hosted_default_issuer";

// The two one-kind renderers take no kind.
const ONE_KIND = new Set<CaddyRenderer>([
  "render_caddyfile_hosted_forward_auth",
  "render_caddyfile_self_hosted_default_issuer",
]);

export function renderCaddyfile(
  domain: string,
  kind: CaddyKind = "self-hosted",
  renderer: CaddyRenderer = "render_caddyfile",
): string {
  const args = ONE_KIND.has(renderer) ? "" : kind;
  const proc = Bun.spawnSync([
    "bash",
    "-c",
    `set -euo pipefail
${RENDERERS}
CADDY_MARKER='${CADDY_MARKER}'
out=$(mktemp)
trap 'rm -f "$out"' EXIT
${renderer} ${args} "$out" "$1"
cat "$out"`,
    "render",
    domain,
  ]);
  if (proc.exitCode !== 0)
    throw new Error(`${renderer} ${kind}: ${proc.stderr.toString()}`);
  return proc.stdout.toString();
}

// One top-level block out of the rendered file. Nested directives are indented
// with tabs, so a site ends at the first `}` in column zero.
export function siteBlock(rendered: string, header: string): string {
  // The global block has no header - it is the bare `{` after the marker line.
  const from = rendered.indexOf(header === "" ? "\n{\n" : `\n${header} {\n`);
  if (from === -1) throw new Error(`no site block: ${header || "global"}`);
  return rendered.slice(from, rendered.indexOf("\n}\n", from) + 3);
}

// A site's error handling, "" when it has none.
export function errorBlock(site: string): string {
  return /^\thandle_errors [\s\S]*?^\t\}$/m.exec(site)?.[0] ?? "";
}
