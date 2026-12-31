// The MCP servers tab's list and forms (ported from the Settings
// McpServersList and McpServersOAuth tests): a pasted token is saved as a
// secret bound to the address's host, a saved secret is offered only when it
// lists that host, and the sign-in leaves for the authorization server with a
// note of whose server it is.

import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import { expectMasked } from "../test-support/masked.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiError, setApiShim } = await import("../api.ts");
const { McpSection, SignInNotice } = await import("./McpSection.tsx");
const { oauthSecretNames } = await import("../../shared/mcp-servers.ts");
const { MyConnectionsProvider } = await import("./my-connections.tsx");
const { takeSignIn } = await import("./sign-in-return.ts");
const { demoSecretsRoute } = await import("../demo-secrets.ts");
const { demoMcpServersRoute } = await import("../demo-mcp-servers.ts");
const { IntegrationsFake, EMPTY_CONNECTIONS, secret, server } =
  await import("../test-support/integrations-fake.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
afterAll(() => setApiShim(null));

const { t } = translatorFor("en");
const FAKE = "fake-mcp-token-0000-ui";
const SELF = { kind: "self", username: "alice" } as const;
const PATH = "/api/users/alice/mcp-servers";
const SECRETS = "/api/users/alice/secrets";

let fake: InstanceType<typeof IntegrationsFake>;
beforeEach(() => {
  fake = new IntegrationsFake({ username: "alice", owner: true }, [
    "alice",
    "Stephen",
  ]).install();
  sessionStorage.clear();
});

async function mount(target: object = SELF, role = "owner") {
  const view = render(
    createElement(
      MyConnectionsProvider,
      null,
      createElement(McpSection, { target, role } as never),
    ),
  );
  await act(async () => {});
  return view;
}

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    fireEvent.click(el!);
  });
}

async function type(
  view: ReturnType<typeof render>,
  selector: string,
  value: string,
) {
  const el = view.container.querySelector(selector);
  expect(el).not.toBeNull();
  await act(async () => {
    fireEvent.change(el!, { target: { value } });
  });
}

it("adds a server with a pasted token saved as a secret bound to the address's host", async () => {
  const view = await mount();
  expect(view.container.textContent).toContain(t("integrations.mcp.empty"));
  await click(view.container.querySelector("[data-integrations-add]"));
  await type(view, "[data-mcp-name]", "linear");
  await type(view, "[data-mcp-url]", "https://mcp.linear.app/mcp");
  await click(view.container.querySelector('[data-choice="token"]'));
  expect(view.container.textContent).toContain(
    t("integrations.mcp.tokenGoesTo", { host: "mcp.linear.app" }),
  );
  const token =
    view.container.querySelector<HTMLInputElement>("[data-mcp-token]")!;
  expectMasked(token);
  await type(view, "[data-mcp-token]", FAKE);
  // The secret's name follows the server's, under More options.
  await click(view.container.querySelector("[data-more-options]"));
  expect(
    view.container.querySelector<HTMLInputElement>("[data-mcp-token-name]")!
      .value,
  ).toBe("LINEAR_TOKEN");
  await click(view.container.querySelector("[data-panel-save]"));

  const posts = fake.calls.filter((c) => c.method === "POST");
  expect(posts.map((c) => c.path)).toEqual([SECRETS, PATH]);
  expect(posts[0].body).toEqual({
    name: "LINEAR_TOKEN",
    value: FAKE,
    hosts: ["mcp.linear.app"],
    form: { kind: "authorization" },
  });
  expect(posts[1].body).toEqual({
    name: "linear",
    url: "https://mcp.linear.app/mcp",
    secret: "LINEAR_TOKEN",
  });
  const row = view.container.querySelector('[data-mcp-server-name="linear"]')!;
  // The row shows the host only: some servers carry a token in the path.
  expect(row.textContent).toContain("mcp.linear.app");
  expect(row.textContent).not.toContain("/mcp");
  expect(row.textContent).toContain("LINEAR_TOKEN");
  expect(view.container.textContent).not.toContain(FAKE);
  // The whole address is in Edit.
  await click(row.querySelector("[data-mcp-edit]"));
  expect(
    view.container.querySelector<HTMLInputElement>("[data-mcp-url]")!.value,
  ).toBe("https://mcp.linear.app/mcp");
});

it("offers only the saved secrets that list the address's host, and explains a refusal by field", async () => {
  // The demo's routes have the server's checks.
  const calls: { method: string; path: string }[] = [];
  setApiShim(async (method, path, body) => {
    calls.push({ method, path });
    if (path === "/api/me/connections") return EMPTY_CONNECTIONS;
    const answer =
      demoSecretsRoute(method, path, body, () => "u-pick") ??
      demoMcpServersRoute(method, path, body, () => "u-pick");
    if (!answer) throw new Error(`unexpected ${method} ${path}`);
    return answer.result;
  });
  for (const [name, host] of [
    ["DOCS_TOKEN", "docs.example.com"],
    ["OTHER_TOKEN", "other.example.com"],
  ])
    demoSecretsRoute(
      "POST",
      SECRETS,
      { name, value: FAKE, hosts: [host], form: { kind: "authorization" } },
      () => "u-pick",
    );
  const view = await mount();
  await click(view.container.querySelector("[data-integrations-add]"));
  await type(view, "[data-mcp-url]", "https://docs.example.com/mcp");
  await click(view.container.querySelector('[data-choice="saved"]'));
  const options = [
    ...view.container.querySelector<HTMLSelectElement>("[data-mcp-credential]")!
      .options,
  ].map((o) => o.textContent);
  expect(options).toEqual([t("integrations.mcp.pickSecret"), "DOCS_TOKEN"]);
  // No secret lists this host: the choice is not offered at all.
  await type(view, "[data-mcp-url]", "https://nothing.example.com/mcp");
  expect(view.container.querySelector('[data-choice="saved"]')).toBeNull();

  await type(view, "[data-mcp-url]", "https://docs.example.com/mcp");
  await click(view.container.querySelector('[data-choice="none"]'));
  await type(view, "[data-mcp-name]", "Bad Name");
  await click(view.container.querySelector("[data-panel-save]"));
  expect(view.getByRole("alert").textContent).toBe(
    t("settings.mcpServers.error.name"),
  );
  expect(calls.some((c) => c.method === "POST" && c.path === SECRETS)).toBe(
    false,
  );
});

it("adds an OAuth server with a pasted client, keeps the client secret out of the page and signs in", async () => {
  const assign = spyOn(window.location, "assign").mockImplementation(() => {});
  const view = await mount({ kind: "member", username: "Stephen" });
  await click(view.container.querySelector("[data-integrations-add]"));
  await type(view, "[data-mcp-name]", "mail");
  await type(view, "[data-mcp-url]", "https://mcp.example.test/mcp");
  await click(view.container.querySelector('[data-choice="oauth"]'));
  await click(
    view.container.querySelector("[data-mcp-oauth] [data-more-options]"),
  );
  await type(view, "[data-mcp-client-id]", "c1");
  await act(async () => {
    fireEvent.change(
      view.getByLabelText(t("settings.mcpServers.clientSecret")),
      { target: { value: FAKE } },
    );
  });
  const save = view.container.querySelector("[data-panel-save]")!;
  expect(save.textContent).toBe(t("integrations.mcp.saveAndSignIn"));
  await click(save);
  const post = fake.requests("POST", "/api/users/Stephen/mcp-servers")[0];
  expect(post.body).toEqual({
    name: "mail",
    url: "https://mcp.example.test/mcp",
    secret: null,
    oauth: { clientId: "c1", clientSecret: FAKE },
  });
  expect(view.container.textContent).not.toContain(FAKE);
  expect(
    fake.requests("POST", "/api/users/Stephen/mcp-servers/mail/sign-in"),
  ).toHaveLength(1);
  expect(assign).toHaveBeenCalledWith("https://auth.example.com/authorize");
  // The page notes whose server it signed in, for the way back.
  expect(takeSignIn()).toEqual({
    server: "mail",
    target: { kind: "member", username: "Stephen" },
  });
  assign.mockRestore();
});

it("signs in from the row of a server that needs it", async () => {
  fake.scope("alice").servers.push(
    server("mail", {
      oauth: { clientId: null, signedIn: false, signInNeeded: true },
    }),
  );
  const assign = spyOn(window.location, "assign").mockImplementation(() => {});
  const view = await mount();
  const row = view.container.querySelector('[data-mcp-server-name="mail"]')!;
  expect(row.textContent).toContain(t("integrations.mcp.status.needsSignIn"));
  expect(row.querySelector("[data-connection-test]")).toBeNull();
  await click(row.querySelector("[data-mcp-sign-in]"));
  expect(assign).toHaveBeenCalledWith("https://auth.example.com/authorize");
  assign.mockRestore();
});

// Task b32e6781: the stored sign-in was refused. The connections list has no
// row for these servers, so the reason comes from the server list too.
it("offers a sign-in for a server whose old one is refused, on its row and at its save", async () => {
  fake.scope("alice").servers.push(
    server("mail", {
      oauth: { clientId: "c1", signedIn: true, signInNeeded: true },
    }),
    // No refresh token was given: the sign-in still works.
    server("notes", {
      oauth: { clientId: "c2", signedIn: false, signInNeeded: false },
    }),
  );
  const assign = spyOn(window.location, "assign").mockImplementation(() => {});
  const view = await mount();
  const row = (name: string) =>
    view.container.querySelector(`[data-mcp-server-name="${name}"]`)!;
  const shown = (name: string) => ({
    needs: row(name).textContent.includes(
      t("integrations.mcp.status.needsSignIn"),
    ),
    signIn: !!row(name).querySelector("[data-mcp-sign-in]"),
    test: !!row(name).querySelector("[data-connection-test]"),
    problem:
      row(name)
        .querySelector("[data-mcp-problem]")
        ?.getAttribute("data-mcp-problem") ?? null,
  });
  expect([shown("mail"), shown("notes")]).toEqual([
    // The pill says it; no second line does.
    { needs: true, signIn: true, test: false, problem: null },
    { needs: false, signIn: false, test: true, problem: null },
  ]);
  await click(row("mail").querySelector("[data-mcp-sign-in]"));
  expect(fake.requests("POST", `${PATH}/mail/sign-in`)).toHaveLength(1);
  expect(assign).toHaveBeenCalledWith("https://auth.example.com/authorize");

  // Its editor saves and signs in; the other one only saves, and offers the
  // sign-in with a button.
  const editor = async (name: string) => {
    await click(row(name).querySelector("[data-mcp-edit]"));
    const seen = {
      save: view.container.querySelector("[data-panel-save]")!.textContent,
      link: !!view.container.querySelector("[data-mcp-sign-in-again]"),
    };
    await click(view.container.querySelector("[data-panel-save]"));
    return seen;
  };
  expect(await editor("mail")).toEqual({
    save: t("integrations.mcp.saveAndSignIn"),
    link: false,
  });
  expect(fake.requests("POST", `${PATH}/mail/sign-in`)).toHaveLength(2);
  expect(await editor("notes")).toEqual({
    save: t("common.save"),
    link: true,
  });
  expect(fake.requests("POST", `${PATH}/notes/sign-in`)).toEqual([]);
  assign.mockRestore();
});

it("explains a refused sign-in redirect by its code", async () => {
  setApiShim(async (method, path) => {
    if (path === "/api/me/connections") return EMPTY_CONNECTIONS;
    if (path.endsWith("/secrets")) return { secrets: [] };
    if (method === "GET")
      return {
        servers: [
          server("mail", {
            oauth: { clientId: "c1", signedIn: true, signInNeeded: false },
          }),
        ],
      };
    throw new ApiError(502, "sign_in_failed", "x", {
      reason: "redirect_refused",
    });
  });
  const view = await mount();
  await click(view.container.querySelector("[data-mcp-edit]"));
  await click(view.container.querySelector("[data-mcp-sign-in-again]"));
  expect(view.getByRole("alert").textContent).toBe(
    t("settings.mcpServers.signInError.redirectRefused"),
  );
});

// A service that refuses the automatic client registration (a 403 from its
// registration endpoint) gets its own message, not the bare failure - it
// tells the member to paste the client ID the service's docs name. The
// notice of a code that came back to the page says the same.
it("explains a registration the service refused, in the form and in the returned notice", async () => {
  setApiShim(async (method, path) => {
    if (path === "/api/me/connections") return EMPTY_CONNECTIONS;
    if (path.endsWith("/secrets")) return { secrets: [] };
    if (method === "GET")
      return {
        servers: [
          server("mail", {
            oauth: { clientId: "c1", signedIn: true, signInNeeded: false },
          }),
        ],
      };
    throw new ApiError(502, "sign_in_failed", "x", {
      reason: "registration_refused",
    });
  });
  const view = await mount();
  await click(view.container.querySelector("[data-mcp-edit]"));
  await click(view.container.querySelector("[data-mcp-sign-in-again]"));
  const text = t("settings.mcpServers.signInError.registrationRefused");
  expect(view.getByRole("alert").textContent).toBe(text);
  expect(text).not.toBe(t("settings.mcpServers.signInFailed"));
  view.unmount();
  const notice = render(
    createElement(SignInNotice, {
      code: "registration_refused",
      server: "mail",
    }),
  );
  expect(notice.getByRole("alert").textContent).toBe(text);
});

// AGENTS.md "UI rules" (task ea76bd44): the secret a sign-in would make,
// named in its refusal, is Data.
it("names the secret in the way of a sign-in as data", async () => {
  setApiShim(async (method, path) => {
    if (path === "/api/me/connections") return EMPTY_CONNECTIONS;
    if (path.endsWith("/secrets")) return { secrets: [] };
    if (method === "GET")
      return {
        servers: [
          server("mail", {
            oauth: { clientId: "c1", signedIn: true, signInNeeded: false },
          }),
        ],
      };
    throw new ApiError(502, "sign_in_failed", "x", {
      reason: "secret_exists",
    });
  });
  const view = await mount();
  await click(view.container.querySelector("[data-mcp-edit]"));
  await click(view.container.querySelector("[data-mcp-sign-in-again]"));
  expect(dataChips(view.getByRole("alert"))).toEqual([
    oauthSecretNames("mail").refreshToken,
  ]);
});

// The returned sign-in's notice says the same, with the same look.
it("names the secret in the returned sign-in's notice as data", async () => {
  const view = render(
    createElement(SignInNotice, { code: "secret_exists", server: "mail" }),
  );
  expect(dataChips(view.getByRole("alert"))).toEqual([
    oauthSecretNames("mail").refreshToken,
  ]);
});

// The address's host, named in the refusal of a secret that does not list
// it, is Data.
it("names the host a saved secret does not list as data", async () => {
  setApiShim(async (method, path) => {
    if (path === "/api/me/connections") return EMPTY_CONNECTIONS;
    if (path.endsWith("/secrets")) return { secrets: [] };
    if (method === "GET") return { servers: [] };
    throw new ApiError(400, "secret_host_mismatch", "x");
  });
  const view = await mount();
  await click(view.container.querySelector("[data-integrations-add]"));
  await type(view, "[data-mcp-name]", "docs");
  await type(view, "[data-mcp-url]", "https://docs.example.com/mcp");
  await click(view.container.querySelector('[data-choice="none"]'));
  await click(view.container.querySelector("[data-panel-save]"));
  expect(dataChips(view.getByRole("alert"))).toEqual(["docs.example.com"]);
});

it("shows why a server is left out, and a Test only when it can run", async () => {
  fake
    .scope("alice")
    .servers.push(
      server("ok"),
      server("lost", { secret: "GONE" }),
      server("wrong", { secret: "ELSEWHERE" }),
      server("traded", { secret: "TRADED" }),
    );
  fake.scope("alice").secrets.push(
    secret("ELSEWHERE", { hosts: ["other.example.com"] }),
    secret("TRADED", {
      hosts: ["traded.example.com"],
      exchange: {
        url: "https://traded.example.com/oauth/token",
        body: { kind: "oauth", clientAuth: "basic" },
        id: "client-1",
        params: {},
        tokenField: "access_token",
        expiryField: "expires_in",
      },
    }),
  );
  const view = await mount();
  const row = (name: string) =>
    view.container.querySelector(`[data-mcp-server-name="${name}"]`)!;
  expect(row("lost").querySelector("[data-mcp-problem]")!.textContent).toBe(
    t("settings.connections.list.mcpSecretMissing"),
  );
  expect(row("wrong").querySelector("[data-mcp-problem]")!.textContent).toBe(
    t("settings.connections.list.mcpSecretHost", { host: "wrong.example.com" }),
  );
  expect(row("lost").querySelector("[data-connection-test]")).toBeNull();
  // Task 124eb47e: a secret with a token exchange cannot serve an MCP
  // server; the row says why and offers no Test.
  expect(row("traded").querySelector("[data-mcp-problem]")!.textContent).toBe(
    t("settings.connections.list.mcpSecretExchange"),
  );
  expect(row("traded").querySelector("[data-connection-test]")).toBeNull();
  // The row's Test runs on the row's own route; ConnectionTest.dom.test.tsx
  // owns the result's words.
  await click(row("ok").querySelector("[data-connection-test]"));
  expect(fake.requests("POST", `${PATH}/ok/test`)).toHaveLength(1);
  expect(
    row("ok").querySelector('[data-connection-test-result="ok"]'),
  ).not.toBeNull();
});

it("says an office server is replaced by your own one with the same name", async () => {
  fake.scope("office").servers.push(server("linear"));
  fake.connections = {
    ...EMPTY_CONNECTIONS,
    mcpServers: [
      {
        scope: "office",
        name: "linear",
        host: "linear.example.com",
        credential: false,
        secret: null,
        problem: null,
        overridden: true,
      },
    ],
  };
  const view = await mount({ kind: "office" });
  expect(
    view.container.querySelector("[data-mcp-overridden]")!.textContent,
  ).toBe(t("settings.connections.list.mcpOverridden"));
});

for (const [label, answer] of [
  ["answers with another shape", () => ({})],
  [
    "answers 404",
    () => {
      throw new ApiError(404, "not_found", "Not found");
    },
  ],
] as const)
  it(`shows the load failure, not a crash, when a server ${label}`, async () => {
    // Only the server list fails: the saved secrets load.
    const other: string[] = [];
    setApiShim(async (_method, path) => {
      if (path === "/api/me/connections") return EMPTY_CONNECTIONS;
      if (path === SECRETS) return { secrets: [] };
      if (path === PATH) return answer();
      other.push(path);
      return {};
    });
    const view = await mount();
    expect(view.getByRole("alert").textContent).toBe(
      t("settings.mcpServers.loadFailed"),
    );
    expect(other).toEqual([]);
  });

// Task 321e7b8e: a restored member's server whose secret came back without a
// value reaches no agent, as a missing secret does. Neither says a token is
// saved; a server whose secret has a value does.
it("a server whose secret has no value, or no secret, is left out and says no token is saved", async () => {
  fake
    .scope("alice")
    .servers.push(
      server("restored", { secret: "RESTORED" }),
      server("lost", { secret: "GONE" }),
      server("tok", { secret: "TOK" }),
    );
  fake
    .scope("alice")
    .secrets.push(
      secret("RESTORED", { hosts: ["restored.example.com"], needsValue: true }),
      secret("TOK", { hosts: ["tok.example.com"] }),
    );
  const view = await mount();
  const row = (name: string) =>
    view.container.querySelector(`[data-mcp-server-name="${name}"]`)!;
  const tokenSaved = t("integrations.mcp.status.token");
  const needsValue = t("integrations.secrets.needsValue");
  expect(
    ["restored", "lost", "tok"].map((name) => [
      row(name).querySelector("[data-mcp-problem]")?.textContent ?? null,
      row(name).textContent.includes(tokenSaved),
      row(name).textContent.includes(needsValue),
    ]),
  ).toEqual([
    [t("settings.connections.list.mcpSecretMissing"), false, true],
    [t("settings.connections.list.mcpSecretMissing"), false, true],
    [null, true, false],
  ]);
  expect(row("restored").querySelector("[data-connection-test]")).toBeNull();
});
