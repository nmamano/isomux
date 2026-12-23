// A member's paired browsers and computers.

import { selectedTargets } from "../audit.ts";
import type { BrowserSetAccessReq } from "../../../shared/browser-extension-protocol.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  member,
  type NoContent,
} from "../route-def.ts";

export const DEVICE_ROUTES: readonly RouteDef[] = [
  defineRoute({
    opId: "browser.download",
    tokenArea: { area: "agents", level: "read" },
    method: "GET",
    path: "/api/me/browser/extension.zip",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "browser.get",
    tokenArea: { area: "agents", level: "read" },
    method: "GET",
    path: "/api/me/browser",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "browser.pair",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/browser/pair",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "browser.revoke",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/me/browser",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "browser.revokeOne",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/me/browser/browsers/:id",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "browser.reload",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/browser/browsers/:id/reload",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),

  // The member's access setting of one of their browsers (task 09e2ea81),
  // set by the extension: the Apply of a browser-access ask card, which
  // dispatches it as the member. user:self in user scope, a member's browser
  // session only: no agent, app, cron run or API token sets it, and no page
  // calls it. The extension sets it only while its access equals `from`
  // (409 access_changed).
  defineRoute<BrowserSetAccessReq, NoContent>({
    opId: "browser.setAccess",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/browser/browsers/:id/access",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),

  // Computer use (internal-docs/computer-use.md): the member's paired
  // computers, a pairing key, unpair one, and the companion download. Like the
  // browser routes above, an agent reaches them for its manager
  // (device:manage).
  defineRoute({
    opId: "computer.download",
    tokenArea: { area: "agents", level: "read" },
    method: "GET",
    path: "/api/me/computer/companion.exe",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "computer.downloadMac",
    tokenArea: { area: "agents", level: "read" },
    method: "GET",
    path: "/api/me/computer/companion-mac.zip",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "computer.get",
    tokenArea: { area: "agents", level: "read" },
    method: "GET",
    path: "/api/me/computer",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "computer.pair",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/computer/pair",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
  defineRoute({
    opId: "computer.revokeOne",
    tokenArea: { area: "agents", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/me/computer/computers/:id",
    auth: cap("device:manage", "authenticated"),
    emits: [],
  }),
];
