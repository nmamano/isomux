// The Secrets tab's list and forms (ported from the Settings SecretsList
// tests): a value is write-only, the form opens on Other, a preset hides its
// fields, Other clears what a preset filled, the form says why Save is off,
// and the server's refusals read as fixed sentences.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import { expectMasked } from "../test-support/masked.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { SecretsSection } = await import("./SecretsSection.tsx");
const { demoSecretsRoute } = await import("../demo-secrets.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
afterAll(() => setApiShim(null));

const { t } = translatorFor("en");
const FAKE = "fake-secret-value-0000-ui";
const SELF = { kind: "self", username: "alice" } as const;

let fake: InstanceType<typeof IntegrationsFake>;
beforeEach(() => {
  fake = new IntegrationsFake({ username: "alice", owner: true }, [
    "alice",
  ]).install();
});

// The target member's user id: alice's for her own card, none for the
// office, whose secrets may go to every app.
async function mount(
  target: { kind: string; username?: string } = SELF,
  role = "owner",
  ownerUserId: string | null = target.kind === "office" ? null : "u-alice",
) {
  const view = render(
    createElement(SecretsSection, { target, role, ownerUserId } as never),
  );
  await act(async () => {});
  return view;
}

const valueInput = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLInputElement>("[data-masked-credential]");

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    fireEvent.click(el!);
  });
}

async function choose(view: ReturnType<typeof render>, value: string) {
  await click(view.container.querySelector(`[data-choice="${value}"]`));
}

// Task 82b2e5ae: with no address and no app, Save is off and the form says
// why. The text is checked for presence, not wording.
function saveWhy(view: ReturnType<typeof render>): boolean {
  const el = view.container.querySelector("[data-secret-save-why]");
  if (el) expect(el.textContent.trim()).not.toBe("");
  return el !== null;
}

const saveOff = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLButtonElement>("[data-panel-save]")!
    .disabled;

it("opens the new-secret form on Other with empty fields, and says why Save is off", async () => {
  const view = await mount();
  await click(view.container.querySelector("[data-integrations-add]"));
  const checked = [
    ...view.container.querySelectorAll<HTMLElement>("[data-choice]"),
  ].filter((el) => el.getAttribute("aria-checked") === "true");
  expect(checked.map((el) => el.dataset.choice)).toEqual(["other"]);
  const name = view.container.querySelector<HTMLInputElement>(
    "[data-secret-name-input]",
  )!;
  const hosts = view.container.querySelector<HTMLTextAreaElement>(
    "[data-secret-hosts]",
  )!;
  expect(name.value).toBe("");
  expect(hosts.value).toBe("");
  // Empty fields explain themselves.
  expect(saveOff(view)).toBe(true);
  expect(saveWhy(view)).toBe(false);

  await act(async () => {
    fireEvent.change(name, { target: { value: "MY_API_KEY" } });
    fireEvent.change(valueInput(view)!, { target: { value: FAKE } });
  });
  // Only the destination is missing.
  expect(saveOff(view)).toBe(true);
  expect(saveWhy(view)).toBe(true);

  await act(async () => {
    fireEvent.change(hosts, { target: { value: "api.example.com" } });
  });
  expect(saveOff(view)).toBe(false);
  expect(saveWhy(view)).toBe(false);

  // Blank space is no address: the hint and Save agree.
  await act(async () => {
    fireEvent.change(hosts, { target: { value: " \n " } });
  });
  expect(saveOff(view)).toBe(true);
  expect(saveWhy(view)).toBe(true);
});

it("saves a preset secret, lists it without a value, and clears the value field", async () => {
  const view = await mount();
  await click(view.container.querySelector("[data-integrations-add]"));
  await choose(view, "github");
  // A preset's name and addresses stay out of sight.
  expect(view.container.querySelector("[data-secret-name-input]")).toBeNull();
  expect(view.container.querySelector("[data-secret-hosts]")).toBeNull();
  expect(view.container.textContent).toContain(
    t("integrations.secrets.presetGoesTo", { service: "GitHub" }),
  );
  await click(view.container.querySelector("[data-show-addresses]"));
  expect(
    view.container.querySelector("[data-preset-hosts]")!.textContent,
  ).toContain("api.github.com");
  const input = valueInput(view)!;
  expectMasked(input);
  await act(async () => {
    fireEvent.change(input, { target: { value: FAKE } });
  });
  await click(view.container.querySelector("[data-panel-save]"));

  const post = fake.requests("POST", "/api/users/alice/secrets")[0];
  expect(post.body).toEqual(
    expect.objectContaining({
      name: "GH_TOKEN",
      value: FAKE,
      hosts: ["api.github.com", "github.com", "uploads.github.com"],
      form: { kind: "authorization" },
    }),
  );
  const row = view.container.querySelector('[data-secret-name="GH_TOKEN"]')!;
  expect(row.textContent).toContain("GitHub");
  expect(view.container.textContent).not.toContain(FAKE);
  expect(valueInput(view)).toBeNull();

  // A new value field opens empty, and a cancel clears what was typed.
  await click(row.querySelector("[data-secret-replace]"));
  expect(valueInput(view)!.value).toBe("");
  await act(async () => {
    fireEvent.change(valueInput(view)!, { target: { value: `${FAKE}-2` } });
  });
  await click(view.getByRole("button", { name: t("common.cancel") }));
  await click(row.querySelector("[data-secret-replace]"));
  expect(valueInput(view)!.value).toBe("");
  await act(async () => {
    fireEvent.change(valueInput(view)!, { target: { value: `${FAKE}-3` } });
  });
  await click(view.container.querySelector("[data-panel-save]"));
  expect(
    fake.requests("PUT", "/api/users/alice/secrets/GH_TOKEN/value")[0].body,
  ).toEqual({
    value: `${FAKE}-3`,
  });
  expect(valueInput(view)).toBeNull();

  // A new stand-in: from Edit, a confirm step, then a body-less POST.
  await click(row.querySelector("[data-secret-edit]"));
  await click(view.container.querySelector("[data-secret-reissue]"));
  expect(fake.requests("POST", /\/reissue$/)).toHaveLength(0);
  // The confirm text names the secret as Data, not only its heading
  // (AGENTS.md "UI rules", task ea76bd44).
  expect(
    dataChips(view.container.querySelector("[data-secret-reissue-panel]"), {
      except: "[data-panel-heading]",
    }),
  ).toEqual(["GH_TOKEN"]);
  await click(view.container.querySelector("[data-panel-save]"));
  const reissue = fake.requests("POST", /\/reissue$/)[0];
  expect(reissue.path).toBe("/api/users/alice/secrets/GH_TOKEN/reissue");
  expect(reissue.body).toBeUndefined();

  await click(row.querySelector("[data-secret-remove]"));
  await click(view.container.querySelector("[data-panel-save]"));
  expect(
    fake.requests("DELETE", "/api/users/alice/secrets/GH_TOKEN"),
  ).toHaveLength(1);
  expect(
    view.container.querySelector('[data-secret-name="GH_TOKEN"]'),
  ).toBeNull();
  // No URL carries the value.
  for (const call of fake.calls) expect(call.path).not.toContain("fake-secret");
});

it("edits the addresses, how the service expects it and the note", async () => {
  fake.scope("alice").secrets.push({
    name: "MY_KEY",
    hosts: ["api.example.com"],
    form: { kind: "authorization" },
    createdAt: 1,
    valueSetAt: 1,
    updatedAt: 1,
    note: null,
    apps: [],
    value: FAKE,
  });
  const view = await mount();
  await click(view.container.querySelector("[data-secret-edit]"));
  expect(saveWhy(view)).toBe(false);
  // With the address gone and no app, Save is off and the form says why.
  await act(async () => {
    fireEvent.change(view.container.querySelector("[data-secret-hosts]")!, {
      target: { value: "" },
    });
  });
  expect(saveOff(view)).toBe(true);
  expect(saveWhy(view)).toBe(true);
  await act(async () => {
    fireEvent.change(view.container.querySelector("[data-secret-hosts]")!, {
      target: { value: "api.example.com\nuploads.example.com" },
    });
  });
  expect(saveOff(view)).toBe(false);
  expect(saveWhy(view)).toBe(false);
  await choose(view, "header");
  await act(async () => {
    fireEvent.change(view.getByLabelText(t("settings.secrets.headerName")), {
      target: { value: "x-api-key" },
    });
    fireEvent.change(view.getByLabelText(t("settings.connections.note")), {
      target: { value: "for the CI bot" },
    });
  });
  await click(view.container.querySelector("[data-panel-save]"));
  expect(
    fake.requests("PATCH", "/api/users/alice/secrets/MY_KEY")[0].body,
  ).toEqual({
    hosts: ["api.example.com", "uploads.example.com"],
    form: { kind: "header", header: "x-api-key" },
    note: "for the CI bot",
  });
});

it("names the refused host when a host is on the never-list", async () => {
  // The demo's route has the server's checks.
  setApiShim(async (method, path, body) => {
    const answer = demoSecretsRoute(method, path, body, () => "u-test");
    if (!answer) throw new Error(`unexpected ${method} ${path}`);
    return answer.result;
  });
  const view = await mount({ kind: "office" });
  await click(view.container.querySelector("[data-integrations-add]"));
  await choose(view, "other");
  await act(async () => {
    fireEvent.change(
      view.container.querySelector("[data-secret-name-input]")!,
      {
        target: { value: "OPENAI_KEY" },
      },
    );
    fireEvent.change(valueInput(view)!, { target: { value: FAKE } });
    fireEvent.change(view.container.querySelector("[data-secret-hosts]")!, {
      target: { value: "api.openai.com" },
    });
  });
  await click(view.container.querySelector("[data-panel-save]"));
  expect(view.getByRole("alert").textContent).toBe(
    t("settings.secrets.error.neverListed", { host: "api.openai.com" }),
  );
  // The host is Data (AGENTS.md "UI rules", task ea76bd44).
  expect(dataChips(view.getByRole("alert"))).toEqual(["api.openai.com"]);
});

// Task f51e4ab9: a model sign-in key with an address breaks the agents'
// sign-in, so the save is refused with its own sentence, and a secret stored
// before the rule carries a warning on its row.
it("refuses a model sign-in key name with its own sentence", async () => {
  // The demo's route has the server's checks.
  setApiShim(async (method, path, body) => {
    const answer = demoSecretsRoute(method, path, body, () => "u-test");
    if (!answer) throw new Error(`unexpected ${method} ${path}`);
    return answer.result;
  });
  const view = await mount({ kind: "office" });
  await click(view.container.querySelector("[data-integrations-add]"));
  await choose(view, "other");
  await act(async () => {
    fireEvent.change(
      view.container.querySelector("[data-secret-name-input]")!,
      { target: { value: "OPENAI_API_KEY" } },
    );
    fireEvent.change(valueInput(view)!, { target: { value: FAKE } });
    fireEvent.change(view.container.querySelector("[data-secret-hosts]")!, {
      target: { value: "api.example.com" },
    });
  });
  await click(view.container.querySelector("[data-panel-save]"));
  expect(view.getByRole("alert").textContent).toBe(
    t("settings.secrets.error.modelKey"),
  );
  expect(t("settings.secrets.error.modelKey")).not.toBe(
    t("settings.secrets.error.name"),
  );
});

it("warns on a stored model sign-in key that has an address, and on no other row", async () => {
  const base = {
    form: { kind: "authorization" as const },
    createdAt: 1,
    valueSetAt: 1,
    updatedAt: 1,
    note: null,
    value: FAKE,
  };
  const rows = [
    { ...base, name: "OPENAI_API_KEY", hosts: ["api.example.com"], apps: [] },
    { ...base, name: "ANTHROPIC_API_KEY", hosts: [], apps: ["bot"] },
    { ...base, name: "GH_TOKEN", hosts: ["api.github.com"], apps: [] },
  ];
  // Each listed row, and whether it carries the warning.
  const warned = (view: ReturnType<typeof render>) =>
    [...view.container.querySelectorAll<HTMLElement>("[data-secret-name]")]
      .map((row) => [
        row.dataset.secretName,
        row.querySelector("[data-secret-model-key]") !== null,
      ])
      .sort();
  const expected = [
    ["ANTHROPIC_API_KEY", false],
    ["GH_TOKEN", false],
    ["OPENAI_API_KEY", true],
  ];
  fake.scope("alice").secrets.push(...rows);
  const own = await mount();
  expect(warned(own)).toEqual(expected);
  own.unmount();
  // A member's view of the office secrets: names and addresses only.
  fake.scope("office").secrets.push(...rows);
  fake.viewer = { username: "alice", owner: false };
  expect(warned(await mount({ kind: "office" }, "member"))).toEqual(expected);
});

it("clears the preset's name and addresses when the member picks Other", async () => {
  const view = await mount();
  await click(view.container.querySelector("[data-integrations-add]"));
  await choose(view, "stripe");
  await act(async () => {
    fireEvent.change(valueInput(view)!, { target: { value: FAKE } });
    fireEvent.change(view.getByLabelText(t("settings.connections.note")), {
      target: { value: "for the CI bot" },
    });
  });
  await choose(view, "other");
  const name = view.container.querySelector<HTMLInputElement>(
    "[data-secret-name-input]",
  )!;
  const hosts = view.container.querySelector<HTMLTextAreaElement>(
    "[data-secret-hosts]",
  )!;
  expect(name.value).toBe("");
  expect(hosts.value).toBe("");
  // What the member typed stays.
  expect(valueInput(view)!.value).toBe(FAKE);
  expect(
    (view.getByLabelText(t("settings.connections.note")) as HTMLTextAreaElement)
      .value,
  ).toBe("for the CI bot");
  // Save stays off until the name and an address are back; the empty name
  // field says what is missing, so no hint.
  expect(saveOff(view)).toBe(true);
  expect(saveWhy(view)).toBe(false);
});

// Which form and hosts have a test is secret-test.test.ts's; this holds the
// row to its own form and hosts, and the Test to the row's route.
it("has a Test only for a secret whose hosts have an identity check", async () => {
  const base = {
    form: { kind: "authorization" as const },
    createdAt: 1,
    valueSetAt: 1,
    updatedAt: 1,
    note: null,
    apps: [],
    value: FAKE,
  };
  fake.scope("alice").secrets.push(
    { ...base, name: "GH_TOKEN", hosts: ["api.github.com"] },
    // The right form, but no identity check for its host.
    { ...base, name: "OTHER", hosts: ["api.example.com"] },
    {
      ...base,
      name: "HEADERED",
      hosts: ["api.github.com"],
      form: { kind: "header", header: "x-api-key" },
    },
  );
  const view = await mount();
  const test = (name: string) =>
    view.container.querySelector(
      `[data-secret-name="${name}"] [data-connection-test]`,
    );
  expect(
    view.container.querySelector('[data-secret-name="HEADERED"]'),
  ).not.toBeNull();
  expect(test("HEADERED")).toBeNull();
  expect(
    view.container.querySelector('[data-secret-name="OTHER"]'),
  ).not.toBeNull();
  expect(test("OTHER")).toBeNull();
  await click(test("GH_TOKEN"));
  expect(
    fake.requests("POST", "/api/users/alice/secrets/GH_TOKEN/test"),
  ).toHaveLength(1);
  expect(
    view.container.querySelector(
      '[data-secret-name="GH_TOKEN"] [data-connection-test-result="ok"]',
    ),
  ).not.toBeNull();
});

it("shows the load failure, not a crash, when a server answers with another shape", async () => {
  setApiShim(async () => ({ unexpected: true }));
  const view = await mount();
  expect(view.getByRole("alert").textContent).toBe(
    t("settings.secrets.loadFailed"),
  );
});

// Task c7007f8b: a secret can go to apps. The form offers the target
// member's apps (every app for the office), a secret with an app needs no
// address, and an edit sends apps only when the list changed.
describe("apps that read a secret", () => {
  beforeEach(() => {
    // Owners are matched by id: bot's username is from before alice was
    // renamed, and bob took her old name before he registered "impostor".
    fake.apps = [
      { name: "bot", userId: "u-alice", username: "alice-before" },
      { name: "impostor", userId: "u-bob", username: "alice" },
      { name: "web", userId: "u-bob", username: "bob" },
    ];
  });

  const appBoxes = (view: ReturnType<typeof render>) =>
    [
      ...view.container.querySelectorAll<HTMLInputElement>("[data-secret-app]"),
    ].map((box) => [box.dataset.secretApp, box.checked]);

  it("adds a secret that only the member's own app reads, and lists who reads it", async () => {
    const view = await mount();
    await click(view.container.querySelector("[data-integrations-add]"));
    await choose(view, "other");
    expect(appBoxes(view)).toEqual([["bot", false]]);
    await act(async () => {
      fireEvent.change(
        view.container.querySelector("[data-secret-name-input]")!,
        { target: { value: "BOT_TOKEN" } },
      );
      fireEvent.change(valueInput(view)!, { target: { value: FAKE } });
    });
    const save =
      view.container.querySelector<HTMLButtonElement>("[data-panel-save]")!;
    // No address and no app: nothing to save, and the form says why.
    expect(save.disabled).toBe(true);
    expect(saveWhy(view)).toBe(true);
    await click(view.container.querySelector('[data-secret-app="bot"]'));
    expect(save.disabled).toBe(false);
    expect(saveWhy(view)).toBe(false);
    await click(save);
    expect(fake.requests("POST", "/api/users/alice/secrets")[0].body).toEqual(
      expect.objectContaining({ name: "BOT_TOKEN", hosts: [], apps: ["bot"] }),
    );
    const row = view.container.textContent;
    expect(row).toContain("BOT_TOKEN");
    expect(row).toContain(t("integrations.secrets.readBy", { apps: "bot" }));
  });

  it("does not tell a member that an office secret apps read goes nowhere", async () => {
    // A member reads office secrets as a summary: name, hosts and note.
    fake = new IntegrationsFake({ username: "alice", owner: false }, [
      "alice",
    ]).install();
    fake.scope("office").secrets.push({
      name: "OFFICE_BOT",
      hosts: [],
      form: { kind: "authorization" },
      createdAt: 1,
      valueSetAt: 1,
      updatedAt: 1,
      note: null,
      apps: ["bot"],
      value: FAKE,
    });
    const view = await mount({ kind: "office" }, "member");
    const text = view.container.textContent;
    expect(text).toContain("OFFICE_BOT");
    expect(text).not.toContain(t("integrations.secrets.reachesNothing"));
  });

  it("offers every app for an office secret", async () => {
    const view = await mount({ kind: "office" });
    await click(view.container.querySelector("[data-integrations-add]"));
    await choose(view, "other");
    expect(appBoxes(view)).toEqual([
      ["bot", false],
      ["impostor", false],
      ["web", false],
    ]);
  });

  it("keeps a granted app on the list, and an edit sends apps only when they changed", async () => {
    fake.scope("alice").secrets.push({
      name: "MY_KEY",
      hosts: ["api.example.com"],
      form: { kind: "authorization" },
      createdAt: 1,
      valueSetAt: 1,
      updatedAt: 1,
      note: null,
      // An app the list does not offer, as after the app moved owners.
      apps: ["bot", "old-app"],
      value: FAKE,
    });
    const view = await mount();
    await click(view.container.querySelector("[data-secret-edit]"));
    expect(appBoxes(view)).toEqual([
      ["bot", true],
      ["old-app", true],
    ]);
    await click(view.container.querySelector("[data-panel-save]"));
    expect(
      fake.requests("PATCH", "/api/users/alice/secrets/MY_KEY")[0].body,
    ).not.toHaveProperty("apps");

    await click(view.container.querySelector("[data-secret-edit]"));
    await click(view.container.querySelector('[data-secret-app="old-app"]'));
    await click(view.container.querySelector("[data-panel-save]"));
    expect(
      fake.requests("PATCH", "/api/users/alice/secrets/MY_KEY")[1].body,
    ).toEqual(expect.objectContaining({ apps: ["bot"] }));

    // An app is enough without an address; with neither, the form says why.
    await click(view.container.querySelector("[data-secret-edit]"));
    await act(async () => {
      fireEvent.change(view.container.querySelector("[data-secret-hosts]")!, {
        target: { value: "" },
      });
    });
    expect(saveOff(view)).toBe(false);
    expect(saveWhy(view)).toBe(false);
    await click(view.container.querySelector('[data-secret-app="bot"]'));
    expect(saveOff(view)).toBe(true);
    expect(saveWhy(view)).toBe(true);
  });
});

// Task 321e7b8e: a restored member's secret comes back without its value
// (needsValue on the wire). Its row says so and offers to set one; it offers
// nothing that reads a value (Show, Test). A secret with a value next to it
// keeps both.
it("a secret without a value says so, has no Show or Test, and Set value saves one", async () => {
  const row = (name: string, extra: Record<string, unknown>) => ({
    name,
    hosts: ["api.github.com"],
    form: { kind: "authorization" } as const,
    createdAt: 1,
    valueSetAt: 1,
    updatedAt: 1,
    note: null,
    apps: [],
    value: FAKE,
    ...extra,
  });
  fake
    .scope("alice")
    .secrets.push(row("GH_RESTORED", { needsValue: true }), row("GH_LIVE", {}));
  const view = await mount();
  const item = (name: string) =>
    view.container.querySelector(`[data-secret-name="${name}"]`)!;
  const has = (name: string, selector: string) =>
    item(name).querySelector(selector) !== null;
  // The live one is the control: Show and Test are there for it.
  expect(
    [
      "[data-secret-needs-value]",
      "[data-secret-show]",
      "[data-connection-test]",
    ].map((s) => [has("GH_RESTORED", s), has("GH_LIVE", s)]),
  ).toEqual([
    [true, false],
    [false, true],
    [false, true],
  ]);

  await click(item("GH_RESTORED").querySelector("[data-secret-replace]"));
  await act(async () => {
    fireEvent.change(valueInput(view)!, { target: { value: FAKE } });
  });
  await click(view.container.querySelector("[data-panel-save]"));
  expect(
    fake.requests("PUT", "/api/users/alice/secrets/GH_RESTORED/value")[0].body,
  ).toEqual({ value: FAKE });
});

// Task 124eb47e: the token exchange in the Add and Edit forms and in the
// list. The switch is closed by default; a preset fills the exchange and
// adds its hosts; the web address form is offered only with an exchange.
describe("a secret with a token exchange", () => {
  const FEISHU_URL =
    "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
  const inExchange = (view: ReturnType<typeof render>, selector: string) =>
    view.container.querySelector(`[data-secret-exchange] ${selector}`);
  const exchangeSwitch = (view: ReturnType<typeof render>) =>
    view.container.querySelector<HTMLInputElement>(
      "[data-secret-exchange-switch]",
    );
  async function type(el: Element | null, value: string) {
    expect(el).not.toBeNull();
    await act(async () => {
      fireEvent.change(el!, { target: { value } });
    });
  }

  it("adds a Feishu secret from the preset: its host, a name, the exchange; Save waits for the app id", async () => {
    const view = await mount();
    await click(view.container.querySelector("[data-integrations-add]"));
    expect(exchangeSwitch(view)!.checked).toBe(false);
    expect(
      view.container.querySelector("[data-secret-exchange-url]"),
    ).toBeNull();
    await click(exchangeSwitch(view));
    await click(inExchange(view, '[data-choice="feishu"]'));
    const hosts = view.container.querySelector<HTMLTextAreaElement>(
      "[data-secret-hosts]",
    )!;
    expect(hosts.value.split("\n")).toEqual(["open.feishu.cn"]);
    const name = view.container.querySelector<HTMLInputElement>(
      "[data-secret-name-input]",
    )!;
    expect(name.value).not.toBe("");
    expect(
      view.container.querySelector<HTMLInputElement>(
        "[data-secret-exchange-url]",
      )!.value,
    ).toBe(FEISHU_URL);
    await type(valueInput(view), FAKE);
    // The app id has no default.
    expect(saveOff(view)).toBe(true);
    await type(
      view.container.querySelector("[data-secret-exchange-id]"),
      "cli_fake0001",
    );
    expect(saveOff(view)).toBe(false);
    await click(view.container.querySelector("[data-panel-save]"));
    const post = fake.requests("POST", "/api/users/alice/secrets")[0];
    expect(post.body).toEqual(
      expect.objectContaining({
        name: name.value,
        value: FAKE,
        hosts: ["open.feishu.cn"],
        form: { kind: "authorization" },
        exchange: {
          url: FEISHU_URL,
          body: { kind: "json", idField: "app_id", secretField: "app_secret" },
          id: "cli_fake0001",
          params: {},
          tokenField: "tenant_access_token",
          expiryField: "expire",
        },
      }),
    );
  });

  it("keeps a typed name and typed hosts when a preset adds its own", async () => {
    const view = await mount();
    await click(view.container.querySelector("[data-integrations-add]"));
    await type(
      view.container.querySelector("[data-secret-name-input]"),
      "MINE",
    );
    await type(
      view.container.querySelector("[data-secret-hosts]"),
      "api.example.com",
    );
    await click(exchangeSwitch(view));
    await click(inExchange(view, '[data-choice="lark"]'));
    expect(
      view.container.querySelector<HTMLInputElement>(
        "[data-secret-name-input]",
      )!.value,
    ).toBe("MINE");
    expect(
      view.container
        .querySelector<HTMLTextAreaElement>("[data-secret-hosts]")!
        .value.split("\n"),
    ).toEqual(["api.example.com", "open.larksuite.com"]);
  });

  it("offers the web address form only with the switch on, and sends its parameter", async () => {
    const view = await mount();
    await click(view.container.querySelector("[data-integrations-add]"));
    await click(view.container.querySelector("[data-more-options]"));
    expect(view.container.querySelector('[data-choice="query"]')).toBeNull();
    await click(exchangeSwitch(view));
    await click(view.container.querySelector('[data-choice="query"]'));
    await type(
      view.container.querySelector("[data-secret-query-param]"),
      "access_token",
    );
    await type(
      view.container.querySelector("[data-secret-name-input]"),
      "WECOM_APP",
    );
    await type(
      view.container.querySelector("[data-secret-hosts]"),
      "qyapi.example.com",
    );
    await type(
      view.container.querySelector("[data-secret-exchange-url]"),
      "https://qyapi.example.com/cgi-bin/gettoken",
    );
    await type(
      view.container.querySelector("[data-secret-exchange-id]"),
      "corp-1",
    );
    await type(
      view.container.querySelector("[data-secret-exchange-params]"),
      "scope=msg\nnot a pair",
    );
    await type(valueInput(view), FAKE);
    await click(view.container.querySelector("[data-panel-save]"));
    const post = fake.requests("POST", "/api/users/alice/secrets")[0];
    expect(post.body).toEqual(
      expect.objectContaining({
        form: { kind: "query", param: "access_token" },
        exchange: {
          url: "https://qyapi.example.com/cgi-bin/gettoken",
          body: { kind: "oauth", clientAuth: "basic" },
          id: "corp-1",
          params: { scope: "msg" },
          tokenField: "access_token",
          expiryField: "expires_in",
        },
      }),
    );
    // Switched off again, the form falls back to the Authorization header,
    // and no exchange goes.
    await click(view.container.querySelector("[data-integrations-add]"));
    await click(view.container.querySelector("[data-more-options]"));
    await click(exchangeSwitch(view));
    await click(view.container.querySelector('[data-choice="query"]'));
    await click(exchangeSwitch(view));
    expect(view.container.querySelector('[data-choice="query"]')).toBeNull();
  });

  const EXCHANGE = {
    url: "https://auth.example.com/oauth/token",
    body: { kind: "oauth", clientAuth: "body" },
    id: "client-1",
    params: { scope: "read" },
    tokenField: "access_token",
    expiryField: "expires_in",
  } as const;

  it("lists the token host and the web address parameter, and offers Test", async () => {
    fake.scope("alice").secrets.push({
      name: "WECOM_APP",
      hosts: ["api.example.com", "auth.example.com"],
      form: { kind: "query", param: "access_token" },
      exchange: { ...EXCHANGE, params: { ...EXCHANGE.params } },
      createdAt: 1,
      valueSetAt: 1,
      updatedAt: 1,
      note: null,
      apps: [],
      value: FAKE,
    });
    const view = await mount();
    const row = view.container.querySelector('[data-secret-name="WECOM_APP"]')!;
    expect(
      row.querySelector("[data-secret-exchange-row]")?.textContent,
    ).toContain("auth.example.com");
    expect(row.textContent).toContain("access_token");
    // No preset's identity check covers these hosts: the Test is the
    // exchange's.
    expect(row.querySelector("[data-connection-test]")).not.toBeNull();
  });

  it("the demo keeps an exchange and the web address form, with the server's checks", () => {
    const route = (method: "POST" | "PATCH", path: string, body: unknown) =>
      demoSecretsRoute(method, path, body, () => "u-demo");
    const created = route("POST", "/api/office/secrets", {
      name: "WECOM_APP",
      value: FAKE,
      hosts: ["auth.example.com"],
      form: { kind: "query", param: "access_token" },
      exchange: EXCHANGE,
    });
    const secret = (created?.result as { secret: Record<string, unknown> })
      .secret;
    expect(secret.form).toEqual({ kind: "query", param: "access_token" });
    expect(secret.exchange).toEqual(EXCHANGE);
    // A token address off the hosts is refused, as on a server.
    expect(() =>
      route("POST", "/api/office/secrets", {
        name: "OTHER_APP",
        value: FAKE,
        hosts: ["api.example.com"],
        form: { kind: "authorization" },
        exchange: EXCHANGE,
      }),
    ).toThrow();
    // Removing the exchange takes the web address form with it, or is refused.
    expect(() =>
      route("PATCH", "/api/office/secrets/WECOM_APP", { exchange: null }),
    ).toThrow();
    const removed = route("PATCH", "/api/office/secrets/WECOM_APP", {
      exchange: null,
      form: { kind: "authorization" },
    });
    expect(
      (removed?.result as { secret: Record<string, unknown> }).secret.exchange,
    ).toBeUndefined();
  });

  it("an edit sends the exchange as it stands, and null once switched off", async () => {
    fake.scope("alice").secrets.push({
      name: "OAUTH_APP",
      hosts: ["auth.example.com"],
      form: { kind: "authorization" },
      exchange: { ...EXCHANGE, params: { ...EXCHANGE.params } },
      createdAt: 1,
      valueSetAt: 1,
      updatedAt: 1,
      note: null,
      apps: [],
      value: FAKE,
    });
    const view = await mount();
    const path = "/api/users/alice/secrets/OAUTH_APP";
    await click(view.container.querySelector("[data-secret-edit]"));
    expect(exchangeSwitch(view)!.checked).toBe(true);
    await click(view.container.querySelector("[data-panel-save]"));
    expect(fake.requests("PATCH", path)[0].body).toEqual(
      expect.objectContaining({ exchange: EXCHANGE }),
    );
    await click(view.container.querySelector("[data-secret-edit]"));
    await click(exchangeSwitch(view));
    await click(view.container.querySelector("[data-panel-save]"));
    expect(fake.requests("PATCH", path)[1].body).toEqual(
      expect.objectContaining({
        exchange: null,
        form: { kind: "authorization" },
      }),
    );
  });

  // Task 5fb58a38: an office owner on a member's secret may narrow its
  // hosts but not change its exchange or move its token, and the store
  // compares what the edit re-sends with what it holds. So a narrow from
  // the form must re-send the exchange and the query form exactly as stored.
  it("an owner's narrow of a member's query-form secret re-sends its exchange and form as stored", async () => {
    fake.members.push("bob");
    const stored = {
      exchange: { ...EXCHANGE, params: { ...EXCHANGE.params } },
      form: { kind: "query", param: "access_token" },
    } as const;
    fake.scope("bob").secrets.push({
      name: "WECOM_APP",
      hosts: ["api.example.com", "auth.example.com", "extra.example.com"],
      ...stored,
      createdAt: 1,
      valueSetAt: 1,
      updatedAt: 1,
      note: null,
      apps: [],
      value: FAKE,
    });
    const view = await mount(
      { kind: "member", username: "bob" },
      "owner",
      "u-bob",
    );
    await click(view.container.querySelector("[data-secret-edit]"));
    await type(
      view.container.querySelector("[data-secret-hosts]"),
      "api.example.com\nauth.example.com",
    );
    await click(view.container.querySelector("[data-panel-save]"));
    const [sent] = fake.requests("PATCH", "/api/users/bob/secrets/WECOM_APP");
    const body = sent!.body as Record<string, unknown>;
    expect(body.hosts).toEqual(["api.example.com", "auth.example.com"]);
    // The store's comparisons: the exchange field by field, the form as
    // its JSON text.
    expect(body.exchange).toEqual(stored.exchange);
    expect(JSON.stringify(body.form)).toBe(JSON.stringify(stored.form));
  });
});

// Task 5fb58a38: the three refusals an office owner meets on a member's
// secret (an added host, an added app, an exchange change) read as one
// sentence of their own, not as the generic save failure.
describe("an office owner on a member's secret", () => {
  it("reads each widening refusal as one message, not the generic failure", async () => {
    fake.members.push("bob");
    fake.scope("bob").secrets.push({
      name: "BOB_KEY",
      hosts: ["api.example.com"],
      form: { kind: "authorization" },
      createdAt: 1,
      valueSetAt: 1,
      updatedAt: 1,
      note: null,
      apps: [],
      value: FAKE,
    });
    const texts: string[] = [];
    for (const code of [
      "secret_host_add_refused",
      "secret_app_add_refused",
      "secret_exchange_change_refused",
      "secret_form_change_refused",
    ]) {
      setApiShim(async (method, path, body) => {
        if (method === "PATCH") throw new ApiError(403, code, "refused");
        return fake.handle(method, path, body);
      });
      const view = await mount(
        { kind: "member", username: "bob" },
        "owner",
        "u-bob",
      );
      await click(view.container.querySelector("[data-secret-edit]"));
      await click(view.container.querySelector("[data-panel-save]"));
      texts.push(view.getByRole("alert").textContent);
      view.unmount();
    }
    expect(texts[0]).not.toBe("");
    expect(texts[0]).not.toBe(t("settings.secrets.saveFailed"));
    expect(texts).toHaveLength(4);
    expect(new Set(texts).size).toBe(1);
  });
});
