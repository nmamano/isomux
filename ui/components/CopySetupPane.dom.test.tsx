// Settings > "Finish the copy" (task 63490736), the page:
// - a value typed in a row goes to the route of its owner, once, and the page
//   does not keep it;
// - a row that is done stays in its place until the page opens again;
// - Skip and Turn on act on the row they are in;
// - the row of an app that was public in the old office says so;
// - a webhook that is turned on shows its new address and secret;
// - an MCP server is saved with what the copy knows of it;
// - an owner sees how much each other member has left;
// - the menu has the page only while there is something on it.
// Which rows there are is the server's: server/office-copy-rows.test.ts.
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { expectMasked } = await import("../test-support/masked.ts");
const { settingsReportsApi } =
  await import("../test-support/settings-reports-fixture.ts");
const { setApiShim, ApiError } = await import("../api.ts");
const { en } = await import("../../shared/i18n/en.ts");
const { CopySetupPane, heldRows } = await import("./CopySetupPane.tsx");
const { UserSettingsView } = await import("./UserSettingsView.tsx");
import type { CopyRow, CopySetupRes } from "../../shared/office-copy.ts";

const ME = { kind: "user", userId: "u1" } as const;
const OFFICE = { kind: "office" } as const;
const secret: CopyRow = {
  id: "secret:u1:TOKEN",
  kind: "secret",
  owner: ME,
  name: "TOKEN",
};
const variable: CopyRow = {
  id: "variable:office:OFFICE_VAR",
  kind: "variable",
  owner: OFFICE,
  name: "OFFICE_VAR",
};
const job: CopyRow = {
  id: "schedule:s1",
  kind: "schedule",
  owner: ME,
  name: "Report",
  target: "s1",
};
const hook: CopyRow = {
  id: "webhook:w1",
  kind: "webhook",
  owner: ME,
  name: "builds",
  target: "w1",
};
const server = (mcp: Partial<NonNullable<CopyRow["mcp"]>>): CopyRow => ({
  id: "mcp-server:u1:tracker",
  kind: "mcp-server",
  owner: ME,
  name: "tracker",
  mcp: {
    name: "tracker",
    origin: "https://mcp.example.com",
    secret: null,
    ...mcp,
  },
});
const mail: CopyRow = {
  id: "mail:office:",
  kind: "mail",
  owner: OFFICE,
  name: "",
};
const EMPTY: CopySetupRes = { rows: [], members: [], setAside: [], cut: [] };

let answer: CopySetupRes = EMPTY;
let writes: { method: string; path: string; body: unknown }[] = [];
// The write ends the row, or fails.
let ends: string | InstanceType<typeof ApiError> | null = null;
// What a write answers, by "<method> <path>"; an error is thrown.
let answers: Record<string, unknown> = {};
beforeEach(() => {
  answer = EMPTY;
  writes = [];
  ends = null;
  answers = {};
  setApiShim(async (method, path, body) => {
    if (method === "GET" && path === "/api/copy-setup") return answer;
    if (method === "GET") return settingsReportsApi(method, path, body);
    writes.push({ method, path, body });
    if (ends instanceof ApiError) throw ends;
    answer = { ...answer, rows: answer.rows.filter((r) => r.id !== ends) };
    const said = answers[`${method} ${path}`] ?? {};
    if (said instanceof ApiError) throw said;
    return said;
  });
});
afterEach(() => setApiShim(null));

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => {});
};
async function open() {
  const view = render(onLanguage("en", createElement(CopySetupPane)));
  await settle();
  const rows = () =>
    [
      ...view.container.querySelectorAll<HTMLElement>(
        '[data-testid="copy-row"]',
      ),
    ].map((el) => ({ id: el.dataset.rowId, done: el.dataset.done === "true" }));
  const inRow = <T extends HTMLElement>(id: string, control: string) =>
    view.container.querySelector<T>(
      `[data-row-id="${id}"] [data-testid="${control}"]`,
    );
  return { view, rows, inRow };
}
async function click(el: HTMLElement | null) {
  expect(el === null).toBe(false);
  await act(async () => void fireEvent.click(el!));
  await settle();
}
async function type(el: HTMLElement | null, value: string) {
  expect(el === null).toBe(false);
  await act(async () => void fireEvent.change(el!, { target: { value } }));
}

it("a done row keeps its place, a new one goes to the end, and one that comes back is open again", () => {
  const row = (id: string): CopyRow => ({ ...job, id });
  const [a, b, c, d] = ["a", "b", "c", "d"].map(row);
  const first = heldRows([], [a, b, c]);
  const shown = (rows: ReturnType<typeof heldRows>) =>
    rows.map((r) => `${r.row.id}${r.done ? " done" : ""}`);
  expect(shown(first)).toEqual(["a", "b", "c"]);
  const second = heldRows(first, [d, c, a]);
  expect(shown(second)).toEqual(["a", "b done", "c", "d"]);
  expect(shown(heldRows(second, [b]))).toEqual([
    "a done",
    "b",
    "c done",
    "d done",
  ]);
  // What a row says is the newest.
  expect(heldRows(first, [{ ...a, name: "New" }])[0].row.name).toBe("New");
});

it("saves a typed value for the row's owner, shows the row as done in its place, and does not keep the value", async () => {
  answer = { ...EMPTY, rows: [secret, variable, job] };
  const p = await open();
  const field = p.inRow<HTMLInputElement>(secret.id, "copy-row-value");
  const save = p.inRow<HTMLButtonElement>(secret.id, "copy-row-save");
  expect(save?.disabled).toBe(true);
  expectMasked(field!);
  await type(field, "typed-secret-1");
  ends = secret.id;
  await click(save);
  await type(p.inRow(variable.id, "copy-row-value"), "typed-variable-2");
  ends = variable.id;
  await click(p.inRow(variable.id, "copy-row-save"));
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/api/users/Tester/secrets/TOKEN/value",
      body: { value: "typed-secret-1" },
    },
    {
      method: "PUT",
      path: "/api/office/env/OFFICE_VAR",
      body: { value: "typed-variable-2" },
    },
  ]);
  expect(p.rows()).toEqual([
    { id: secret.id, done: true },
    { id: variable.id, done: true },
    { id: job.id, done: false },
  ]);
  // No control is left to use on a done row.
  expect(
    [...p.view.container.querySelectorAll("input")].some((el) =>
      el.value.startsWith("typed-"),
    ),
  ).toBe(false);
  p.view.unmount();
  expect((await open()).rows()).toEqual([{ id: job.id, done: false }]);
});

it("a value that the office refuses stays in the field, and the row stays open with the reason", async () => {
  answer = { ...EMPTY, rows: [secret] };
  const p = await open();
  await type(p.inRow(secret.id, "copy-row-value"), "typed-secret-1");
  ends = new ApiError(400, "invalid_request", "too short for a secret");
  const before = p.view.container.textContent;
  await click(p.inRow(secret.id, "copy-row-save"));
  expect(p.rows()).toEqual([{ id: secret.id, done: false }]);
  expect(p.inRow<HTMLInputElement>(secret.id, "copy-row-value")?.value).toBe(
    "typed-secret-1",
  );
  expect(p.view.container.textContent).not.toBe(before);
});

it("Turn on turns on the row's schedule, and Skip closes the row it is in", async () => {
  answer = { ...EMPTY, rows: [job, mail] };
  const p = await open();
  ends = job.id;
  await click(p.inRow(job.id, "copy-row-turn-on"));
  ends = mail.id;
  await click(p.inRow(mail.id, "copy-row-skip"));
  expect(writes).toEqual([
    { method: "PATCH", path: "/api/cronjobs/s1", body: { enabled: true } },
    {
      method: "POST",
      path: "/api/copy-setup/skip",
      body: { id: mail.id },
    },
  ]);
  expect(p.rows().map((r) => r.done)).toEqual([true, true]);
});

it("only the row of an app that was public says that it is private here", async () => {
  const app = (id: string, more: Partial<CopyRow>): CopyRow => ({
    ...job,
    id,
    kind: "app",
    ...more,
  });
  answer = {
    ...EMPTY,
    rows: [app("was", { wasPublic: true }), app("not", {})],
  };
  const { view } = await open();
  const says = (id: string) =>
    view.container
      .querySelector(`[data-row-id="${id}"]`)
      ?.textContent?.includes(en["copySetup.hint.appWasPublic"]);
  expect([says("was"), says("not")]).toEqual([true, false]);
});

it("a webhook that is turned on shows its new address and secret in its row, until the page opens again", async () => {
  answer = { ...EMPTY, rows: [hook, job] };
  answers = {
    "POST /api/webhooks/w1/secret": { secret: "new-hook-secret" },
    "PATCH /api/webhooks/w1": {
      id: "w1",
      url: "https://new.example.com/hooks/w1",
    },
  };
  const p = await open();
  ends = hook.id;
  await click(p.inRow(hook.id, "copy-row-turn-on"));
  // The secret first: the hook never takes deliveries with none.
  expect(writes.map((w) => [w.method, w.path, w.body])).toEqual([
    ["POST", "/api/webhooks/w1/secret", undefined],
    ["PATCH", "/api/webhooks/w1", { enabled: true }],
  ]);
  const text = (view: { container: HTMLElement }) =>
    view.container.querySelector(`[data-row-id="${hook.id}"]`)?.textContent;
  expect(p.rows()[0]).toEqual({ id: hook.id, done: true });
  expect(text(p.view)).toContain("https://new.example.com/hooks/w1");
  expect(text(p.view)).toContain("new-hook-secret");
  // Another row's write leaves them there.
  ends = job.id;
  await click(p.inRow(job.id, "copy-row-turn-on"));
  expect(text(p.view)).toContain("new-hook-secret");
  p.view.unmount();
  answer = { ...EMPTY, rows: [mail] };
  expect((await open()).view.container.textContent).not.toContain(
    "new-hook-secret",
  );
});

const SERVERS = "/api/users/Tester/mcp-servers";
it("an MCP server waits for its secret, and is then saved with its address, secret and note", async () => {
  const tracker = server({ secret: secret.name, note: "Read only" });
  answer = { ...EMPTY, rows: [secret, tracker] };
  const p = await open();
  expect(p.inRow(tracker.id, "copy-row-url") === null).toBe(true);
  await type(p.inRow(secret.id, "copy-row-value"), "typed-secret-1");
  ends = secret.id;
  await click(p.inRow(secret.id, "copy-row-save"));
  await type(
    p.inRow(tracker.id, "copy-row-url"),
    "https://mcp.example.com/v1/sse",
  );
  ends = tracker.id;
  await click(p.inRow(tracker.id, "copy-row-save"));
  expect(writes.slice(1)).toEqual([
    {
      method: "POST",
      path: SERVERS,
      body: {
        name: "tracker",
        url: "https://mcp.example.com/v1/sse",
        secret: "TOKEN",
        note: "Read only",
      },
    },
  ]);
  expect(p.rows().map((r) => r.done)).toEqual([true, true]);
});

it.each<[string, unknown, string]>([
  [
    "starts: the browser goes to the server's sign-in",
    { authorizationUrl: "https://login.example.com/authorize" },
    "https://login.example.com/authorize",
  ],
  // The row is done by then, so the reason shows where the server is now.
  [
    "is refused: the browser goes to Integrations with the reason",
    new ApiError(400, "invalid_request", "no", {
      reason: "discovery_failed",
    }),
    "/integrations?mcpSignIn=discovery_failed",
  ],
])("an MCP server's OAuth sign-in %s", async (_what, said, goesTo) => {
  const tracker = server({
    secret: null,
    oauth: { clientId: "client-1", clientSecret: "TRACKER_CLIENT_SECRET" },
  });
  answer = { ...EMPTY, rows: [tracker] };
  answers = { [`POST ${SERVERS}/tracker/sign-in`]: said };
  const gone: string[] = [];
  const assign = spyOn(window.location, "assign").mockImplementation(
    (url) => void gone.push(String(url)),
  );
  try {
    const p = await open();
    const save = () => p.inRow<HTMLButtonElement>(tracker.id, "copy-row-save");
    await type(
      p.inRow(tracker.id, "copy-row-url"),
      "https://mcp.example.com/v1",
    );
    expect(save()?.disabled).toBe(true);
    const field = p.inRow<HTMLInputElement>(tracker.id, "copy-row-value");
    expectMasked(field!);
    await type(field, "typed-client-secret");
    ends = tracker.id;
    await click(save());
    expect(writes.map((w) => w.path)).toEqual([
      SERVERS,
      `${SERVERS}/tracker/sign-in`,
    ]);
    expect(writes[0].body).toMatchObject({
      url: "https://mcp.example.com/v1",
      secret: null,
      oauth: { clientId: "client-1", clientSecret: "typed-client-secret" },
    });
    expect(gone).toEqual([goesTo]);
  } finally {
    assign.mockRestore();
  }
});

it("an owner sees each other member who has rows left", async () => {
  answer = {
    ...EMPTY,
    rows: [mail],
    members: [
      { userId: "u2", left: 3 },
      { userId: "u3", left: 1 },
    ],
  };
  const { view } = await open();
  const lines = [
    ...view.container.querySelectorAll<HTMLElement>(
      '[data-testid="copy-member"]',
    ),
  ];
  expect(lines.map((el) => el.dataset.userId)).toEqual(["u2", "u3"]);
  expect(lines[0].textContent).toContain("3");
});

it.each<[string, Partial<CopySetupRes>, boolean]>([
  ["nothing", {}, false],
  ["a row", { rows: [mail] }, true],
  ["a member with rows left", { members: [{ userId: "u2", left: 1 }] }, true],
])("the menu with %s left", async (_what, over, shown) => {
  answer = { ...EMPTY, ...over };
  const view = render(
    onLanguage(
      "en",
      createElement(UserSettingsView, {
        onSwitchUser: () => {},
        onClose: () => {},
      }),
    ),
  );
  await settle();
  const row = (key: string) =>
    view.container.querySelector<HTMLElement>(`[data-sidebar-row="${key}"]`);
  // The menu of an owner is there.
  expect(row("storage") === null).toBe(false);
  expect(row("copy") !== null).toBe(shown);
  if (!shown) return;
  await click(row("copy"));
  expect(
    view.container.querySelector('[data-testid="copy-setup"]') !== null,
  ).toBe(true);
});
