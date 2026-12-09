// Replaying a terminal recording from the audit log (task 749cb7fd, slice c).
// A row of a recorded terminal session has a replay button; the replay plays
// the recording in a terminal that nothing in the recording can act through:
// no clipboard write (OSC 52), no window it opens (OSC 8 links).
//
// Contract with the replay view: it opens playing at 1x, and its play/pause
// toggle is the dialog's button with aria-pressed (true while playing), and
// its speed is the dialog's select.
import { afterAll, beforeAll, expect, it, mock } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { savedMarkKind, savedMarkOf } from "../test-support/saved-mark.ts";
setUpDomTestFile();
const { render, fireEvent, act, waitFor } =
  await import("@testing-library/react");
const { AuditPane } = await import("./AuditList.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
afterAll(() => setApiShim(null));
// The audit log loads the player (xterm) with the first replay. Load it here,
// outside the test's time budget; that lazy import then resolves from the
// module cache.
beforeAll(() => import("./TerminalReplay.tsx"));

const RECORDING = "tr-0123456789abcdef";

const row = (sequence: number, terminalRecording?: { id: string }) => ({
  sequence,
  time: sequence,
  actor: { kind: "member", id: "u", name: "Member" },
  operation: "terminal.open",
  targets: ["agent-1"],
  fields: [],
  ...(terminalRecording ? { terminalRecording } : {}),
});

// What the recording holds: two lines of output 1.5 s apart, a clipboard
// write and a link between them. The gap is the time the test has, at 1x
// and under load, to see the first frames and pause.
const cast = [
  JSON.stringify({
    version: 2,
    width: 80,
    height: 24,
    timestamp: 1_700_000_000,
    isomux: {
      agentId: "agent-1",
      recordingId: RECORDING,
      startedBy: { kind: "member", id: "u", name: "Member" },
      notice: "panel",
    },
  }),
  JSON.stringify([0, "o", "first-line\r\n"]),
  JSON.stringify([
    0.01,
    "o",
    "\x1b]52;c;aGVsbG8=\x07\x1b]8;;https://example.test/\x07a link\x1b]8;;\x07\r\n",
  ]),
  JSON.stringify([1.5, "o", "second-line\r\n"]),
  JSON.stringify([1.5, "x", "end"]),
].join("\n");

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

// happy-dom lays nothing out, so xterm measures a zero character and maps no
// mouse position to a cell. Give its measuring element a size (8 x 16 px) so
// a pointer over the link reaches xterm's link handling.
function measureXtermCharacters() {
  const saved = (["offsetWidth", "offsetHeight"] as const).map(
    (name) =>
      [
        name,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
      ] as const,
  );
  for (const [name, size] of [
    ["offsetWidth", 8 * 32],
    ["offsetHeight", 16],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("xterm-char-measure-element") ? size : 0;
      },
    });
  return () => {
    for (const [name, descriptor] of saved)
      if (descriptor)
        Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else
        delete (HTMLElement.prototype as unknown as Record<string, unknown>)[
          name
        ];
  };
}

// Clicks the cell at column `col`, row `row` (1-based) of the replay's
// terminal, the way a member clicks a link in it.
function clickCell(dialog: HTMLElement, col: number, row: number) {
  const screen = dialog.querySelector<HTMLElement>(".xterm-screen")!;
  screen.style.padding = "0px";
  const line = dialog.querySelector<HTMLElement>(".xterm-rows > div")!;
  const cellWidth = parseFloat(line.style.width) / 80;
  const cellHeight = parseFloat(line.style.height);
  const at = {
    clientX: (col - 0.5) * cellWidth,
    clientY: (row - 0.5) * cellHeight,
    bubbles: true,
  };
  fireEvent.mouseMove(screen, at);
  // xterm marks a link under the pointer with a pointer cursor.
  expect(screen.classList.contains("xterm-cursor-pointer")).toBe(true);
  fireEvent.mouseDown(screen, at);
  fireEvent.mouseUp(screen, at);
}

it("replays a recorded session that cannot write the clipboard or open a page, and pauses", async () => {
  setApiShim(async () => ({
    items: [row(2, { id: RECORDING }), row(1)],
    nextBefore: null,
  }));
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    fetched.push(
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : input,
    );
    return new Response(cast, {
      headers: { "Content-Type": "application/x-asciicast" },
    });
  }) as unknown as typeof fetch;
  const writeText = mock(async () => {});
  const write = mock(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText, write },
    configurable: true,
  });
  const realOpen = window.open;
  const open = mock(() => null);
  window.open = open;
  // xterm's own link handler opens the page once the member confirms.
  const realConfirm = window.confirm;
  window.confirm = () => true;
  const restoreMeasure = measureXtermCharacters();
  try {
    const view = render(<AuditPane />);
    await act(async () => {});
    const [recorded, plain] = [...view.container.querySelectorAll("li")];
    expect(plain.querySelectorAll("button")).toHaveLength(0);
    const replay = recorded.querySelectorAll("button");
    expect(replay).toHaveLength(1);

    fireEvent.click(replay[0]);
    // Poll with queryByRole: a getByRole that misses builds an error with a
    // dump of the whole page, and under load one such miss used up the
    // waitFor's time (task 4837c43c).
    const dialog = await waitFor(
      () => {
        const found = view.queryByRole("dialog");
        if (!found) throw new Error("no replay dialog yet");
        return found;
      },
      { interval: 10 },
    );
    // xterm draws a space inside a link as a no-break space.
    const screen = () =>
      (dialog.querySelector(".xterm-rows")?.textContent ?? "").replace(
        /\u00a0/g,
        " ",
      );
    // Playback starts once the player is in: wait for the first two frames
    // (10 ms apart), which leaves the 1.49 s before the third to check and
    // pause.
    await waitFor(
      () => {
        expect(screen()).toContain("first-line");
        expect(screen()).toContain("a link");
      },
      { interval: 10 },
    );
    expect(
      fetched.some((url) =>
        url.endsWith(`/api/terminal-recordings/${RECORDING}`),
      ),
    ).toBe(true);
    expect(screen()).not.toContain("second-line");

    const toggle = dialog.querySelector("button[aria-pressed]")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // A speed change does not start a paused replay. At 8x, 450 ms is 3.6 s
    // of the recording, more than the gap: a pause that did not stop the
    // replay would show the second line within this wait.
    const speed = dialog.querySelector("select")!;
    fireEvent.change(speed, { target: { value: "8" } });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await wait(450);
    expect(screen()).not.toContain("second-line");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen()).toContain("second-line"), {
      interval: 10,
      timeout: 2000,
    });

    // The link is the second line's first word.
    clickCell(dialog, 2, 2);
    expect(writeText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    restoreMeasure();
    globalThis.fetch = realFetch;
    window.open = realOpen;
    window.confirm = realConfirm;
  }
});

it("turns Record terminals on with the version of a fresh read, once the switch has read the setting", async () => {
  let release!: () => void;
  const firstRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  let version = "v1";
  const puts: unknown[] = [];
  setApiShim(async (method, path, body) => {
    if (path === "/api/office/settings" && method === "GET") {
      if (reads++ === 0) await firstRead;
      return { name: null, version, recordTerminals: false };
    }
    if (path === "/api/office/settings" && method === "PUT") {
      puts.push(body);
      return undefined;
    }
    return { items: [], nextBefore: null };
  });
  const view = render(<AuditPane />);
  await act(async () => {});
  const box = view.container.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )!;
  // Not usable before the setting is known.
  expect(box.disabled).toBe(true);
  await act(async () => {
    release();
    await firstRead;
  });
  expect(box.disabled).toBe(false);
  expect(box.checked).toBe(false);
  // Task b2bfd028: the mark is in place, hidden, before any change.
  expect(savedMarkKind(box)).toBe("idle");
  // Another writer changed the settings since that read.
  version = "v2";
  await act(async () => {
    fireEvent.click(box);
  });
  await act(async () => {});
  expect(puts).toEqual([{ version: "v2", recordTerminals: true }]);
  expect(box.checked).toBe(true);
  expect(savedMarkKind(box)).toBe("saved");
  view.unmount();
});

it("shows why Record terminals did not save beside the switch, which stays off", async () => {
  setApiShim(async (method, path) => {
    if (path === "/api/office/settings" && method === "GET")
      return { name: null, version: "v1", recordTerminals: false };
    if (path === "/api/office/settings" && method === "PUT")
      throw new ApiError(500, "internal", "Disk full");
    return { items: [], nextBefore: null };
  });
  const view = render(<AuditPane />);
  await act(async () => {});
  const box = view.container.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )!;
  expect(box.disabled).toBe(false);
  await act(async () => {
    fireEvent.click(box);
  });
  await act(async () => {});
  expect(box.checked).toBe(false);
  expect(savedMarkKind(box)).toBe("error");
  expect(savedMarkOf(box).textContent).toBe("Disk full");
  view.unmount();
});
