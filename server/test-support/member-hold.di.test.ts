// The hold of a member during the file move (agent-manager holdMember and
// releaseMember; internal-docs/member-os-user-design.md 2.2; slice 1c-ii-a of
// task b94dfd25). The properties: the hold cuts the member's running turn and
// resolves only after its process has ended; while held, a message to the
// member's agent queues and starts no session; another member's agent runs;
// the release flushes the queue. Task 0410d3d9: the hold also waits for a
// keep of the conversation that is in flight (engine-sessions), so the move
// does not run beside it.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { claudeBackend } from "../backends/claude.ts";
import * as sessionHost from "../engine-session-host.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { STATE_ROOT } from "../config.ts";
import { createAgentManager } from "../agent-manager.ts";
import { createMember, deleteUserById } from "../users.ts";

const created: string[] = [];
afterEach(() => {
  for (const id of created.splice(0)) deleteUserById(id);
});

function member(name: string): string {
  const made = createMember(name, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  created.push(made.user.id);
  return made.user.id;
}

async function waitFor(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(5);
  if (!ok()) throw new Error(`timed out waiting for ${what}`);
}

const sentTo = (fake: FakeBackend, agentId: string, text: string) =>
  fake.sessions.some(
    (s) =>
      (s.opts as { agentId?: string }).agentId === agentId &&
      s.sent.some((m) => m.text.includes(text)),
  );

describe("a held member", () => {
  it("is cut, starts nothing while held, and runs the queued message after the release; another member runs", async () => {
    const alice = member(`HoldAlice${created.length}`);
    const bob = member(`HoldBob${created.length}`);
    // The sessions keep their turn running; close() parks the stream until
    // endStream(), as a process that takes time to exit.
    const fake = new FakeBackend({ session: { hangOnClose: true } });
    const roomId = `room-hold-${crypto.randomUUID()}`;
    const mgr = createAgentManager({
      resolveBackend: () => fake,
      officeState: new OfficeState({
        rooms: [{ id: roomId, name: roomId, prompt: null }],
      }),
      initialRooms: [],
    });
    mgr.configureAgentTurnDeps();
    const spawnFor = (name: string, userId: string) =>
      mgr.spawn(
        name,
        STATE_ROOT,
        "default",
        undefined,
        undefined,
        roomId,
        undefined,
        "sonnet",
        "high",
        name,
        "claude",
        undefined,
        userId,
      );
    const a = (await spawnFor("HeldAgent", alice))!;
    const b = (await spawnFor("OtherAgent", bob))!;
    const send = (agentId: string, text: string) =>
      mgr.enqueueMessage(agentId, {
        sender: { kind: "user", username: "tester" },
        text,
      });

    send(a.id, "first");
    await waitFor(() => sentTo(fake, a.id, "first"), "the first turn");
    const running = fake.sessions.find(
      (s) => (s.opts as { agentId?: string }).agentId === a.id,
    ) as FakeSession;

    let held = false;
    const hold = mgr.holdMember(alice).then(() => (held = true));
    await waitFor(() => running.closed, "the cut");
    // The process has not ended yet: the hold waits for it.
    await Bun.sleep(50);
    expect(held).toBe(false);
    // End each closed process (the cut may resume and close one more).
    for (let i = 0; i < 400 && !held; i++) {
      for (const s of fake.sessions) if (s.closed) s.endStream();
      await Bun.sleep(5);
    }
    await hold;
    const ofA = () =>
      fake.sessions.filter(
        (s) => (s.opts as { agentId?: string }).agentId === a.id,
      );
    expect(ofA().every((s) => s.closed)).toBe(true);
    const sessionsOfA = ofA().length;

    const starts = fake.createSessionCount + fake.resumeSessionCount;
    send(a.id, "while held");
    send(b.id, "bob runs");
    await waitFor(
      () => sentTo(fake, b.id, "bob runs"),
      "the other member's turn",
    );
    await Bun.sleep(50);
    expect(sentTo(fake, a.id, "while held")).toBe(false);
    expect(ofA().length).toBe(sessionsOfA);
    expect(fake.createSessionCount + fake.resumeSessionCount).toBe(starts + 1);

    mgr.releaseMember(alice);
    await waitFor(
      () => sentTo(fake, a.id, "while held"),
      "the queued message after the release",
    );
    for (const s of fake.sessions) {
      s.close();
      s.endStream();
    }
  });

  // A keep that runs beside the move makes a new second name after the
  // store was read. MUTANTS: no wait for the keep; a failed keep fails the
  // hold (then no member with a full disk can be moved).
  for (const end of ["ends", "fails"] as const)
    it(`waits for its agents' keep in flight, and is held once that keep ${end}`, async () => {
      const alice = member(`KeepAlice${created.length}`);
      const fake = Object.assign(
        new FakeBackend({
          session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
        }),
        { sessionFiles: claudeBackend.sessionFiles },
      );
      let finish!: () => void;
      let keeps = 0;
      const keep = spyOn(sessionHost, "keepOnHost").mockImplementation(() => {
        keeps++;
        return new Promise<unknown>((resolve, reject) => {
          finish = () =>
            end === "ends" ? resolve(null) : reject(new Error("no space"));
        });
      });
      try {
        const roomId = `room-keep-${crypto.randomUUID()}`;
        const mgr = createAgentManager({
          resolveBackend: () => fake,
          officeState: new OfficeState({
            rooms: [{ id: roomId, name: roomId, prompt: null }],
          }),
          initialRooms: [],
        });
        mgr.configureAgentTurnDeps();
        const info = (await mgr.spawn(
          "KeptAgent",
          STATE_ROOT,
          "default",
          undefined,
          undefined,
          roomId,
          undefined,
          "sonnet",
          "high",
          "KeptAgent",
          "claude",
          undefined,
          alice,
        ))!;
        mgr.enqueueMessage(info.id, {
          sender: { kind: "user", username: "tester" },
          text: "first",
        });
        await waitFor(() => keeps === 1, "the keep of the first turn");
        let held = false;
        const hold = mgr.holdMember(alice).then(() => (held = true));
        // The condition: the session has ended, only the keep is out.
        await waitFor(
          () => fake.sessions.every((s) => s.closed),
          "the end of the session",
        );
        await Bun.sleep(50);
        expect(held).toBe(false);
        finish();
        await waitFor(() => held, "the hold");
        await hold;
        mgr.releaseMember(alice);
        await mgr.kill(info.id);
      } finally {
        keep.mockRestore();
      }
    });
});
