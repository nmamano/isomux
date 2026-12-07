// The app host rules (task 00d83732 slice 15, row 15 of
// internal-docs/policy-core-design.md). Facts: server/policy/apps.ts; the
// room answer is row 9's hasRoomAccess, a fact, and the headers are
// classified there with exact compares. They decide alone, in place of the
// TS rules (frozen in server/test-support/apps-frozen.ts).

// app.open (canUserAccessApp, agentMayOpenApp): a known viewer whose pack,
// or whose manager's pack, has an apps area opens an app when it is an
// office owner, when the app is its own (a room-limited token: only with
// the room answer of the app's maker), or when the app's maker is in a
// live room the viewer has access to.
@id("app-open")
permit (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
when {
  principal.known &&
  !principal.packNoApps &&
  (principal.isOfficeOwner ||
   (principal.hasUser && resource.ownApp &&
    (principal.kind != "token" || resource.creatorRoomAccess)) ||
   (principal.hasUser && resource.hasCreator && resource.creatorLive &&
    resource.creatorRoomAccess))
};

// app.request, use "http" (appHttpRequestAllowed): GET, HEAD and OPTIONS
// pass; another method passes only when Sec-Fetch-Site is absent,
// same-origin or none, and its Origin is absent or the app's own, or
// "null" with Sec-Fetch-Site same-origin.
@id("app-request-http")
permit (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
when {
  resource.use == "http" &&
  (resource.method != "other" ||
   (["absent", "same-origin", "none"].contains(resource.site) &&
    (if resource.origin == "null"
     then resource.site == "same-origin"
     else ["absent", "own"].contains(resource.origin))))
};

// app.request, use "upgrade" (originAllowed): a WebSocket upgrade passes
// with no Origin or the app's own.
@id("app-request-upgrade")
permit (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
when {
  resource.use == "upgrade" && ["absent", "own"].contains(resource.origin)
};

// app.request, use "handshake" (mayInitiateHandshake): only a GET is
// bounced into the sign-in, with no Fetch Metadata or as a document
// navigation.
@id("app-request-handshake")
permit (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
when {
  resource.use == "handshake" && resource.method == "get" &&
  (!resource.fetchMeta || resource.navigateDocument)
};

// Facts no viewer or app can have: a bug in the loader, never a refusal.
// Only states no office can hold: a state the loader does not read (lookup
// economy) is passed as false and decided by the permit. The member kind is
// looked up by a user id; an unknown member has no role, pack or room
// answer; a pack belongs only to a member who is not an owner; a token is
// never an office owner; an owner, an own app and a room answer need a
// user; a live creator exists, and the room answer is on its live room.
@id("app-facts-invalid")
forbid (principal is AppViewer, action == Action::"app.open", resource is AppPlace)
unless {
  ["member", "token", "agent"].contains(principal.kind) &&
  (principal.kind != "member" || principal.hasUser) &&
  (principal.kind != "member" || principal.known || (
    !principal.isOfficeOwner && !principal.packNoApps &&
    !resource.creatorRoomAccess)) &&
  (!principal.packNoApps || !principal.isOfficeOwner) &&
  (principal.kind != "token" || !principal.isOfficeOwner) &&
  (!principal.isOfficeOwner || principal.hasUser) &&
  (!resource.ownApp || principal.hasUser) &&
  (!resource.creatorLive || resource.hasCreator) &&
  (!resource.creatorRoomAccess ||
   (resource.creatorLive && principal.hasUser))
};

// Facts no app host request can have. Each enum is among its values; a
// navigation needs Fetch Metadata; each use's foreign facts are fixed: the
// relay's rule reads no navigation facts, an upgrade (a GET) reads only its
// Origin, and the handshake reads no Sec-Fetch-Site or Origin value.
@id("request-facts-invalid")
forbid (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
unless {
  ["http", "upgrade", "handshake"].contains(resource.use) &&
  ["get", "safe", "other"].contains(resource.method) &&
  ["absent", "same-origin", "none", "other"].contains(resource.site) &&
  ["absent", "null", "own", "other"].contains(resource.origin) &&
  (!resource.navigateDocument || resource.fetchMeta) &&
  (resource.use != "http" || !resource.fetchMeta) &&
  (resource.use != "upgrade" || (
    resource.method == "get" && resource.site == "absent" &&
    !resource.fetchMeta)) &&
  (resource.use != "handshake" ||
   (resource.site == "absent" && resource.origin == "absent"))
};

// app.see (task 00d83732 slice 20, row 10): who sees an app in a list or a
// delta (use "see", appVisibleTo), and which of those get the owner's form
// with canManage (use "owner"). Facts: server/policy/visibility.ts. They
// decide alone, in place of the TS rules (frozen in
// server/test-support/visibility-frozen.ts).

// "see": an office owner; the app's owner (a room-limited one only with
// the creator's room); or a viewer with a user who reaches the room of the
// app's live creator. "owner", asked only when "see" allows: an office
// owner or the app's owner.
@id("app-see")
permit (principal is AppListViewer, action == Action::"app.see", resource is ListedApp)
when {
  if resource.use == "owner"
  then principal.officeOwner || resource.ownerIsViewer
  else
    principal.officeOwner ||
    (resource.ownerIsViewer &&
     (!principal.ownNeedsRoom || resource.creatorRoomAccess)) ||
    (principal.hasUser && resource.hasCreator && resource.creatorLive &&
     resource.creatorRoomSet && resource.creatorRoomAccess)
};

// Facts no viewer or app can have: a bug in the loader, never a refusal.
// An office owner and the app's owner need a user; an office owner is
// never room-limited; the creator's room is set exactly when the creator
// is live, and a live creator exists; creatorRoomAccess is read only with
// that room, for a viewer with a user that no earlier arm admits.
@id("app-see-facts-invalid")
forbid (principal is AppListViewer, action == Action::"app.see", resource is ListedApp)
unless {
  ["see", "owner"].contains(resource.use) &&
  (principal.hasUser || (!principal.officeOwner && !resource.ownerIsViewer)) &&
  (!principal.officeOwner || !principal.ownNeedsRoom) &&
  resource.creatorRoomSet == resource.creatorLive &&
  (!resource.creatorLive || resource.hasCreator) &&
  (!resource.creatorRoomAccess ||
   (resource.creatorRoomSet && principal.hasUser && !principal.officeOwner &&
    (!resource.ownerIsViewer || principal.ownNeedsRoom)))
};
