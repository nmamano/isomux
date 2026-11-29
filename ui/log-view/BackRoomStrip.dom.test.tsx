// The strip in a back agent's log (task 5b503e32; cut to one line by task
// 4f70fda4; button after the sentence by task 0e87911f, Nil: "Put the button
// after the sentence and name it for its action"): one sentence that names
// the agent's room, then one button that goes to the room's front. It shows
// for every back agent, a room with no front agent included, and hides for a
// front agent. The App path of the button is in
// ui/App.chat-sidebar-back-room-strip.dom.test.tsx.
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

  it("names the agent's room, then one button after the sentence goes to the front", () => {
    let goes = 0;
    const { strip, buttons } = show(worker, () => {
      goes += 1;
    });
    expect(strip()).not.toBeNull();
    // The room's name is a value in the sentence (task 419dcb70).
    const sentence = expectValueAsData(strip()!, "Annex");
    // One control: no agent chips beside it.
    expect(buttons().length).toBe(1);
    const button = buttons()[0];
    // Named for its action: it has words of its own.
    expect((button.textContent ?? "").trim().length).toBeGreaterThan(0);
    // After the sentence, not a word inside it.
    expect(sentence.contains(button)).toBe(false);
    expect(
      sentence.compareDocumentPosition(button) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(goes).toBe(0);
    fireEvent.click(button);
    expect(goes).toBe(1);
  });

  it("with no way to the front, the sentence shows alone: no button and no button words", () => {
    const linked = show(worker, () => {});
    const sentenceText = (linked.strip()!.textContent ?? "").replace(
      linked.buttons()[0]?.textContent ?? "",
      "",
    );
    cleanup();
    const { strip, buttons } = show(worker, undefined);
    expect(strip()).not.toBeNull();
    expectValueAsData(strip()!, "Annex");
    expect(buttons().length).toBe(0);
    // The strip is the sentence alone: the button's words do not stay
    // behind as dead text.
    expect((strip()!.textContent ?? "").trim()).toBe(sentenceText.trim());
  });

  it("hides for a front agent", () => {
    const lead = agent("Lead", 0, "r2");
    expect(show(lead, () => {}).strip()).toBeNull();
  });
});
