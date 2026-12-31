// What /api/session tells the browser, and what each question costs.
//
// Three callers ask it. The sign-in guard asks the bare question and must not
// wait on the store. The top bar asks `?account=1`: it shows the account's
// address, which an email change moves after the session was issued, so it
// reads the account and nothing else. The landing asks `?offices=1` for its
// cards, and each card carries the office's plan, and whether the account has
// an enterprise account: one with that and no office is sent to /enterprise.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { Session } from "next-auth";
import * as authModule from "../../../auth";
import * as servicesModule from "../../../lib/services.server";
import type { ProgressView } from "../../../lib/services.server";
import type { SessionView } from "../../../lib/session-view";

let session: Session | null = null;
// Each stand-in service records its name when the route calls it.
let calls: string[] = [];
// While set, each stand-in service waits for it before it answers.
let gate: Promise<void> | null = null;
// What the stand-in enterprise read answers.
let enterprise = false;
// What the stand-in operator read answers.
let operator = false;
// What the stand-in office read answers; null is the one default office.
let offices: ProgressView[] | null = null;

const SESSION_EMAIL = "old@example.com";
const ACCOUNT_EMAIL = "new@example.com";

const tier: ProgressView["tier"] = {
  label: "Entry",
  specification: "4 vCPU, 8 GB RAM, 100 GB SSD",
  customerPrice: { amounts: { USD: 9, EUR: 8 }, billingPeriod: "month" },
  currency: "EUR" as const,
};

// Only the fields the route maps are read; the rest of the projection never
// reaches the browser.
const office = {
  instanceId: "i-1",
  officeName: "acme",
  hostname: "acme.isomux.app",
  ready: true,
  ended: false,
  serviceState: "live",
  attention: [],
  tier,
} as unknown as ProgressView;

// Outside a Next request `auth()` throws, and the services need a database.
// A module mock outlives this file in Bun's shared test process, so the real
// exports are copied out first and put back when this file is done.
const realAuth = { ...authModule };
const realServices = { ...servicesModule };
await mock.module("../../../auth", () => ({
  ...realAuth,
  auth: async () => session,
}));
await mock.module("../../../lib/services.server", () => ({
  ...realServices,
  officesForAccount: async () => {
    calls.push("officesForAccount");
    if (gate) await gate;
    return offices ?? [office];
  },
  accountSettings: async () => {
    calls.push("accountSettings");
    if (gate) await gate;
    return { email: ACCOUNT_EMAIL, google: false };
  },
  accountHasEnterprise: async (accountId: string) => {
    calls.push(`accountHasEnterprise:${accountId}`);
    if (gate) await gate;
    return enterprise;
  },
  accountIsOperator: async (accountId: string) => {
    calls.push(`accountIsOperator:${accountId}`);
    if (gate) await gate;
    return operator;
  },
}));
afterAll(async () => {
  await mock.module("../../../auth", () => realAuth);
  await mock.module("../../../lib/services.server", () => realServices);
});

const { GET } = await import("./route");

async function ask(query: string): Promise<SessionView> {
  const response = await GET(
    new Request(`http://localhost:3000/api/session${query}`),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()) as SessionView;
}

beforeEach(() => {
  session = {
    accountId: "account-1",
    user: { email: SESSION_EMAIL },
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  };
  calls = [];
  gate = null;
  enterprise = false;
  operator = false;
  offices = null;
});

describe("GET /api/session", () => {
  test("signed out: no store work, whatever was asked", async () => {
    session = null;
    for (const query of ["", "?account=1", "?offices=1"]) {
      expect([query, await ask(query)]).toEqual([query, { signedIn: false }]);
    }
    expect(calls).toEqual([]);
  });

  test("the bare probe answers from the session alone", async () => {
    expect(await ask("")).toEqual({
      signedIn: true,
      email: SESSION_EMAIL,
      offices: null,
      enterprise: null,
      operator: null,
    });
    expect(calls).toEqual([]);
  });

  test("?account=1 answers the account's address and reads no offices", async () => {
    expect(await ask("?account=1")).toEqual({
      signedIn: true,
      email: ACCOUNT_EMAIL,
      offices: null,
      enterprise: null,
      operator: false,
    });
    expect(calls.sort()).toEqual([
      "accountIsOperator:account-1",
      "accountSettings",
    ]);
  });

  // The top bar's link to /ops (task 639b302f): the flag of the signed-in
  // account, read on the top bar's question only.
  test("?account=1 says whether the signed-in account is an operator", async () => {
    expect(await ask("?account=1")).toMatchObject({ operator: false });
    operator = true;
    expect(await ask("?account=1")).toMatchObject({ operator: true });
  });

  test("?account=1 starts both reads before either answers", async () => {
    let open!: () => void;
    gate = new Promise<void>((res) => (open = res));
    const view = ask("?account=1");
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect([...calls].sort()).toEqual([
      "accountIsOperator:account-1",
      "accountSettings",
    ]);
    open();
    expect(await view).toMatchObject({ signedIn: true, email: ACCOUNT_EMAIL });
  });

  test("?offices=1 lists each office with its plan", async () => {
    const view = await ask("?offices=1");
    expect(view).toEqual({
      signedIn: true,
      email: ACCOUNT_EMAIL,
      offices: [
        {
          instanceId: "i-1",
          officeName: "acme",
          hostname: "acme.isomux.app",
          ready: true,
          ended: false,
          poweredOff: false,
          notAnswering: false,
          plan: tier,
        },
      ],
      enterprise: false,
      operator: null,
    });
    expect(calls.sort()).toEqual([
      "accountHasEnterprise:account-1",
      "accountSettings",
      "officesForAccount",
    ]);
  });

  // A suspended office's box is powered off (task 4f950673 sign-off), and its
  // projection may still say ready.
  test("?offices=1 marks a suspended office powered off", async () => {
    offices = [
      office,
      {
        ...office,
        instanceId: "i-2",
        serviceState: "suspended",
      },
      {
        ...office,
        instanceId: "i-3",
        serviceState: "deprovisioned",
        ready: false,
        ended: true,
      },
    ];
    const view = await ask("?offices=1");
    expect(view.signedIn).toBe(true);
    if (!view.signedIn) return;
    expect(
      view.offices?.map((card) => [card.instanceId, card.poweredOff]),
    ).toEqual([
      ["i-1", false],
      ["i-2", true],
      ["i-3", false],
    ]);
  });

  // A down office stays ready in the projection (task ffed43ae). The browser
  // gets the flag alone, never the attention items.
  test("?offices=1 marks an office that does not answer, and sends no attention item", async () => {
    const attention = (kind: ProgressView["attention"][number]["kind"]) =>
      [
        { kind, summary: "Words of the projection." },
      ] as ProgressView["attention"];
    offices = [
      { ...office, attention: attention("office_down") },
      {
        ...office,
        instanceId: "i-2",
        attention: attention("office_problem"),
      },
    ];
    const view = await ask("?offices=1");
    expect(view.signedIn).toBe(true);
    if (!view.signedIn) return;
    const card = {
      officeName: "acme",
      hostname: "acme.isomux.app",
      ready: true,
      ended: false,
      poweredOff: false,
      plan: tier,
    };
    expect(view.offices).toEqual([
      { ...card, instanceId: "i-1", notAnswering: true },
      { ...card, instanceId: "i-2", notAnswering: false },
    ]);
  });

  test("?offices=1 says whether the signed-in account has an enterprise account", async () => {
    enterprise = true;
    expect(await ask("?offices=1")).toMatchObject({ enterprise: true });
    expect(calls).toContain("accountHasEnterprise:account-1");
  });

  // The two reads do not depend on each other (task 459936c8).
  test("?offices=1 starts both reads before either answers", async () => {
    let open!: () => void;
    gate = new Promise<void>((res) => (open = res));
    const view = ask("?offices=1");
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect([...calls].sort()).toEqual([
      "accountHasEnterprise:account-1",
      "accountSettings",
      "officesForAccount",
    ]);
    open();
    expect(await view).toMatchObject({ signedIn: true, email: ACCOUNT_EMAIL });
  });
});
