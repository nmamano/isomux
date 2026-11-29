// The strip in a back agent's log (task 5b503e32; cut to one line by task
// 4f70fda4, Nil: "In the back room of Isomux. Go to the [front]."): one
// sentence that names the agent's room, with one link in it that goes to the
// room's front. It shows for every back agent, a room with no front agent
// included, and hides for a front agent. The App path of the link is in
// ui/App.chat-sidebar-show-room.dom.test.tsx.
import { afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import type { AgentInfo } from "../../shared/types.ts";

setUpDomTestFile();
const { cleanup, fireEvent, render } = await import("@testing-library/react");
const { BackRoomStrip } = await import("./BackRoomStrip.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { deskOfBackSeat } = await import("../../shared/desks.ts");
const { expectValueAsData } = await import("../test-support/data-values.ts");

afterEach(cleanup);

const agent = (id: string, desk: number, roomId: string) =>
  ({
    id,
    name: id,
    desk,
    roomId,
    state: "idle",
    modelFamily: "opus",
  }) as unknown as AgentInfo;
const ROOMS = [
  { id: "r1", name: "Lab", prompt: null },
  { id: "r2", name: "Annex", prompt: null },
] as never;

function show(focused: AgentInfo, onGoFront: (() => void) | undefined) {
  const view = render(
    onLanguage(
      "en",
      <BackRoomStrip agent={focused} rooms={ROOMS} onGoFront={onGoFront} />,
    ),
  );
  const strip = () =>
    view.container.querySelector<HTMLElement>("[data-back-room-strip]");
  const buttons = () => [...(strip()?.querySelectorAll("button") ?? [])];
  return { strip, buttons };
}

describe("BackRoomStrip", () => {
  // In r2, not the first room, so the name is the agent's room.
  const worker = agent("Worker", deskOfBackSeat({ table: 0, stool: 0 }), "r2");

  it("names the agent's room, and its one link, inside the sentence, goes to the front", () => {
    let goes = 0;
    const { strip, buttons } = show(worker, () => {
      goes += 1;
    });
    expect(strip()).not.toBeNull();
    // The room's name is a value in the sentence (task 419dcb70).
    const sentence = expectValueAsData(strip()!, "Annex");
    // One control: no agent chips beside the link.
    expect(buttons().length).toBe(1);
    // The link is a word of the sentence, not a control after it.
    expect(sentence.contains(buttons()[0])).toBe(true);
    expect(goes).toBe(0);
    fireEvent.click(buttons()[0]);
    expect(goes).toBe(1);
  });

  it("with no way to the front, the sentence shows without a dead link", () => {
    const { strip, buttons } = show(worker, undefined);
    expect(strip()).not.toBeNull();
    expectValueAsData(strip()!, "Annex");
    expect(buttons().length).toBe(0);
  });

  it("hides for a front agent", () => {
    const lead = agent("Lead", 0, "r2");
    expect(show(lead, () => {}).strip()).toBeNull();
  });
});
