// Who sees a webhook (task 00d83732 slice 20, row 10 of
// internal-docs/policy-core-design.md). Facts: server/policy/visibility.ts.
// Managing a hook stays the webhookOwnerOrOfficeOwner guard (guard.cedar).

// webhook.see (webhookVisibleTo): only a participant; then office-wide
// reach, the hook's owner (a room-limited one only through the hook's live
// room it reaches), or the hook's live room the viewer reaches. They decide
// alone, in place of the TS rule (frozen in
// server/test-support/visibility-frozen.ts).
@id("webhook-see")
permit (principal is HookViewer, action == Action::"webhook.see", resource is HookItem)
when {
  principal.participates &&
  (principal.officeWide ||
   (resource.ownerIsViewer &&
    (!principal.ownNeedsRoom || (resource.liveRoom && resource.roomAccess))) ||
   (resource.liveRoom && resource.roomAccess))
};

// Facts no viewer or hook can have: a bug in the loader, never a refusal.
// Office-wide reach is a participant's with a user and no room limit;
// ownerIsViewer needs a user; roomAccess is read only for a participant
// without office-wide reach, in a live room, where the owner arm does not
// already admit.
@id("webhook-see-facts-invalid")
forbid (principal is HookViewer, action == Action::"webhook.see", resource is HookItem)
unless {
  (!principal.officeWide ||
   (principal.participates && principal.hasUser && !principal.ownNeedsRoom)) &&
  (!resource.ownerIsViewer || principal.hasUser) &&
  (!resource.roomAccess ||
   (principal.participates && !principal.officeWide && resource.liveRoom &&
    (!resource.ownerIsViewer || principal.ownNeedsRoom)))
};
