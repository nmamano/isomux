// `order` first, in its order, then every room it does not list, in the
// incoming order. Ids in `order` with no room are skipped.
export function applyRoomOrder<R extends { id: string }>(
  rooms: readonly R[],
  order: readonly string[],
): R[] {
  const byId = new Map(rooms.map((r) => [r.id, r] as const));
  const listed: R[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const room = byId.get(id);
    if (room && !seen.has(id)) {
      listed.push(room);
      seen.add(id);
    }
  }
  return [...listed, ...rooms.filter((r) => !seen.has(r.id))];
}
