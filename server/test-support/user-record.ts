// A member record with a fixed id, for unit tests whose subject checks that
// the member exists (mintApiToken). Returns the removal; users.json outlives
// the test, so each seed is removed after it.
import { claimUser, deleteUserById, restoreUserRecord } from "../users.ts";

export function seedUserRecord(id: string): () => void {
  const made = claimUser(`Seeded${id}`);
  deleteUserById(made.id);
  const restored = restoreUserRecord({ ...made, id });
  if (!restored.ok) throw new Error(restored.error);
  return () => {
    deleteUserById(id);
  };
}
