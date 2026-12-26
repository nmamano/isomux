// The pictures of a schedule run (task d94ab16e): a picture the agent posts
// shows; a picture it opens for itself shows only in its open step. The run
// view draws no "N steps" line, so the step is the call's card.

import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { CronjobRunView } = await import("./CronjobRunView.tsx");
const { StateCtx, StoreProvider, useAppState } = await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { cronjobRunStreamId } = await import("../../shared/types.ts");
type CronjobRun = import("../../shared/types.ts").CronjobRun;
type CronjobListWire = import("../../shared/types.ts").CronjobListWire;
type LogEntry = import("../../shared/types.ts").LogEntry;

const run = {
  id: "run1",
  cronjobId: "job1",
  cronjobName: "Nightly",
  trigger: "scheduled",
  status: "completed",
  startedAt: 1,
  endedAt: 2,
  errorReason: null,
  promptSnapshot: "p",
  agentTypeSnapshot: "claude",
  modelFamilySnapshot: "opus",
  effortSnapshot: "medium",
  cwdSnapshot: "~",
  permissionModeSnapshot: "bypassPermissions",
  rootSessionId: "sess-1",
  previewText: "",
} as unknown as CronjobRun;

const entry = (over: Partial<LogEntry>): LogEntry => ({
  id: "",
  agentId: cronjobRunStreamId(run.id),
  timestamp: 1,
  kind: "text",
  content: "",
  ...over,
});
const picture = (name: string) => [
  {
    filename: `${name}-hash.png`,
    originalName: `${name}.png`,
    mediaType: "image/png",
    size: 10,
  },
];
const entries: LogEntry[] = [
  entry({
    id: "f1",
    kind: "file-view",
    content: "posted.png",
    attachments: picture("posted"),
  }),
  entry({
    id: "c1",
    kind: "tool_call",
    content: "Read",
    metadata: { toolId: "t1", input: { file_path: "/tmp/STEP.png" } },
  }),
  entry({
    id: "r1",
    kind: "tool_result",
    metadata: { toolUseId: "t1" },
    attachments: picture("opened"),
  }),
  entry({ id: "x1", content: "Done." }),
];

setShim(() => {});
setApiShim(async () => ({ run, entries }));
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

function Page() {
  const state = useAppState();
  return (
    <StateCtx.Provider
      value={{
        ...state,
        hydrationEpoch: 1,
        cronjobs: [{ id: run.cronjobId, canManage: true } as CronjobListWire],
        cronjobRunsByJob: new Map([[run.cronjobId, [run]]]),
      }}
    >
      <CronjobRunView jobId={run.cronjobId} runId={run.id} onClose={() => {}} />
    </StateCtx.Provider>
  );
}

const pictures = (root: ParentNode) =>
  Array.from(root.querySelectorAll("img"))
    .map((img) => img.getAttribute("src") ?? "")
    .filter((src) => src.startsWith("/api/files/"))
    .map((src) => src.split("/").at(-1));

it("a run shows the posted picture, and an opened one only while its step is open", async () => {
  const view = render(
    <StoreProvider>
      <Page />
    </StoreProvider>,
  );
  await act(async () => {});
  const c = view.container;
  expect(c.textContent).toContain("Done.");
  expect(pictures(c)).toEqual(["posted-hash.png"]);
  const step = Array.from(c.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("STEP.png"),
  )!;
  fireEvent.click(step);
  expect(pictures(c)).toEqual(["posted-hash.png", "opened-hash.png"]);
  fireEvent.click(step);
  expect(pictures(c)).toEqual(["posted-hash.png"]);
  view.unmount();
});
