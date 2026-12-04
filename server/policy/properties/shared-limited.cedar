// Text on a board task or in a chat is data when its writer is replies-only,
// an agent below Standard, or bounded by a pack that counts.
permit (principal is Writer, action == Action::"label.shared.plain", resource is Surface)
when {
  !principal.repliesOnly && !principal.packCounts &&
  (principal.scope != "agent" || principal.stopRank >= 4)
};
