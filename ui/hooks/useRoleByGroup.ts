import { useEffect, useState } from "react";
import type { CompanyAccountRes } from "../../shared/contract-shapes.ts";
import { apiFetch } from "../api.ts";

// "asking": the office did not answer yet.
export type RoleByGroup = "yes" | "no" | "asking";

// Whether the owners group of company sign-in decides the role of this member
// (GET company-account). No answer is a "no": the office refuses the save
// anyway. `ask`: false reads nothing.
export function useRoleByGroup(username: string, ask: boolean): RoleByGroup {
  const [answer, setAnswer] = useState<{
    username: string;
    byGroup: boolean;
  } | null>(null);
  useEffect(() => {
    if (!ask) return;
    let here = true;
    const say = (byGroup: boolean) => {
      if (here) setAnswer({ username, byGroup });
    };
    apiFetch<CompanyAccountRes>(
      "GET",
      `/api/users/${encodeURIComponent(username)}/company-account`,
    ).then(
      (account) => say(account.roleByGroup === true),
      () => say(false),
    );
    return () => {
      here = false;
    };
  }, [username, ask]);
  if (!ask) return "no";
  if (answer?.username !== username) return "asking";
  return answer.byGroup ? "yes" : "no";
}
