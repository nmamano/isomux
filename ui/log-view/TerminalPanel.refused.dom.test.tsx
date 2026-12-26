// A terminal that the server refused to start says why, in the reader's
// language, and Restart takes the reason away. Any other end shows the exit
// code.

import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { setShim, shimEmit } = await import("./../ws.ts");
const { TerminalPanel } = await import("./TerminalPanel.tsx");
const { en } = await import("../../shared/i18n/en.ts");
const { msg } = await import("../../shared/i18n/log-message.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");

const AGENT = "agent-1";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("the end of a terminal", () => {
  it("shows the reason of a refusal in place of the exit code", async () => {
    const sent: { type: string }[] = [];
    setShim(
      (cmd) => sent.push(cmd),
      () => {},
    );
    const view = render(
      createElement(TerminalPanel, { agentId: AGENT, onClose: () => {} }),
    );
    await settle();
    const reason = en["systemEntries.hostMove.moving"];
    const exited = translatorFor("en").t("panels.terminal.shellExited", {
      code: 1,
    });
    const shown = () => [
      view.queryAllByText(reason).length,
      view.queryAllByText(exited).length,
    ];
    const exit = async (refused: boolean) => {
      act(() =>
        shimEmit({
          type: "terminal_exit",
          agentId: AGENT,
          exitCode: 1,
          ...(refused ? { reason: msg("systemEntries.hostMove.moving") } : {}),
        }),
      );
      await settle();
    };
    await exit(true);
    expect(shown()).toEqual([1, 0]);
    // The one in the notice comes after the one in the panel's header.
    fireEvent.click(
      view
        .getAllByRole("button", { name: en["panels.terminal.restart"] })
        .at(-1)!,
    );
    await settle();
    expect(sent.map((cmd) => cmd.type)).toContain("terminal_restart");
    expect(shown()).toEqual([0, 0]);
    await exit(false);
    expect(shown()).toEqual([0, 1]);
    view.unmount();
  });
});
