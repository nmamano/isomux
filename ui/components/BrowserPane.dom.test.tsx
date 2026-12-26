import { afterAll, afterEach, test, expect } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom";
setUpDomTestFile();
const { render, fireEvent, act } = await import("@testing-library/react");
const { BrowserPane } = await import("./BrowserPane");
const { CHROME_WEB_STORE_URL } =
  await import("../../shared/browser-extension-protocol");
const { setApiShim } = await import("../api");
const { onLanguage } = await import("../test-support/language-fixture");
const { translatorFor } = await import("../../shared/i18n/translate");
const { dataChips, expectValueAsData, textOutsideData } =
  await import("../test-support/data-values.ts");
afterAll(() => setApiShim(null));

test("Chrome pairing adds named browsers; each one unpairs through its own self route", async () => {
  // The name field starts with the browser the member is on.
  const originalAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  const originalPlatform = Object.getOwnPropertyDescriptor(
    navigator,
    "platform",
  );
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  });
  Object.defineProperty(navigator, "platform", {
    configurable: true,
    value: "Win32",
  });
  const prefill = translatorFor("en").t("browser.defaultName", {
    browser: "Chrome",
    os: "Windows",
  });
  type Status =
    import("../../shared/browser-extension-protocol").MemberBrowserStatus;
  let status: Status = {
    paired: false,
    online: false,
    member: { id: "self", name: "Fixture member" },
    version: "0.1.0",
    browsers: [],
  };
  const writes: unknown[] = [];
  setApiShim(async (method, path, body) => {
    if (method === "GET") return status;
    writes.push([method, path, body]);
    if (method === "DELETE") {
      const browsers = status.browsers.filter(
        (b) => path !== `/api/me/browser/browsers/${b.id}`,
      );
      status = {
        ...status,
        browsers,
        paired: browsers.length > 0,
        online: browsers.some((b) => b.online),
      };
    }
    if (method === "POST")
      return { code: "fixture-code", expiresAt: Date.now() + 300000 };
  });
  const view = render(<BrowserPane />);
  await act(async () => {});
  expect(view.queryAllByTestId("browser-row")).toHaveLength(0);
  expect(writes).toHaveLength(0);
  expect((view.getByTestId("browser-name") as HTMLInputElement).value).toBe(
    prefill,
  );
  await act(async () =>
    fireEvent.change(view.getByTestId("browser-name"), {
      target: { value: "Work laptop" },
    }),
  );
  await act(async () => fireEvent.click(view.getByTestId("browser-pair")));
  expect(writes).toEqual([
    ["POST", "/api/me/browser/pair", { name: "Work laptop" }],
  ]);
  expect((view.getByTestId("browser-name") as HTMLInputElement).value).toBe(
    prefill,
  );
  expect((view.getByTestId("browser-code") as HTMLInputElement).value).toBe(
    "fixture-code",
  );
  expect((view.getByTestId("browser-code") as HTMLInputElement).type).toBe(
    "password",
  );
  view.unmount();
  status = {
    ...status,
    paired: true,
    online: true,
    browsers: [
      {
        id: "laptop",
        name: "Work laptop",
        pairedAt: 0,
        online: true,
        outdated: false,
        reloadable: false,
        agentTabs: null,
      },
      {
        id: "desk",
        name: "Desk",
        pairedAt: null,
        online: false,
        outdated: false,
        reloadable: false,
        agentTabs: null,
      },
    ],
  };
  const paired = render(<BrowserPane />);
  await act(async () => {});
  expect(paired.getByTestId("browser-state").dataset.online).toBe("true");
  const rows = paired.getAllByTestId("browser-row");
  expect(rows.map((r) => r.dataset.online)).toEqual(["true", "false"]);
  expect(rows[0].textContent).toContain("Work laptop");
  expect(rows[1].textContent).toContain("Desk");
  // A paired member still creates codes the same way; no replace flag.
  await act(async () => fireEvent.click(paired.getByTestId("browser-pair")));
  expect(writes.at(-1)).toEqual([
    "POST",
    "/api/me/browser/pair",
    { name: prefill },
  ]);
  // Unpair asks first (task c6589760): the first click arms it.
  const unpair = paired.getAllByTestId("browser-revoke")[0];
  const before = writes.length;
  await act(async () => fireEvent.click(unpair));
  expect(writes).toHaveLength(before);
  expect(unpair.hasAttribute("data-confirm-armed")).toBe(true);
  await act(async () => fireEvent.click(unpair));
  expect(writes).toHaveLength(before + 1);
  expect(writes.at(-1)).toEqual([
    "DELETE",
    "/api/me/browser/browsers/laptop",
    undefined,
  ]);
  expect(
    paired.getAllByTestId("browser-row").map((r) => r.dataset.online),
  ).toEqual(["false"]);
  expect(paired.getByTestId("browser-state").dataset.paired).toBe("true");
  paired.unmount();
  // The pane reads the member's language.
  for (const language of ["en", "es"] as const) {
    const translated = render(onLanguage(language, <BrowserPane />));
    await act(async () => {});
    expect(translated.getByTestId("browser-pair").textContent).toBe(
      translatorFor(language).t("browser.generate"),
    );
    translated.unmount();
  }
  for (const [key, original] of [
    ["userAgent", originalAgent],
    ["platform", originalPlatform],
  ] as const) {
    if (original) Object.defineProperty(navigator, key, original);
    else delete (navigator as unknown as Record<string, unknown>)[key];
  }
});

test("the extensions step copies the Chrome address it names", async () => {
  setApiShim(async () => ({
    paired: false,
    online: false,
    member: { id: "self", name: "Fixture member" },
    browsers: [],
    version: "0.1.0",
  }));
  const copied: string[] = [];
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  try {
    const view = render(<BrowserPane />);
    await act(async () => {});
    const button = view.getByTestId("browser-extensions-copy");
    const step = button.closest("li")!;
    const before = button.textContent;
    await act(async () => fireEvent.click(button));
    expect(copied).toHaveLength(1);
    const [address] = copied;
    expect(address.startsWith("chrome://")).toBe(true);
    expect(button.textContent).not.toBe(before);
    // The step names the address it copies, as a value (task 419dcb70).
    expectValueAsData(step, address);
    view.unmount();
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
});

// Task 825bb286: Reload in chrome://extensions keeps the old files, so the
// pane names each out-of-date browser and links the new package.
test("an out-of-date browser gets an update notice with the download; up-to-date browsers get none", async () => {
  type Status =
    import("../../shared/browser-extension-protocol").MemberBrowserStatus;
  let status: Status = {
    paired: true,
    online: true,
    member: { id: "self", name: "Fixture member" },
    version: "0.4.5",
    browsers: [
      {
        id: "laptop",
        name: "Work laptop",
        pairedAt: 0,
        online: true,
        package: "0.4.5",
        outdated: false,
        reloadable: false,
        agentTabs: null,
      },
      {
        id: "desk",
        name: "Desk",
        pairedAt: 0,
        online: true,
        package: null,
        outdated: true,
        reloadable: false,
        agentTabs: null,
      },
    ],
  };
  setApiShim(async () => status);
  const view = render(<BrowserPane />);
  await act(async () => {});
  const notice = view.getByTestId("browser-update");
  expect(notice.textContent).toContain("Desk");
  expect(notice.textContent).not.toContain("Work laptop");
  const link = notice.querySelector<HTMLAnchorElement>(
    'a[href="/api/me/browser/extension.zip"]',
  );
  expect(link).not.toBeNull();
  expect(link!.hasAttribute("download")).toBe(true);
  expect(link!.textContent).toContain("0.4.5");
  view.unmount();
  status = {
    ...status,
    browsers: status.browsers.map((b) => ({
      ...b,
      package: "0.4.5",
      outdated: false,
      agentTabs: null,
    })),
  };
  const current = render(<BrowserPane />);
  await act(async () => {});
  // Precondition: the pane rendered the browsers.
  expect(current.getAllByTestId("browser-row")).toHaveLength(2);
  expect(current.queryByTestId("browser-update")).toBeNull();
  current.unmount();
});

// Task 419dcb70: each out-of-date browser's name is a value of its own in
// the notice; the list between them stays words. Task 40e8b78a: a store
// install is not in it, because Chrome updates that one by itself.
test("the update notice shows each out-of-date browser's name as a value", async () => {
  const browser = (id: string, name: string, store: boolean) => ({
    id,
    name,
    pairedAt: 0,
    online: true,
    package: null,
    outdated: true,
    reloadable: false,
    agentTabs: null,
    store,
  });
  setApiShim(async () => ({
    paired: true,
    online: true,
    member: { id: "self", name: "Fixture member" },
    version: "0.4.5",
    browsers: [
      browser("desk", "Desk", false),
      browser("home", "Home", true),
      browser("lab", "Lab PC", false),
      browser("kiosk", "Kiosk", true),
    ],
  }));
  const view = render(<BrowserPane />);
  await act(async () => {});
  const notice = view.getByTestId("browser-update");
  const line = expectValueAsData(notice, "Desk");
  expect(dataChips(line)).toEqual(["Desk", "Lab PC"]);
  expect(textOutsideData(line)).toContain(",");
  expect(dataChips(notice)).toEqual(["Desk", "Lab PC"]);
  view.unmount();
});

// Task f8d05b49: on the iPhone Home Screen office a download link opened the
// iOS file preview, which has no way back. Both extension downloads (the
// update notice and the setup step) stay in the office there: they fetch the
// package and open the share sheet under its file name.
test("on the iPhone Home Screen office, each extension download opens the share sheet", async () => {
  const { asDevice, IPHONE_HOME_SCREEN, stubShareSheet } =
    await import("../test-support/ios-home-screen");
  const { resetHomeScreenDownloadCache } =
    await import("../home-screen-download");
  resetHomeScreenDownloadCache();
  setApiShim(async () => ({
    paired: true,
    online: true,
    member: { id: "self", name: "Fixture member" },
    version: "0.4.5",
    browsers: [
      {
        id: "desk",
        name: "Desk",
        pairedAt: 0,
        online: true,
        package: null,
        outdated: true,
        reloadable: false,
        agentTabs: null,
      },
    ],
  }));
  const undoDevice = asDevice(IPHONE_HOME_SCREEN);
  const sheet = stubShareSheet("zip bytes", "application/zip");
  const view = render(<BrowserPane />);
  const prevented: boolean[] = [];
  // Read after the link's own handler, then stop happy-dom from following it.
  const record = (e: Event) => {
    prevented.push(e.defaultPrevented);
    e.preventDefault();
  };
  view.container.addEventListener("click", record);
  try {
    await act(async () => {});
    const links = [
      ...view.container.querySelectorAll<HTMLAnchorElement>(
        'a[href="/api/me/browser/extension.zip"]',
      ),
    ];
    // Precondition: the update notice and the setup step both rendered.
    expect(links).toHaveLength(2);
    expect(
      links.filter((l) => l.closest('[data-testid="browser-update"]')).length,
    ).toBe(1);
    for (const link of links) {
      fireEvent.click(link);
      await act(async () => {
        for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
      });
    }
    expect(prevented).toEqual([true, true]);
    // The second link shares the package the first one fetched.
    expect(sheet.fetches).toEqual(["/api/me/browser/extension.zip"]);
    expect(sheet.shares.map((s) => s.files?.map((f) => f.name))).toEqual([
      ["isomux-browser.zip"],
      ["isomux-browser.zip"],
    ]);
  } finally {
    view.container.removeEventListener("click", record);
    view.unmount();
    sheet.undo();
    undoDevice();
  }
});

// Task 2f43d351: a browser whose extension has newer files in place gets a
// Reload in the update notice, which asks the office to reload it.
test("each reloadable browser gets a Reload that posts its own reload route", async () => {
  type Status =
    import("../../shared/browser-extension-protocol").MemberBrowserStatus;
  const browser = (id: string, name: string, reloadable: boolean) => ({
    id,
    name,
    pairedAt: 0,
    online: true,
    package: "0.6.0",
    outdated: true,
    reloadable,
    agentTabs: null,
  });
  let status: Status = {
    paired: true,
    online: true,
    member: { id: "self", name: "Fixture member" },
    version: "0.7.0",
    browsers: [
      browser("laptop", "Work laptop", true),
      browser("desk", "Desk", false),
    ],
  };
  const writes: unknown[] = [];
  setApiShim(async (method, path) => {
    if (method === "GET") return status;
    writes.push([method, path]);
  });
  const view = render(<BrowserPane />);
  await act(async () => {});
  const notice = view.getByTestId("browser-update");
  // Precondition: both browsers are named as out of date.
  expect(notice.textContent).toContain("Desk");
  // Desk still needs the new files: the download stays.
  expect(
    notice.querySelector('a[href="/api/me/browser/extension.zip"]'),
  ).not.toBeNull();
  const buttons = view.queryAllByTestId("browser-reload");
  expect(buttons).toHaveLength(1);
  expect(notice.contains(buttons[0])).toBe(true);
  expect(writes).toEqual([]);
  await act(async () => fireEvent.click(buttons[0]));
  expect(writes).toEqual([["POST", "/api/me/browser/browsers/laptop/reload"]]);
  view.unmount();
  // With two, each button names its browser.
  status = {
    ...status,
    browsers: [
      browser("laptop", "Work laptop", true),
      browser("desk", "Desk", true),
    ],
  };
  const both = render(<BrowserPane />);
  await act(async () => {});
  const two = both.getAllByTestId("browser-reload");
  // Every out-of-date browser has its files in place: no download.
  expect(
    both
      .getByTestId("browser-update")
      .querySelector('a[href="/api/me/browser/extension.zip"]'),
  ).toBeNull();
  expect(
    two.map((b) => [
      b.textContent.includes("Work laptop"),
      b.textContent.includes("Desk"),
    ]),
  ).toEqual([
    [true, false],
    [false, true],
  ]);
  await act(async () => fireEvent.click(two[1]));
  expect(writes.at(-1)).toEqual([
    "POST",
    "/api/me/browser/browsers/desk/reload",
  ]);
  both.unmount();
  // None reloadable: no Reload.
  status = {
    ...status,
    browsers: [browser("laptop", "Work laptop", false)],
  };
  const none = render(<BrowserPane />);
  await act(async () => {});
  expect(none.getByTestId("browser-update")).toBeTruthy();
  expect(none.queryAllByTestId("browser-reload")).toHaveLength(0);
  none.unmount();
});

// Task 40e8b78a: Chrome updates a store install by itself and the member can do
// nothing about it, so the pane shows no notice for one.
test("an out-of-date store browser gets no notice; an unpacked one beside it keeps its download or Reload", async () => {
  type Status =
    import("../../shared/browser-extension-protocol").MemberBrowserStatus;
  // A browser with its newer files in place is reloadable, and the pane then
  // drops the download for it; so the download is checked without them.
  const browser = (
    id: string,
    name: string,
    store: boolean,
    reloadable = false,
  ) => ({
    id,
    name,
    pairedAt: 0,
    online: true,
    package: "0.6.0",
    outdated: true,
    reloadable,
    store,
    agentTabs: null,
  });
  const pane = async (...browsers: Status["browsers"]) => {
    setApiShim(async () => ({
      paired: true,
      online: true,
      member: { id: "self", name: "Fixture member" },
      version: "0.7.0",
      browsers,
    }));
    const view = render(<BrowserPane />);
    await act(async () => {});
    const notice = view.queryByTestId("browser-update");
    const result = {
      rows: view.getAllByTestId("browser-row").length,
      names: notice && dataChips(notice),
      zip: !!notice?.querySelector('a[href="/api/me/browser/extension.zip"]'),
      reloads: view.queryAllByTestId("browser-reload").length,
    };
    view.unmount();
    return result;
  };
  const none = { names: null, zip: false, reloads: 0 };
  const kiosk = browser("kiosk", "Kiosk", true);
  // Keyed on store only: a reloadable store browser gets no Reload either.
  const kioskFiles = browser("kiosk", "Kiosk", true, true);
  const desk = browser("desk", "Desk", false);
  const deskFiles = browser("desk", "Desk", false, true);
  expect(await pane(kiosk)).toEqual({ rows: 1, ...none });
  expect(await pane(kioskFiles)).toEqual({ rows: 1, ...none });
  expect(await pane(kiosk, desk)).toEqual({
    rows: 2,
    names: ["Desk"],
    zip: true,
    reloads: 0,
  });
  expect(await pane(kioskFiles, deskFiles)).toEqual({
    rows: 2,
    names: ["Desk"],
    zip: false,
    reloads: 1,
  });
});

// Tasks 328ef745, 8d8c95f0: the setup offers one way at a time. With a store
// listing that is the store install, with the only primary button, and the ZIP
// steps wait in a closed fold with the move from an old ZIP install. Without
// one the ZIP steps are the only way, so they are open and primary. Chrome's
// history warning is explained once, in the step where Chrome shows it.
test("the setup shows the store install with the ZIP steps folded, or the ZIP steps alone without a listing", async () => {
  const listing =
    "https://chromewebstore.google.com/detail/isomux-browser/abcdefghijklmnopabcdefghijklmnop";
  const { t } = translatorFor("en");
  const status = {
    paired: false,
    online: false,
    member: { id: "self", name: "Fixture member" },
    version: "0.7.0",
    browsers: [],
  };
  const setup = async (storeUrl?: string) => {
    setApiShim(async () => ({ ...status, ...(storeUrl ? { storeUrl } : {}) }));
    const view = render(<BrowserPane />);
    unmountLoad = view.unmount;
    await act(async () => {});
    const zips = view.container.querySelectorAll<HTMLAnchorElement>(
      'a[href="/api/me/browser/extension.zip"]',
    );
    expect(zips.length).toBe(1);
    const card = zips[0]!.closest("h4 ~ *")!.parentElement!;
    const notes = [...card.querySelectorAll("li")].filter((li) =>
      li.textContent.includes(t("browser.permission")),
    );
    return {
      card,
      zip: zips[0]!,
      stores: card.querySelectorAll<HTMLAnchorElement>(`a[href="${listing}"]`),
      folds: card.querySelectorAll("details"),
      notes,
      // The note shows once in the card, in a step.
      noteCount: card.textContent.split(t("browser.permission")).length - 1,
      trustCount:
        card.textContent.split(t("integrations.browser.storeTrust")).length - 1,
    };
  };

  const withStore = await setup(listing);
  expect(withStore.stores.length).toBe(1);
  const store = withStore.stores[0]!;
  expect(store.target).toBe("_blank");
  expect(withStore.folds.length).toBe(1);
  const fold = withStore.folds[0]!;
  expect(fold.open).toBe(false);
  expect(fold.contains(withStore.zip)).toBe(true);
  expect(fold.contains(store)).toBe(false);
  // The line that opens the fold is not empty, and holds no step.
  const summary = fold.querySelector("summary");
  expect(summary?.textContent ?? "").not.toBe("");
  expect(summary!.contains(withStore.zip)).toBe(false);
  // The move from an old ZIP install is in the fold, its address a value.
  expect(dataChips(fold)).toEqual([
    "chrome://extensions",
    "chrome://extensions",
  ]);
  expect(textOutsideData(fold)).not.toContain("chrome://");
  // One primary button: the store install.
  const primary = store.style.color;
  expect(primary).not.toBe("");
  expect(withStore.zip.style.color).not.toBe(primary);
  expect([withStore.noteCount, withStore.notes.length]).toEqual([1, 1]);
  expect(withStore.notes[0]!.contains(store)).toBe(true);
  // Chrome's "not trusted" warning is about the store install: its line is in
  // that step, between the button and the history note.
  expect(withStore.trustCount).toBe(1);
  const storeStep = withStore.notes[0]!.textContent;
  const trustAt = storeStep.indexOf(t("integrations.browser.storeTrust"));
  expect(trustAt).toBeGreaterThan(storeStep.indexOf(store.textContent));
  expect(trustAt).toBeLessThan(storeStep.indexOf(t("browser.permission")));
  unmountLoad?.();

  const zipOnly = await setup();
  expect(zipOnly.stores.length).toBe(0);
  expect(zipOnly.folds.length).toBe(0);
  expect(zipOnly.zip.style.color).toBe(primary);
  expect([zipOnly.noteCount, zipOnly.notes.length]).toEqual([1, 1]);
  expect(zipOnly.trustCount).toBe(0);
  expect(zipOnly.notes[0]!.textContent).toContain(t("browser.load"));
});

// The loading rule (AGENTS.md "UI rules", task 0198446d): the page keeps its
// layout while GET /api/me/browser is pending. The hints, the setup card and
// the connection card draw at once; the status list holds one row where the
// answer goes, and Generate code is drawn but disabled until the status
// arrives.
type LoadStatus =
  import("../../shared/browser-extension-protocol").MemberBrowserStatus;
const noBrowsers: LoadStatus = {
  paired: false,
  online: false,
  member: { id: "self", name: "Fixture member" },
  version: "0.9.0",
  browsers: [],
  // As the server sends it, so the loading layout matches the answer's.
  ...(CHROME_WEB_STORE_URL ? { storeUrl: CHROME_WEB_STORE_URL } : {}),
};
const oneBrowser: LoadStatus = {
  ...noBrowsers,
  paired: true,
  online: true,
  browsers: [
    {
      id: "desk",
      name: "Desk",
      pairedAt: 0,
      online: true,
      outdated: false,
      reloadable: false,
      agentTabs: null,
    },
  ],
};
let unmountLoad: (() => void) | undefined;
afterEach(() => {
  unmountLoad?.();
  unmountLoad = undefined;
});

function loadShape(view: ReturnType<typeof render>) {
  const list = view.queryByTestId("browser-state");
  const pair = view.queryByTestId("browser-pair") as HTMLButtonElement | null;
  return {
    headings: view.container.querySelectorAll("h4").length,
    paragraphs: view.container.querySelectorAll("p:not([role=alert])").length,
    steps: view.container.querySelectorAll("ol > li").length,
    folds: view.container.querySelectorAll("details:not([open])").length,
    download: view.container.querySelectorAll(
      'a[href="/api/me/browser/extension.zip"]',
    ).length,
    office: view.queryAllByTestId("browser-office").length,
    name: view.queryAllByTestId("browser-name").length,
    rows: list ? list.children.length : -1,
    pair: pair ? (pair.disabled ? "disabled" : "enabled") : "absent",
  };
}

function pendingStatus() {
  let release!: (status: LoadStatus) => void;
  const pending = new Promise<LoadStatus>((resolve) => (release = resolve));
  let gets = 0;
  setApiShim(async (method) => {
    if (method !== "GET") throw new Error(`unexpected ${method}`);
    gets++;
    return pending;
  });
  return { release: (s: LoadStatus) => release(s), gets: () => gets };
}

test("the page draws its cards while the status loads and keeps them when it arrives", async () => {
  const status = pendingStatus();
  const view = render(<BrowserPane />);
  unmountLoad = view.unmount;
  await act(async () => {});
  // Enabling condition: the status request was sent and is still pending.
  expect(status.gets()).toBe(1);
  const loading = loadShape(view);
  expect(loading).toEqual({
    // The setup card and the connection card.
    headings: 2,
    paragraphs: loading.paragraphs,
    steps: loading.steps,
    // The ZIP steps, folded while the status loads too.
    folds: 1,
    download: 1,
    office: 1,
    name: 1,
    rows: 1,
    pair: "disabled",
  });
  expect(loading.steps).toBeGreaterThan(0);
  expect(view.queryAllByTestId("browser-row")).toHaveLength(0);

  await act(async () => status.release(noBrowsers));
  // Enabling condition: the answer was drawn (Generate code turned on).
  expect(loadShape(view)).toEqual({ ...loading, pair: "enabled" });
});

test("a failed status read keeps the cards, the one row and a disabled Generate code", async () => {
  setApiShim(async () => {
    throw new Error("fixture failure");
  });
  const view = render(<BrowserPane />);
  unmountLoad = view.unmount;
  await act(async () => {});
  expect(view.queryAllByRole("alert")).toHaveLength(1);
  const failed = loadShape(view);
  expect(failed).toEqual({
    headings: 2,
    paragraphs: failed.paragraphs,
    steps: failed.steps,
    folds: 1,
    download: 1,
    office: 1,
    name: 1,
    rows: 1,
    pair: "disabled",
  });
  expect(failed.steps).toBeGreaterThan(0);
});

test("the loading row is as tall as the row that replaces it, with or without a browser", async () => {
  for (const answer of [noBrowsers, oneBrowser]) {
    const status = pendingStatus();
    const view = render(<BrowserPane />);
    await act(async () => {});
    const list = view.getByTestId("browser-state");
    expect(list.children).toHaveLength(1);
    // happy-dom has no layout: compare the declared row height.
    const loadingMin = (list.children[0] as HTMLElement).style.minHeight;
    expect(loadingMin).not.toBe("");

    await act(async () => status.release(answer));
    expect(list.children).toHaveLength(1);
    const row = list.children[0] as HTMLElement;
    // Enabling condition: the row is the answer, not the loading row.
    expect([
      row.dataset.testid ?? "text",
      row.querySelectorAll('[data-testid="browser-revoke"]').length,
    ]).toEqual(answer.browsers.length ? ["browser-row", 1] : ["text", 0]);
    expect(row.style.minHeight).toBe(loadingMin);
    view.unmount();
  }
});

// Task a17d674e (Nil at sign-off): the out-of-date notice sits in the
// connection card, directly under the browser list, so nothing above it
// moves when the status arrives.
test("an out-of-date browser's notice draws under the browser list; nothing before the list changes", async () => {
  const outdated: LoadStatus = {
    ...oneBrowser,
    browsers: [{ ...oneBrowser.browsers[0]!, outdated: true }],
  };
  const status = pendingStatus();
  const view = render(<BrowserPane />);
  unmountLoad = view.unmount;
  await act(async () => {});
  // Every element that ends before the browser list, as a layout key (the
  // owner name may change from the signed-in member to the answer's).
  const before = () => {
    const list = view.getByTestId("browser-state");
    return [...view.container.querySelectorAll("*")]
      .filter(
        (el) =>
          !el.contains(list) &&
          !!(
            el.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
      )
      .map(
        (el) =>
          `${el.tagName}|${el.getAttribute("data-testid") ?? ""}|${el.children.length}`,
      );
  };
  const loading = before();
  // Enabling condition: the setup card (store and ZIP steps) is drawn above
  // the list.
  expect(loading.filter((k) => k.startsWith("OL|")).length).toBe(2);

  await act(async () => status.release(outdated));
  const notices = view.queryAllByTestId("browser-update");
  expect(notices.length).toBe(1);
  expect(before()).toEqual(loading);
  expect(
    notices[0]!.previousElementSibling?.getAttribute("data-testid") ?? "none",
  ).toBe("browser-state");
});
