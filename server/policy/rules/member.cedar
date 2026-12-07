// Who revokes a sign-in link or a session, and who changes a member's role
// or access (task 00d83732 slice 22, rows 7 and 8 of
// internal-docs/policy-core-design.md). Facts: server/policy/members.ts.
// The step asks that name the member for the same change (step.name,
// rules/step.cedar, and the officeOwner guard of users.setAccess) agree with
// these answers.

// member.change, four uses:
// - "invite-revoke" (the inviteOwnerOrSelf precondition of invites.revoke)
//   and "session-revoke" (sessionOwnerOrSelf, sessions.revoke): an office
//   owner, or the caller's own link or session (own). An agent whose member
//   is an office owner passes too: no userScope term.
// - "role" and "access" (users.update, a role change and a pack or room
//   grant change): only an office owner in their own browser session
//   (userScope).
@id("member-change")
permit (principal is MemberActor, action == Action::"member.change", resource is MemberTarget)
when {
  if ["invite-revoke", "session-revoke"].contains(resource.use)
  then principal.isOfficeOwner || resource.own
  else principal.userScope && principal.isOfficeOwner
};

// Facts no caller can have: a bug in the loader, never a refusal. own is
// read only on a revoke use and only below office owner.
@id("member-facts-invalid")
forbid (principal is MemberActor, action == Action::"member.change", resource is MemberTarget)
unless {
  ["invite-revoke", "session-revoke", "role", "access"].contains(resource.use) &&
  (!resource.own ||
   (["invite-revoke", "session-revoke"].contains(resource.use) &&
    !principal.isOfficeOwner))
};
