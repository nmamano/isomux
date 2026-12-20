// Task e1aabe70: "Use Amazon Bedrock" and "Use Google Vertex AI" on the
// Claude card, beside "Use an API key". Each opens an inline form; a save
// posts the entry to the scope's cloud route. A set entry shows its cloud
// and one remove control, and hides the other set-up buttons. A cloud from
// the server's own env shows with no remove. A switch the scope's variables
// still turn on gets one hint line. Codex gets none of it.
import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import type {
  ProviderAccountWire,
  ProviderCloudWire,
} from "../../shared/types.ts";

setUpDomTestFile();
const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ProviderSignInCard } = await import("./ProviderSignInCard.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { setShim } = await import("../ws.ts");
setShim(
  () => {},
  () => {},
);
afterAll(() => {
  setApiShim(null);
  setShim(null);
});

const BEDROCK_KEY = "ABSKdomTypedBedrockKey0001";
const SECRET = "dom/typed+secret0001";
const SA_JSON = JSON.stringify({
  type: "service_account",
  private_key:
    "-----BEGIN PRIVATE KEY-----\nMIIdomTyped\n-----END PRIVATE KEY-----\n",
  client_email: "a@proj-dom-1.iam.gserviceaccount.com",
});

const wire = (
  scope: "office" | "personal",
  extra: Partial<ProviderAccountWire> = {},
  provider: "claude" | "codex" = "claude",
): ProviderAccountWire => ({
  provider,
  scope,
  accountStatus: "not_connected",
  loginStatus: "idle",
  canBrowserLogin: true,
  ...extra,
});
const half = (view: ReturnType<typeof render>, scope: string) =>
  view.container.querySelector(`[data-sign-in-scope="${scope}"]`)!
    .parentElement!;
const q = (root: Element, selector: string) => root.querySelector(selector);
const type = (root: Element, field: string, value: string) => {
  const input = root.querySelector(`[data-claude-cloud-field="${field}"]`) as
    HTMLInputElement | HTMLTextAreaElement;
  fireEvent.change(input, { target: { value } });
  return input;
};
const pick = (root: Element, kind: string) =>
  fireEvent.click(
    root.querySelector(`input[data-claude-cloud-credential="${kind}"]`)!,
  );
const click = async (root: Element, selector: string) => {
  await act(async () => {
    fireEvent.click(root.querySelector(selector)!);
  });
};

function recorder() {
  const calls: { method: string; path: string; body: unknown }[] = [];
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    return { accounts: [] };
  });
  return calls;
}

const personalCard = (extra: Partial<ProviderAccountWire> = {}) =>
  createElement(ProviderSignInCard, {
    provider: "claude",
    scopes: ["personal"],
    accounts: [wire("personal", extra)],
  });

// One case per credential kind of each cloud: the body is the entry the
// form says, and no field of another kind leaks into it.
// MUTANTS: the save posts no scope; the access key form sends the API key
// field too; the Vertex region does not default to global; a secret field
// is a plain text field.
const cases: [string, string, (root: Element) => void, unknown][] = [
  [
    "Bedrock with a Bedrock API key",
    "bedrock",
    (root) => {
      type(root, "region", "us-west-2");
      pick(root, "bedrock_api_key");
      const key = type(root, "apiKey", BEDROCK_KEY) as HTMLInputElement;
      expect(key.type).toBe("password");
    },
    {
      cloud: "bedrock",
      region: "us-west-2",
      credential: { kind: "bedrock_api_key", apiKey: BEDROCK_KEY },
    },
  ],
  [
    "Bedrock with an access key",
    "bedrock",
    (root) => {
      type(root, "region", "eu-central-1");
      // A key typed under another kind first is not sent.
      pick(root, "bedrock_api_key");
      type(root, "apiKey", BEDROCK_KEY);
      pick(root, "access_key");
      type(root, "accessKeyId", "AKIADOM0000000000001");
      const secret = type(root, "secretAccessKey", SECRET) as HTMLInputElement;
      expect(secret.type).toBe("password");
    },
    {
      cloud: "bedrock",
      region: "eu-central-1",
      credential: {
        kind: "access_key",
        accessKeyId: "AKIADOM0000000000001",
        secretAccessKey: SECRET,
      },
    },
  ],
  [
    "Bedrock with no key",
    "bedrock",
    (root) => {
      type(root, "region", "us-east-1");
      pick(root, "machine");
    },
    { cloud: "bedrock", region: "us-east-1", credential: { kind: "machine" } },
  ],
  [
    "Vertex with a service account key, in the default region",
    "vertex",
    (root) => {
      expect(
        (
          root.querySelector(
            '[data-claude-cloud-field="region"]',
          ) as HTMLInputElement
        ).value,
      ).toBe("global");
      type(root, "projectId", "proj-dom-1");
      pick(root, "service_account");
      type(root, "json", SA_JSON);
    },
    {
      cloud: "vertex",
      projectId: "proj-dom-1",
      region: "global",
      credential: { kind: "service_account", json: SA_JSON },
    },
  ],
  [
    "Vertex with no key",
    "vertex",
    (root) => {
      type(root, "projectId", "proj-dom-2");
      type(root, "region", "us-east5");
      pick(root, "machine");
    },
    {
      cloud: "vertex",
      projectId: "proj-dom-2",
      region: "us-east5",
      credential: { kind: "machine" },
    },
  ],
];
for (const [label, cloud, fill, entry] of cases)
  it(`saves ${label} from the inline form, and drops the typed values`, async () => {
    const calls = recorder();
    const view = render(personalCard());
    const root = half(view, "personal");
    expect(q(root, "[data-claude-cloud-form]")).toBeNull();
    await click(root, `[data-claude-cloud-open="${cloud}"]`);
    expect(q(root, "[data-claude-cloud-form]")).not.toBeNull();
    fill(root);
    await click(root, "[data-claude-cloud-save]");
    expect(calls.filter((c) => c.path.endsWith("/cloud"))).toEqual([
      {
        method: "POST",
        path: "/api/me/provider-accounts/claude/cloud",
        body: { scope: "personal", entry },
      },
    ]);
    expect(q(root, "[data-claude-cloud-form]")).toBeNull();
    for (const secret of [BEDROCK_KEY, SECRET, "MIIdomTyped"])
      expect(view.container.innerHTML.includes(secret)).toBe(false);
    setApiShim(null);
  });

// MUTANTS: the set state keeps the other set-up buttons; remove posts no
// scope; a cloud from the server gets a remove control.
it("a set entry shows its cloud and one remove control, and hides the other set-up buttons", async () => {
  const calls = recorder();
  const bedrock: ProviderCloudWire = {
    name: "bedrock",
    region: "us-west-2",
    from: "entry",
  };
  const view = render(personalCard({ cloud: bedrock }));
  const root = half(view, "personal");
  expect(
    q(root, "[data-claude-cloud-state]")?.getAttribute(
      "data-claude-cloud-state",
    ),
  ).toBe("bedrock");
  expect(
    q(root, "[data-provider-account-state]")?.getAttribute(
      "data-provider-account-state",
    ),
  ).toBe("cloud");
  // The region is a value of the entry.
  expect(q(root, "[data-claude-cloud-state]")?.textContent).toContain(
    "us-west-2",
  );
  expect([
    q(root, "[data-claude-cloud-open]"),
    q(root, "[data-provider-api-key-open]"),
  ]).toEqual([null, null]);
  await click(root, "[data-claude-cloud-remove]");
  expect(calls).toEqual([
    {
      method: "POST",
      path: "/api/me/provider-accounts/claude/cloud/remove",
      body: { scope: "personal" },
    },
  ]);

  view.rerender(
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["office"],
      canChangeOffice: true,
      accounts: [
        wire("office", {
          cloud: {
            name: "vertex",
            region: "global",
            projectId: "p-1",
            from: "server",
          },
        }),
      ],
    }),
  );
  const office = half(view, "office");
  expect(
    q(office, "[data-claude-cloud-state]")?.getAttribute(
      "data-claude-cloud-state",
    ),
  ).toBe("vertex");
  expect(q(office, "[data-claude-cloud-remove]")).toBeNull();
  setApiShim(null);
});

it("Cancel drops the typed values: the form opens empty again", async () => {
  setApiShim(async (_m, path) => {
    throw new Error(`unexpected ${path}`);
  });
  const view = render(personalCard());
  const root = half(view, "personal");
  await click(root, '[data-claude-cloud-open="bedrock"]');
  type(root, "region", "us-west-2");
  pick(root, "bedrock_api_key");
  type(root, "apiKey", BEDROCK_KEY);
  await click(root, "[data-claude-cloud-cancel]");
  expect(q(root, "[data-claude-cloud-form]")).toBeNull();
  expect(view.container.innerHTML.includes(BEDROCK_KEY)).toBe(false);
  await click(root, '[data-claude-cloud-open="bedrock"]');
  pick(root, "bedrock_api_key");
  expect(
    (
      root.querySelector(
        '[data-claude-cloud-field="apiKey"]',
      ) as HTMLInputElement
    ).value,
  ).toBe("");
  setApiShim(null);
});

it("a refused save says so without the typed values, and keeps the form open", async () => {
  setApiShim(async (_m, path) => {
    if (path.endsWith("/cloud"))
      throw new ApiError(422, "invalid_cloud_entry", "Invalid entry");
    return { accounts: [] };
  });
  const view = render(personalCard());
  const root = half(view, "personal");
  await click(root, '[data-claude-cloud-open="bedrock"]');
  type(root, "region", "us-west-2");
  pick(root, "bedrock_api_key");
  type(root, "apiKey", BEDROCK_KEY);
  await click(root, "[data-claude-cloud-save]");
  const error = q(root, "[data-claude-cloud-error]");
  expect(error?.textContent?.length ?? 0).toBeGreaterThan(0);
  expect(view.container.textContent!.includes(BEDROCK_KEY)).toBe(false);
  expect(q(root, "[data-claude-cloud-form]")).not.toBeNull();
  setApiShim(null);
});

// MUTANT: the office buttons show without canChangeOffice; Codex shows them.
it("the office scope offers the clouds only to whoever may change the office, and Codex never", () => {
  const card = (canChangeOffice: boolean, provider: "claude" | "codex") =>
    createElement(ProviderSignInCard, {
      provider,
      accounts: [wire("office", {}, provider), wire("personal", {}, provider)],
      canChangeOffice,
    });
  const offers = (view: ReturnType<typeof render>) => ({
    office: half(view, "office").querySelectorAll("[data-claude-cloud-open]")
      .length,
    personal: half(view, "personal").querySelectorAll(
      "[data-claude-cloud-open]",
    ).length,
  });
  const view = render(card(false, "claude"));
  expect(offers(view)).toEqual({ office: 0, personal: 2 });
  view.rerender(card(true, "claude"));
  expect(offers(view)).toEqual({ office: 2, personal: 2 });
  view.rerender(card(true, "codex"));
  expect(offers(view)).toEqual({ office: 0, personal: 0 });
});

it("an owner's member card saves through the member's routes", async () => {
  const calls = recorder();
  const base = "/api/users/Mia/provider-accounts";
  const view = render(
    createElement(ProviderSignInCard, {
      provider: "claude",
      scopes: ["personal"],
      accounts: [wire("personal")],
      member: {
        username: "Mia",
        base,
        started: () => {},
        reread: async () => {},
      },
    }),
  );
  const root = half(view, "personal");
  await click(root, '[data-claude-cloud-open="bedrock"]');
  type(root, "region", "us-east-1");
  pick(root, "machine");
  await click(root, "[data-claude-cloud-save]");
  const save = calls.find((c) => c.path.endsWith("/cloud"));
  expect(save?.path).toBe(`${base}/claude/cloud`);
  expect((save?.body as { entry?: unknown } | undefined)?.entry).toEqual({
    cloud: "bedrock",
    region: "us-east-1",
    credential: { kind: "machine" },
  });
  setApiShim(null);
});

// The hint: a switch in the scope's variables no longer picks a cloud.
// MUTANT: the hint shows on every scope of the card.
it("names a cloud switch the scope's variables still turn on, on that scope only", () => {
  const view = render(
    createElement(ProviderSignInCard, {
      provider: "claude",
      accounts: [
        wire("office", { cloudVariable: "CLAUDE_CODE_USE_BEDROCK" }),
        wire("personal"),
      ],
      canChangeOffice: true,
    }),
  );
  const hint = q(half(view, "office"), "[data-claude-cloud-variable]");
  expect(hint).not.toBeNull();
  // The variable's name is a protocol value.
  expect(hint?.textContent).toContain("CLAUDE_CODE_USE_BEDROCK");
  expect(q(half(view, "personal"), "[data-claude-cloud-variable]")).toBeNull();
});
