import { type RouteDef, defineRoute, pub } from "../route-def.ts";

// Public login / static surface (NOT /api). Represented here as bypass metadata
// so the "no public route carries a guard" invariant is testable over one
// table. These stay bespoke origin-checked handlers in production (the
// cookie-minting browser surface); they never reach runAuthorize().
export const PUBLIC_ROUTES: readonly RouteDef[] = [
  // Browser-only first-frame authentication; never passed to office auth.
  defineRoute({
    opId: "browser.socket",
    method: "GET",
    path: "/browser-extension/ws",
    auth: pub,
    emits: [],
  }),
  // Companion-only first-frame authentication; never passed to office auth.
  defineRoute({
    opId: "computer.socket",
    method: "GET",
    path: "/computer-companion/ws",
    auth: pub,
    emits: [],
  }),
  // The companion's update download: a paired computer's credential is the
  // only gate (internal-docs/computer-use.md).
  defineRoute({
    opId: "computer.update",
    method: "GET",
    path: "/computer-companion/companion",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.loginPage",
    method: "GET",
    path: "/",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.setupPage",
    method: "GET",
    path: "/setup",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.claim",
    method: "POST",
    path: "/auth/claim",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.invitePage",
    method: "GET",
    path: "/i/:token",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.accept",
    method: "POST",
    path: "/auth/accept",
    auth: pub,
    emits: [],
  }),
  // The expired-link page's button: asks the owner to re-enable the link
  // (task 1492af52). Never signs anyone in.
  defineRoute({
    opId: "auth.inviteRenewal",
    audit: {
      owner: "none",
      reason: "Opens an owner ask; the owner's extend is the audited change.",
    },
    method: "POST",
    path: "/auth/invite-renewal",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.logout",
    method: "POST",
    path: "/auth/logout",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "auth.loginBg",
    method: "GET",
    path: "/auth/login-bg.png",
    auth: pub,
    emits: [],
  }),
  // Unauthenticated readiness probe (release-channel slice C1). Answered 200
  // once the listener is up - which the boot sequence only reaches after the
  // startup migrations (startServer: bootPrelude + migrateOwnersToRuleBased-
  // Access run before buildServer binds). Minimal body, no deployment state;
  // rate-limited for non-loopback callers (server/ready-limiter.ts).
  defineRoute({
    opId: "system.readyz",
    method: "GET",
    path: "/readyz",
    auth: pub,
    emits: [],
  }),
  // The public office card (server/office-card.ts): another office reads it
  // before it adds this one as a floor. Answered before the auth wall, with
  // the office name only; rate-limited like /readyz.
  defineRoute({
    opId: "system.officeCard",
    method: "GET",
    path: "/.well-known/isomux-office",
    auth: pub,
    emits: [],
  }),
  // The move routes the new box calls (task 78733adf;
  // server/office-move-routes.ts). The move session, or the code at the
  // redeem, is the only gate; the front door answers them before the auth
  // wall, rate-limited like /readyz.
  defineRoute({
    opId: "move.redeem",
    audit: {
      owner: "none",
      reason:
        "The move routes write their own rows (office.pairMove, office.lockForMove).",
    },
    method: "POST",
    path: "/api/move/redeem",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "move.startPreflight",
    audit: {
      owner: "none",
      reason:
        "The move routes write their own rows (office.pairMove, office.lockForMove).",
    },
    method: "POST",
    path: "/api/move/preflight",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "move.preflightStatus",
    method: "GET",
    path: "/api/move/preflight/:id",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "move.lock",
    audit: {
      owner: "none",
      reason:
        "The move routes write their own rows (office.pairMove, office.lockForMove).",
    },
    method: "POST",
    path: "/api/move/lock",
    auth: pub,
    emits: [],
  }),
  defineRoute({
    opId: "move.status",
    method: "GET",
    path: "/api/move/status",
    auth: pub,
    emits: [],
  }),
  // The public webhook delivery route (internal-docs/webhooks-design.md
  // section 1). The signature over the raw body is the only gate; buildServer
  // answers it before the auth wall, on the office host only.
  defineRoute({
    opId: "hooks.deliver",
    method: "POST",
    path: "/hooks/:id",
    auth: pub,
    emits: [],
  }),
];
