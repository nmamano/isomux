// Ids: one generator per kind of record.
// Imported through shared/types.ts.

// Generate a unique 8-char hex ID, avoiding collisions with `existing`.
function generateHexId(existing?: string[], byteLength = 4): string {
  const ids = existing ? new Set(existing) : undefined;
  for (;;) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    const id = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (!ids || !ids.has(id)) return id;
  }
}

export function generateTaskId(existing?: string[]): string {
  return generateHexId(existing);
}

// 16 hex characters: a new id is checked only against the pages in memory,
// and resolved pages leave memory for the archive, so the id itself has to
// make a collision with an archived page negligible. Older pages keep their
// 8-character ids.
export function generatePagerId(existing?: string[]): string {
  return generateHexId(existing, 8);
}

export function generateAskId(existing?: string[]): string {
  return generateHexId(existing);
}

export function generateCronjobId(existing?: string[]): string {
  return generateHexId(existing);
}

export function generateCronjobRunId(existing?: string[]): string {
  return generateHexId(existing);
}

export function generateUserId(existing?: string[]): string {
  return generateHexId(existing);
}

// Generate a stable 8-char hex room ID (used at room creation and during migration)
export function generateRoomId(existing?: string[]): string {
  return generateHexId(existing);
}
