// Who answers an ask (task 00d83732 slice 18, row 18 of
// internal-docs/policy-core-design.md). Facts: server/policy/asks.ts; the
// room answers are the ask audience's (askAudienceFor: a room-limited token
// sees only its rooms and has no owner reach), facts. They decide alone, in
// place of the TS rules (frozen in server/test-support/asks-frozen.ts).

// ask.see (askVisibleTo): with a user; an ask with no agent only to its
// member; otherwise only in the agent's room as the viewer sees it, and
// then an office request to an office owner (only the named one when one
// is named), a room ask to whoever does not hide the room, and else to a
// member it is for: a personal request with an owner only to the owner, an
// office owner, or the member it names when it is a secret or a variable
// and its owner still manages the agent. use "sudo" (sudo-requests.ts
// answerable) adds the audience's owner answer and the owner role.
@id("ask-see")
permit (principal is AskViewer, action == Action::"ask.see", resource is AskItem)
when {
  principal.hasUser &&
  (if !resource.hasAgent
   then principal.isRequestMember
   else
     resource.roomKnown && resource.canSeeRoom &&
     (if resource.scope == "office"
      then principal.isOfficeOwner &&
           (!resource.answerUserSet || resource.answerIsViewer)
      else
        if resource.roomAsk
        then !resource.roomHidden
        else
          principal.isAskMember &&
          (!resource.ownerSet || principal.isSecretOwner ||
           principal.isOfficeOwner ||
           ((resource.kind == "secret" || resource.kind == "variable") &&
            principal.isRequestMember && resource.ownerManagesAgent)))) &&
  (resource.use == "see" || (principal.isOfficeOwner && principal.roleOwner))
};
// ask.ownerView (askShownToOwnerAsOther), asked only when ask.see said no:
// an office owner sees another member's ask that is no value, sudo or room
// ask, in the agent's room as they see it, or an app's page with no agent.
@id("ask-owner-view")
permit (principal is AskViewer, action == Action::"ask.ownerView", resource is AskItem)
when {
  principal.hasUser && principal.isOfficeOwner && resource.kind == "none" &&
  !resource.sudoAsk && !resource.roomAsk &&
  (if resource.hasAgent
   then resource.roomKnown && resource.canSeeRoom
   else resource.isApp)
};

// ask.name (sudo-requests.ts and secret-requests.ts open): an agent below
// Standard opens no sudo request; a sudo request names an office owner; a
// secret request names nobody (every owner answers), the value's owner, an
// office owner, or any member for a personal secret or variable owned by
// the manager.
@id("ask-name")
permit (principal is AskOpener, action == Action::"ask.name", resource is AskNominee)
when {
  if resource.use == "sudoOpener"
  then !principal.limited
  else
    if resource.use == "sudo"
    then resource.isOfficeOwner
    else
      !resource.answerSet || resource.answerIsOwner || resource.forManager ||
      resource.isOfficeOwner
};

// ask.answer (secret-requests.ts): a person with a user; the pass-on card
// only by its owner, a copy of a member's value never into their own scope.
@id("ask-answer")
permit (principal is AskAnswerer, action == Action::"ask.answer", resource is AskValue)
when {
  principal.hasUser && principal.human &&
  (if resource.use == "passOn"
   then resource.isRequestOwner
   else !resource.isScopeUser)
};

// Facts no viewer or ask can have: a bug in the loader, never a refusal. A
// state the loader does not read (lookup economy) is false and the permit
// decides it.
@id("ask-facts-invalid")
forbid (
  principal is AskViewer,
  action in [Action::"ask.see", Action::"ask.ownerView"],
  resource is AskItem
)
unless {
  ["see", "sudo"].contains(resource.use) &&
  ["none", "personal", "office"].contains(resource.scope) &&
  ["none", "secret", "variable", "mcp-server", "discord-bot", "pass-on",
   "other"].contains(resource.kind) &&
  (resource.use == "sudo" || !principal.roleOwner) &&
  (principal.hasUser ||
   (!principal.isOfficeOwner && !principal.roleOwner &&
    !principal.isAskMember && !principal.isRequestMember &&
    !principal.isSecretOwner && !resource.answerIsViewer &&
    !resource.roomKnown)) &&
  (!resource.ownerSet || resource.kind != "none") &&
  (resource.scope == "none" || resource.kind != "none") &&
  (!resource.answerUserSet || resource.kind != "none") &&
  (!resource.answerIsViewer || resource.answerUserSet) &&
  (!principal.isSecretOwner || resource.ownerSet) &&
  (!resource.roomKnown || resource.hasAgent) &&
  (!resource.canSeeRoom || resource.roomKnown) &&
  (!resource.roomHidden || (resource.canSeeRoom && resource.roomAsk)) &&
  (!principal.isAskMember || resource.canSeeRoom) &&
  (!resource.ownerManagesAgent ||
   (resource.ownerSet && principal.isAskMember)) &&
  (!resource.isApp || !resource.hasAgent)
};

// Facts no opener or named answerer can have: each use reads only its own
// facts.
@id("name-facts-invalid")
forbid (principal is AskOpener, action == Action::"ask.name", resource is AskNominee)
unless {
  ["sudoOpener", "sudo", "secret"].contains(resource.use) &&
  (resource.use == "sudoOpener" || !principal.limited) &&
  (resource.use == "secret" ||
   (!resource.answerSet && !resource.answerIsOwner && !resource.forManager)) &&
  (resource.use != "sudoOpener" || !resource.isOfficeOwner) &&
  (!resource.answerIsOwner || resource.answerSet) &&
  (resource.use != "secret" || !resource.isOfficeOwner || resource.answerSet)
};

// Facts no answerer can have: a user's own request or scope needs a user,
// and each use reads only its own subject.
@id("answer-facts-invalid")
forbid (principal is AskAnswerer, action == Action::"ask.answer", resource is AskValue)
unless {
  ["passOn", "copyFrom"].contains(resource.use) &&
  (!resource.isRequestOwner || principal.hasUser) &&
  (!resource.isScopeUser || principal.hasUser) &&
  (resource.use == "passOn" || !resource.isRequestOwner) &&
  (resource.use == "copyFrom" || !resource.isScopeUser)
};
