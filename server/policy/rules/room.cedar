// Room access (task 00d83732 slice 19, row 9 of
// internal-docs/policy-core-design.md). Facts: server/policy/rooms.ts. They
// decide alone, in place of the TS rules (frozen in
// server/test-support/rooms-frozen.ts).

// room.access: only with a user. Use "room": the lobby, an office owner
// or a granted room. Use "all": an office owner, or a member granted every
// live room but the lobby. Use "guard": within a room-limited token's
// rooms, then "all" or "room".
@id("room-access")
permit (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
when {
  principal.hasUser &&
  (if resource.use == "all"
   then principal.owner || principal.grantedAll
   else if resource.use == "room"
   then resource.lobby || principal.owner || principal.granted
   else
     (!principal.tokenLimited || principal.inTokenRooms) &&
     (principal.owner || principal.grantedAll || resource.lobby ||
      principal.granted))
};

// Facts no user or room can have: a bug in the loader, never a refusal. A
// fact the loader does not read (lookup economy) is false.
@id("room-facts-invalid")
forbid (principal is RoomUser, action == Action::"room.access", resource is RoomTarget)
unless {
  ["room", "all", "guard"].contains(resource.use) &&
  (principal.hasUser ||
   (!principal.owner && !principal.granted && !principal.grantedAll &&
    !principal.tokenLimited && !principal.inTokenRooms && !resource.lobby)) &&
  (principal.tokenLimited || !principal.inTokenRooms) &&
  (!principal.tokenLimited || resource.use == "guard") &&
  (!principal.tokenLimited || principal.inTokenRooms ||
   (!principal.owner && !principal.granted && !principal.grantedAll &&
    !resource.lobby)) &&
  (!resource.lobby || !principal.owner) &&
  (!principal.granted || (!resource.lobby && !principal.owner)) &&
  (resource.use != "all" || (!resource.lobby && !principal.granted)) &&
  (!principal.grantedAll ||
   (["all", "guard"].contains(resource.use) && !principal.owner)) &&
  (resource.use != "guard" || !principal.grantedAll ||
   (!resource.lobby && !principal.granted))
};
