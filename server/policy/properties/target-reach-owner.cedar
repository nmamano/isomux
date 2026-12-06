// An owner reaches only an agent in a room it has access to and that it
// fits. An unsafe id or an owner with no record reaches none.
permit (principal is TargetOwner, action == Action::"target.reach", resource is TargetAgent)
when {
  resource.validId && principal.known && resource.roomAccess && resource.fits
};
