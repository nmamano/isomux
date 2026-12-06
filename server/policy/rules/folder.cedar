// The folder rules of the folder and web stops (task 00d83732 slice 14, row
// 14 of internal-docs/policy-core-design.md). Facts: server/policy/folders.ts,
// which does the path geometry; Cedar reads only its answers.
// They decide alone, in place of the TS rules (frozen in
// server/test-support/folders-frozen.ts).

// folder.keep (confinedFolderRefusal): an agent at the folder or web stop
// keeps a folder that is not the home folder, holds no office state or
// provider home and sits in none, is its room's folder under a member's
// pack, and overlaps no schedule, no app and no agent but a sharer: an
// agent below Standard of its room that works at that room's folder.
@id("folder-keep")
permit (principal is FolderActor, action == Action::"folder.keep", resource is FolderPlace)
when {
  !resource.isHome &&
  !resource.overlapsState &&
  !resource.overlapsProviderHome &&
  (!principal.roomFolderOnly ||
   (principal.roomHasFolder && resource.isRoomFolder)) &&
  ["below+room+same"].containsAll(resource.overlappers) &&
  !resource.overlapsSchedule &&
  !resource.overlapsApp
};

// folder.overlap (folderOverlapRefusal): an agent at another stop, a
// schedule or an app works in a folder that overlaps no folder of an agent
// at the folder or web stop, or, when it is an agent below Standard, only
// that of a sharer.
@id("folder-overlap-none")
permit (principal is FolderActor, action == Action::"folder.overlap", resource is FolderPlace)
when { resource.overlappers.isEmpty() };

@id("folder-overlap-share")
permit (principal is FolderActor, action == Action::"folder.overlap", resource is FolderPlace)
when {
  principal.isAgent &&
  principal.belowStandard &&
  ["below+room+same"].containsAll(resource.overlappers)
};

// folder.state (stateFolderRefusal): nothing works inside the office state.
@id("folder-state")
permit (principal is FolderActor, action == Action::"folder.state", resource is FolderPlace)
when { !resource.insideState };

// Facts no folder, agent, schedule or app can have: a bug in the loader,
// never a refusal. Each class is one of the 8 sorted joins of the atoms; a
// room folder exists when the folder is it, or when an agent works "same"
// at it; a schedule or an app has no stop and no room; each action's
// foreign facts are false or empty. On folder.overlap only agents at the
// folder or web stop count, and they are all below Standard.
@id("folder-facts-invalid")
forbid (principal is FolderActor, action in [Action::"folder.keep", Action::"folder.overlap", Action::"folder.state"], resource is FolderPlace)
unless {
  ["", "below", "room", "same", "below+room", "below+same", "room+same", "below+room+same"].containsAll(resource.overlappers) &&
  (!resource.isRoomFolder || principal.roomHasFolder) &&
  (principal.isAgent || !principal.belowStandard) &&
  (action == Action::"folder.keep" || (
    !principal.roomFolderOnly && !principal.roomHasFolder &&
    !resource.isHome && !resource.overlapsState &&
    !resource.overlapsProviderHome &&
    !resource.overlapsSchedule && !resource.overlapsApp)) &&
  (action != Action::"folder.keep" || (
    !principal.isAgent && !resource.insideState &&
    (principal.roomHasFolder ||
     ["", "below", "room", "below+room"].containsAll(resource.overlappers)))) &&
  (action != Action::"folder.state" || (
    !principal.isAgent && resource.overlappers.isEmpty())) &&
  (action != Action::"folder.overlap" || (
    !resource.insideState &&
    ["below", "below+room", "below+same", "below+room+same"].containsAll(resource.overlappers) &&
    (principal.isAgent || ["below"].containsAll(resource.overlappers))))
};
