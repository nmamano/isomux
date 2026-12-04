
// An agent at chat has no tools and fits every sender.
@id("fit-chat")
permit (principal is Sender, action == Action::"fit", resource is Agent)
when { resource.stopRank == 0 };

@id("fit-pack")
permit (principal is Sender, action == Action::"fit", resource is Agent)
when {
  resource.hasPack &&
  principal.ceilingRank >= resource.stopRank &&
  !(principal.isAgent && resource.hasFolder) &&
    principal.lv.office >= resource.lv.office &&
    principal.lv.rooms >= resource.lv.rooms &&
    principal.lv.agents >= resource.lv.agents &&
    principal.lv.agentManagement >= resource.lv.agentManagement &&
    principal.lv.logs >= resource.lv.logs &&
    principal.lv.files >= resource.lv.files &&
    principal.lv.tasks >= resource.lv.tasks &&
    principal.lv.asks >= resource.lv.asks &&
    principal.lv.membersChat >= (if resource.lv.membersChat > 0 then 1 else 0) &&
    principal.lv.directMessages >= resource.lv.directMessages &&
    principal.lv.memory >= resource.lv.memory &&
    principal.lv.skills >= resource.lv.skills &&
    principal.lv.schedules >= resource.lv.schedules &&
    principal.lv.apps >= resource.lv.apps &&
    principal.lv.webhooks >= resource.lv.webhooks &&
    principal.lv.pager >= resource.lv.pager &&
    principal.lv.environment >= resource.lv.environment &&
    principal.lv.voice >= resource.lv.voice &&
  (principal.allRooms ||
    (principal.rooms.contains(resource.room) &&
     !resource.managerAllRooms &&
     principal.rooms.containsAll(resource.managerRooms)))
};
