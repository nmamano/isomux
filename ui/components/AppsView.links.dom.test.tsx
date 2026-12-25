import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, fireEvent, render } = await import("@testing-library/react");
const { AppsView } = await import("./AppsView.tsx");
const { ChatLinksToBrowser } =
  await import("../log-view/chat-link-browser.tsx");
const { setApiShim } = await import("../api.ts");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { asDevice, IPHONE_HOME_SCREEN } =
  await import("../test-support/ios-home-screen.ts");
type AppListWire = import("../../shared/types.ts").AppListWire;

const apps: AppListWire[] = [
  {
    name: "short",
    url: "https://short.office.example",
    shortUrl: "https://office.example/short",
  },
  { name: "skills", url: "https://skills.office.example" },
  { name: "local" },
].map((app) => ({
  ...app,
  port: 21000,
  userId: "u1",
  username: "Owner",
  createdByAgentId: "creator",
  createdAt: 1,
  state: "running",
  restartCount: 0,
  canManage: false,
}));
setApiShim(async (method, path) => {
  if (method === "GET" && path === "/api/apps") return apps;
  throw new Error(`Unexpected request: ${method} ${path}`);
});
afterAll(() => setApiShim(null));

it("prints each preferred address and opens it from the name and address links", async () => {
  const view = render(
    onLanguage("en", <AppsView onClose={() => {}} />, {
      apps,
      appsLoaded: true,
    }),
  );
  await act(async () => {});
  const expected = [
    apps[0].shortUrl!,
    apps[1].url!,
    `http://${window.location.hostname}:21000/`,
  ];
  apps.forEach((app, index) => {
    const row = view.container.querySelector(`[data-app-row="${app.name}"]`)!;
    const address = Array.from(row.querySelectorAll("a")).find(
      (link) => link.textContent === expected[index],
    );
    expect(address?.getAttribute("href")).toBe(expected[index]);
    expect(
      view.getByRole("link", { name: app.name }).getAttribute("href"),
    ).toBe(expected[index]);
  });
  view.unmount();
});

// Safari does not hold the member's session (task 79beacd9), so the iPhone
// Home Screen office opens every app with the plain link, in the window where
// the member is signed in. An outside link asks for a browser there (task
// 7800e38b); an app's link does not, although `short` and `skills` are on
// hosts the office does not know as its own.
it("keeps every app link in the window in the iPhone Home Screen office", async () => {
  const undo = asDevice(IPHONE_HOME_SCREEN);
  const followed: string[] = [];
  const record = (e: Event) => {
    const link = (e.target as Element).closest("a");
    if (!e.defaultPrevented) followed.push(link?.getAttribute("href") ?? "");
    e.preventDefault();
  };
  window.addEventListener("click", record);
  try {
    const view = render(
      onLanguage(
        "en",
        <>
          <ChatLinksToBrowser />
          <AppsView onClose={() => {}} />
        </>,
        { apps, appsLoaded: true },
      ),
    );
    await act(async () => {});
    const expected = [
      apps[0].shortUrl!,
      apps[1].url!,
      `http://${window.location.hostname}:21000/`,
    ];
    apps.forEach((app, index) => {
      const row = view.container.querySelector(`[data-app-row="${app.name}"]`)!;
      const links = [...row.querySelectorAll("a")];
      // The picture, the name and the address.
      expect([app.name, links.length]).toEqual([app.name, 3]);
      followed.length = 0;
      for (const link of links) fireEvent.click(link);
      expect(followed).toEqual(links.map(() => expected[index]));
    });
    expect(
      document.body.querySelector("[data-open-links-sheet]") === null,
    ).toBe(true);
    view.unmount();
  } finally {
    window.removeEventListener("click", record);
    undo();
  }
});
