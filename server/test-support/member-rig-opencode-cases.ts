// Cases of member-rig.integration.test.ts, which runs them in its container:
// a turn of an OpenCode agent, and a conversation that goes on after an
// office restart, an access change and a move to an own OS user, with the
// stub server of scripts/split-rig.sh.

import { describe, expect, it } from "bun:test";
import { stripOutboundEnvelope } from "../agent-turn.ts";
import { stripSentTime } from "../sent-time.ts";
import {
  ALICE,
  MEMBERS,
  OFFICE_UID,
  STATE,
  alice,
  api,
  command,
  cookie,
  cookieOf,
  member,
  name,
  office,
  reportsOf,
  roomId,
  root,
  run,
  uidOf,
  waitFor,
} from "./member-rig-fixture.ts";

const OFFICE = String(OFFICE_UID);

function spawnOpenCode(who: string, label: string, cwd: string): string {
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
  return id;
}

const say = (who: string, id: string, text: string) =>
  api(name, who, "POST", `/api/agents/${id}/messages`, { text });

// What the server of the agent's turn `count` reported: the session it ran,
// what that session holds of the member's words, and as whom it ran.
async function turnAt(id: string, count: number) {
  const reports = await reportsOf(id, count);
  const report = reports[count - 1];
  if (!report)
    throw new Error(`turn ${count} of ${id} gave no answer: ${lastErrors(id)}`);
  return {
    uid: report.uid,
    session: report.sessionID,
    data: report.data,
    server: report.servePid,
    // Without the name of the sender and the time, which the office puts first.
    said: (report.said as string[]).map((text) =>
      stripSentTime(stripOutboundEnvelope(text)).replace(/^\[\w+\] /, ""),
    ),
  };
}

const logEntries = (id: string) =>
  root(name, `cat ${STATE}/logs/${id}/*.jsonl`)
    .out.split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as { id: string; kind: string; content: unknown },
    );
const lastErrors = (id: string) =>
  JSON.stringify(
    logEntries(id)
      .filter((entry) => entry.kind === "error")
      .slice(-2)
      .map((entry) => entry.content),
  );

async function restartOffice(): Promise<void> {
  const at = new Date().toISOString();
  expect(run("docker", ["restart", name]).status).toBe(0);
  await office(name);
  await waitFor("Alice connected after the restart", () => {
    const r = run("docker", ["logs", "--since", at, name]);
    return (r.out + r.err).includes(`[member-hosts] ${alice} runs as ${ALICE}`);
  });
}

export function openCodeCases(): void {
  describe("a turn of an OpenCode agent", () => {
    // One message to a new agent of `who`: what its server reported, and the
    // user that server runs as.
    const turn = async (who: string, label: string, cwd: string) => {
      const id = spawnOpenCode(who, label, cwd);
      say(who, id, "one");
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
      expect(await turn(cookie, "office", "/tmp")).toEqual(answered(OFFICE));
    });

    it("runs a member's as the member", async () => {
      const home = `${MEMBERS}/home/${ALICE}`;
      expect(await turn(cookieOf(alice, "Alice"), "Alice", home)).toEqual(
        answered(String(uidOf(name, ALICE))),
      );
    });
  });

  // Task 2fc66d09: both of a member's OpenCode profiles are in their home,
  // where the office cannot look for a session.
  describe("an OpenCode conversation that goes on", () => {
    const home = `${MEMBERS}/home/${ALICE}`;

    // One restart for the three agents: the office's is the control, and one
    // of Alice's is edited before anything else touches its session.
    it("after an office restart: a second message, and an edit of an older one", async () => {
      const who = cookieOf(alice, "Alice");
      const uid = String(uidOf(name, ALICE));
      const agents = {
        office: { who: cookie, uid: OFFICE, cwd: "/tmp" },
        member: { who, uid, cwd: home },
        edited: { who, uid, cwd: home },
      };
      const ids = Object.fromEntries(
        Object.entries(agents).map(([key, a]) => [
          key,
          spawnOpenCode(a.who, `goes on ${key}`, a.cwd),
        ]),
      ) as Record<keyof typeof agents, string>;
      for (const key of ["office", "member", "edited"] as const)
        say(agents[key].who, ids[key], "one");
      const first = {
        office: await turnAt(ids.office, 1),
        member: await turnAt(ids.member, 1),
        edited: await turnAt(ids.edited, 1),
      };
      say(who, ids.edited, "two");
      expect((await turnAt(ids.edited, 2)).said).toEqual(["one", "two"]);

      await restartOffice();

      const two = logEntries(ids.edited).find(
        (entry) => entry.kind === "user_message" && entry.content === "two",
      );
      if (!two) throw new Error("no log entry of the message to edit");
      api(name, who, "PATCH", `/api/agents/${ids.edited}/messages/${two.id}`, {
        newText: "changed",
      });
      for (const key of ["office", "member"] as const)
        say(agents[key].who, ids[key], "two");
      // All three, so one that gives no answer does not hide the others.
      const after = async (key: keyof typeof agents, count: number) => {
        try {
          const turn = await turnAt(ids[key], count);
          return {
            uid: turn.uid,
            said: turn.said,
            sameSession: turn.session === first[key].session,
            sameProfile: turn.data === first[key].data,
            // The restart ended the first server: this one read the store.
            sameServer: turn.server === first[key].server,
          };
        } catch (error) {
          return String(error);
        }
      };
      const [officeTurn, memberTurn, edited] = await Promise.all([
        after("office", 2),
        after("member", 2),
        after("edited", 3),
      ]);
      const goesOn = {
        said: ["one", "two"],
        sameSession: true,
        sameProfile: true,
        sameServer: false,
      };
      expect({ officeTurn, memberTurn, edited }).toEqual({
        officeTurn: { ...goesOn, uid: OFFICE },
        memberTurn: { ...goesOn, uid },
        // A fork: the conversation before the edit stays.
        edited: {
          ...goesOn,
          uid,
          said: ["one", "changed"],
          sameSession: false,
        },
      });
    }, 400_000);

    it("across the Standard line, in both directions, with one copy", async () => {
      const who = cookieOf(alice, "Alice");
      const uid = String(uidOf(name, ALICE));
      const id = spawnOpenCode(who, "crosses", home);
      say(who, id, "one");
      const first = await turnAt(id, 1);
      const moveTo = (access: string) => {
        const answer = api(name, who, "PUT", `/api/agents/${id}/access`, {
          access,
        });
        expect((answer.agent as { access?: string }).access).toBe(access);
      };
      moveTo("chat");
      say(who, id, "two");
      const below = await turnAt(id, 2);
      expect(below).toEqual({
        uid,
        session: first.session,
        data: expect.stringMatching(new RegExp(`^${home}/`)),
        server: expect.any(Number),
        said: ["one", "two"],
      });
      expect(below.data).not.toBe(first.data);
      moveTo("standard");
      say(who, id, "three");
      const back = await turnAt(id, 3);
      expect({
        session: back.session,
        data: back.data,
        said: back.said,
      }).toEqual({
        session: first.session,
        data: first.data,
        said: ["one", "two", "three"],
      });
    }, 400_000);

    it("after its member gets an OS user of their own", async () => {
      const hana = member(name, cookie, "Hana", [roomId]);
      const who = cookieOf(hana, "Hana");
      const id = spawnOpenCode(who, "gets a user", "/tmp");
      say(who, id, "one");
      const first = await turnAt(id, 1);
      expect({ uid: first.uid, said: first.said }).toEqual({
        uid: OFFICE,
        said: ["one"],
      });
      const enabled = command(name, "enable", "Hana");
      if (enabled.status !== 0) throw new Error(`enable Hana: ${enabled.err}`);
      say(who, id, "two");
      expect(await turnAt(id, 2)).toEqual({
        uid: String(uidOf(name, "hana")),
        session: first.session,
        data: expect.stringMatching(new RegExp(`^${MEMBERS}/home/hana/`)),
        server: expect.any(Number),
        said: ["one", "two"],
      });
    }, 400_000);
  });
}
