// Cases of member-rig.integration.test.ts, which runs them in its container:
// a turn of an OpenCode agent, with the stub server of scripts/split-rig.sh.

import { describe, expect, it } from "bun:test";
import {
  ALICE,
  MEMBERS,
  OFFICE_UID,
  alice,
  api,
  cookie,
  cookieOf,
  name,
  reportsOf,
  roomId,
  root,
  uidOf,
} from "./member-rig-fixture.ts";

export function openCodeCases(): void {
  describe("a turn of an OpenCode agent", () => {
    // One message to a new agent of `who`: what its server reported, and the
    // user that server runs as.
    const turn = async (who: string, label: string, cwd: string) => {
      const made = api(name, who, "POST", "/api/agents", {
        name: `Rig opencode ${label}`,
        cwd,
        roomId,
        desk: null,
        agentType: "opencode",
        modelFamily: "rig/stub",
      });
      const id = (made.agent as { id: string } | undefined)?.id;
      if (!id) throw new Error(`spawn ${label}: ${JSON.stringify(made)}`);
      api(name, who, "POST", `/api/agents/${id}/messages`, { text: "one" });
      const [report] = await reportsOf(id, 1);
      return {
        report,
        servedAs: root(
          name,
          `ps -o uid= -p ${report?.servePid ?? 0}`,
        ).out.trim(),
      };
    };
    // The child of the server reached the office through the authority socket.
    const answered = (uid: string) => ({
      report: expect.objectContaining({
        backend: "opencode",
        uid,
        authority: expect.objectContaining({ status: "200" }),
      }),
      servedAs: uid,
    });

    // The control of the member's case: the stub answers in this container.
    it("runs the office's as the office", async () => {
      expect(await turn(cookie, "office", "/tmp")).toEqual(
        answered(String(OFFICE_UID)),
      );
    });

    it.failing(
      "runs a member's as the member (open: task e7e9308b)",
      async () => {
        const home = `${MEMBERS}/home/${ALICE}`;
        expect(await turn(cookieOf(alice, "Alice"), "Alice", home)).toEqual(
          answered(String(uidOf(name, ALICE))),
        );
      },
    );
  });
}
