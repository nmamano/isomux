// Invite + cookie-session auth. State lives in two flat files alongside the
// rest of ~/.isomux/. Both are touched under a single in-process mutex so
// invite acceptance (mark-consumed + upsert-user + create-session) cannot
// interleave with concurrent acceptances of the same token.
//
// Threat model and the security stance for each primitive are documented at
// the relevant operation. The code is in server/auth/; this file is what the
// rest of the office imports.

export {
  loadAuthState,
  setOnInviteConsumed,
  setOnSessionsChanged,
  hashOf,
  registerSocket,
  unregisterSocket,
  INVITE_TTL_MS,
  SELF_INVITE_TTL_MS,
  ADMIN_CLI_CREATED_BY,
  type RevokeResult,
  safePrefix,
} from "./auth/state.ts";
export {
  callerLive,
  revokeSessionByPrefix,
  type LogoutResult,
  logoutBySessionHash,
  evictSessionsForUserId,
  endSessionsForRestore,
  type SessionLookup,
  validateSession,
  revalidateByHash,
  isSessionHashLive,
  noteSessionDeviceByHash,
  sessionPrefixOfHash,
  listActiveSessions,
  listActiveSessionsForUserId,
  type ScopedSessionRevokeResult,
  revokeActiveSessionByPrefixForUserId,
  sessionContextFor,
  wouldRevokeLeaveOfficeUnreachable,
  wouldRevokeMemberSessionStrandOffice,
  wouldRemovingOwnerStrandOffice,
  ownerRemovalWouldStrandOffice,
  removeOwnerUnlessStranding,
  isSessionGone,
  closeUnusableSockets,
} from "./auth/sessions.ts";
export {
  type MintOptions,
  type MintResult,
  type MintErr,
  mintInvite,
  revokeInvitesForUser,
  type InvitePeek,
  peekInvite,
  inviteCreatesMember,
  revokeAddressBoundInvites,
  type ConfirmEmailResult,
  confirmEmailInvite,
  revokeInviteByPrefix,
  ownerInviteWire,
  type ExtendResult,
  extendInvite,
  type InviteRenewal,
  expiredInviteRenewal,
  inviteRenewableByPrefix,
  toInviteWire,
  listInvites,
  listOwnerInvitesForUserId,
  listInvitesForUser,
  revokeOutstandingInviteByPrefixForUser,
} from "./auth/invites.ts";
export {
  type RevokeSignInsResult,
  revokeSignIns,
  authStep,
  endLinksMadeBy,
  type EndRefused,
} from "./auth/refusal.ts";
export {
  setRoomsSnapshotProvider,
  takeOwnerClaimedInThisProcess,
  type AcceptOk,
  type AcceptErr,
  acceptInvite,
  type ClaimOk,
  type ClaimErr,
  claimOwnership,
  _testResetOwnerClaimedInThisProcess,
  type EmailCodeResult,
  acceptEmailCode,
} from "./auth/accept.ts";
export {
  connectCompanyAccount,
  acceptCompanyAccount,
  type CompanyEnds,
  companyStep,
} from "./auth/company.ts";
export {
  SHARED_COOKIE_NAME,
  SHARED_HOST_COOKIE_NAME,
  loadOfficeId,
  officeSessionCookieNames,
  isSessionCookieName,
  sessionCookieName,
  setCookieHeader,
  type SessionCookieSlot,
  clearCookieHeaders,
  type SessionCookies,
  readSessionCookies,
  readSessionCookie,
  othersOverridden,
  sessionCookieMigrationHeaders,
  emailCodeCookieName,
  officeCookieName,
} from "./auth/cookies.ts";
export {
  type TestSeedResult,
  _testMintLegacyInvite,
  _testSeedOwner,
  _testSetSessionExpiry,
  _testResetState,
} from "./auth/test-hooks.ts";

export {
  _testResetBootState,
  buildPublicOrigin,
  freezeBootState,
  isOutsideReachabilityBlocked,
  isProcessBoundLoopback,
  isProcessPreClaim,
  loopbackPort,
  setLoopbackOriginPort,
  setPublicOriginFallback,
} from "./public-origin.ts";
