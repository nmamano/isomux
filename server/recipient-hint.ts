// The agents a 404 recipient_not_found names for an agent caller: the live
// agents that wrote to it, closest id first, so a model that mixed up two ids
// sees the one it meant (task 9b6ba21e).

export interface HintAgent {
  id: string;
  name: string;
}

// Levenshtein distance: an inserted, deleted or changed character counts one.
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    prev = row;
  }
  return prev[b.length];
}

// Up to `max` candidates, closest id to `wantedId` first (edit distance),
// ties by id.
export function closestHeardFrom(
  wantedId: string,
  candidates: Iterable<HintAgent>,
  max = 3,
): HintAgent[] {
  return [...candidates]
    .map((agent) => ({ agent, distance: editDistance(wantedId, agent.id) }))
    .sort(
      (x, y) =>
        x.distance - y.distance ||
        (x.agent.id < y.agent.id ? -1 : x.agent.id > y.agent.id ? 1 : 0),
    )
    .slice(0, max)
    .map(({ agent }) => agent);
}
