import { afterAll, afterEach, test, expect } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom";
setUpDomTestFile();
const { render, act } = await import("@testing-library/react");
const { ComputerPane } = await import("./ComputerPane");
const { setApiShim } = await import("../api");
type Status = import("../../shared/computer-protocol").MemberComputerStatus;
afterAll(() => setApiShim(null));

// The loading rule (AGENTS.md "UI rules", task 9ca885e0): the page keeps its
// layout while GET /api/me/computer is pending. The setup card, the
// connection card and its status list draw at once; the list holds one row
// where the answer goes, and Generate key is drawn but disabled until the
// status arrives.

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

function shape(view: ReturnType<typeof render>) {
  const list = view.queryByTestId("computer-state");
  const pair = view.queryByTestId("computer-pair") as HTMLButtonElement | null;
  return {
    download: view.container.querySelectorAll(
      'a[href="/api/me/computer/companion.exe"]',
    ).length,
    headings: view.container.querySelectorAll("h4").length,
    rows: list ? list.children.length : -1,
    pair: pair ? (pair.disabled ? "disabled" : "enabled") : "absent",
  };
}

test("the page draws its cards while the status loads and keeps them when it arrives", async () => {
  let release!: (status: Status) => void;
  const pending = new Promise<Status>((resolve) => (release = resolve));
  let gets = 0;
  setApiShim(async (method) => {
    if (method !== "GET") throw new Error(`unexpected ${method}`);
    gets++;
    return pending;
  });
  const view = render(<ComputerPane />);
  unmount = view.unmount;
  await act(async () => {});
  // Enabling condition: the status request was sent and is still pending.
  expect(gets).toBe(1);
  const loading = shape(view);
  expect(loading).toEqual({
    download: 1,
    headings: 2,
    rows: 1,
    pair: "disabled",
  });
  expect(view.queryAllByTestId("computer-row")).toHaveLength(0);

  await act(async () => release({ computers: [] }));
  expect(shape(view)).toEqual({ ...loading, pair: "enabled" });
});

test("a failed status read keeps the cards, the one row and a disabled Generate key", async () => {
  setApiShim(async () => {
    throw new Error("fixture failure");
  });
  const view = render(<ComputerPane />);
  unmount = view.unmount;
  await act(async () => {});
  expect(view.queryAllByRole("alert")).toHaveLength(1);
  expect(shape(view)).toEqual({
    download: 1,
    headings: 2,
    rows: 1,
    pair: "disabled",
  });
});

test("the loading row is as tall as a paired computer's row, so the first answer moves nothing", async () => {
  let release!: (status: Status) => void;
  const pending = new Promise<Status>((resolve) => (release = resolve));
  setApiShim(async () => pending);
  const view = render(<ComputerPane />);
  unmount = view.unmount;
  await act(async () => {});
  const list = view.getByTestId("computer-state");
  expect(list.children).toHaveLength(1);
  const loadingRow = list.children[0] as HTMLElement;
  // happy-dom has no layout: compare the declared row height.
  const loadingMin = loadingRow.style.minHeight;
  expect(loadingMin).not.toBe("");

  await act(async () =>
    release({
      computers: [{ id: "desk", name: "Desk", pairedAt: 0, online: true }],
    }),
  );
  const rows = view.getAllByTestId("computer-row");
  expect(rows).toHaveLength(1);
  // The row holds its Unpair button, the reason it is taller than text.
  expect(
    rows[0].querySelectorAll('[data-testid="computer-revoke"]'),
  ).toHaveLength(1);
  expect(rows[0].style.minHeight).toBe(loadingMin);
});

// Task b9cbda78: an out-of-date companion is named in a notice, as an
// out-of-date browser extension is in the Browser Use pane.
test("the update notice names each out-of-date computer and only those", async () => {
  let status: Status = {
    computers: [
      { id: "desk", name: "Desk", pairedAt: 0, online: true, outdated: true },
      {
        id: "laptop",
        name: "Work laptop",
        pairedAt: 0,
        online: true,
        outdated: false,
      },
      { id: "den", name: "Den PC", pairedAt: 0, online: false, outdated: true },
    ],
  };
  setApiShim(async () => status);
  const view = render(<ComputerPane />);
  await act(async () => {});
  const notice = view.getByTestId("computer-update");
  expect(notice.textContent).toContain("Desk");
  expect(notice.textContent).toContain("Den PC");
  expect(notice.textContent).not.toContain("Work laptop");
  view.unmount();

  status = {
    computers: status.computers.map((c) => ({ ...c, outdated: false })),
  };
  const current = render(<ComputerPane />);
  unmount = current.unmount;
  await act(async () => {});
  // Precondition: the pane rendered the computers.
  expect(current.getAllByTestId("computer-row")).toHaveLength(3);
  expect(current.queryByTestId("computer-update")).toBeNull();
});

// Nil's sign-off note on task 545c377a: the download for the member's OS
// stands out. Which OS a browser reports is the table in
// ui/browser-name.test.ts; this proves the pane reads the navigator, marks
// the matching link, and that the mark is the look (one label colour for the
// marked links, another for the rest; happy-dom drops the secondary fill, a
// color-mix). An unknown OS keeps both marked, as before.
test("the download for the member's OS is highlighted, and both when the OS is unknown", async () => {
  const WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
  const MAC =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const LINUX =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
  setApiShim(async () => ({ computers: [] }));
  const keys = ["userAgent", "platform", "maxTouchPoints"] as const;
  const descriptors = Object.getOwnPropertyDescriptors(navigator);
  const seen: Record<string, { exe: string; mac: string }> = {};
  try {
    for (const [name, userAgent, platform] of [
      ["windows", WINDOWS, "Win32"],
      ["mac", MAC, "MacIntel"],
      ["linux", LINUX, "Linux x86_64"],
    ] as const) {
      const values = { userAgent, platform, maxTouchPoints: 0 };
      for (const key of keys)
        Object.defineProperty(navigator, key, {
          configurable: true,
          value: values[key],
        });
      const view = render(<ComputerPane />);
      await act(async () => {});
      const link = (href: string) =>
        view.container.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
      const exe = link("/api/me/computer/companion.exe");
      const mac = link("/api/me/computer/companion-mac.zip");
      // Precondition: both downloads are drawn.
      expect([exe === null, mac === null]).toEqual([false, false]);
      seen[name] = {
        exe: `${exe!.dataset.highlighted}|${exe!.style.color}`,
        mac: `${mac!.dataset.highlighted}|${mac!.style.color}`,
      };
      view.unmount();
    }
  } finally {
    for (const key of keys) {
      if (descriptors[key])
        Object.defineProperty(navigator, key, descriptors[key]);
      else Reflect.deleteProperty(navigator, key);
    }
  }
  const marked = (look: string) => look.split("|")[0];
  const colour = (look: string) => look.split("|")[1];
  expect(
    Object.values(seen).map((s) => [marked(s.exe), marked(s.mac)]),
  ).toEqual([
    ["true", "false"],
    ["false", "true"],
    ["true", "true"],
  ]);
  // The mark is the look: every marked link has the one colour, the others another.
  const on = colour(seen.linux!.exe);
  expect(colour(seen.linux!.mac)).toBe(on);
  expect(colour(seen.windows!.exe)).toBe(on);
  expect(colour(seen.mac!.mac)).toBe(on);
  expect(colour(seen.windows!.mac)).not.toBe(on);
  expect(colour(seen.mac!.exe)).not.toBe(on);
  expect(colour(seen.windows!.mac)).not.toBe("");
});
