// Every redirect the signup route answers lands on the storefront's configured
// origin. Behind the VPS proxy the request URL carries the container's own
// origin, so each request here does too: a Location built from the request URL
// would send the customer to localhost.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { Session } from "next-auth";
import * as authModule from "../../../auth";
import * as languageModule from "../../../lib/i18n/request.server";
import * as servicesModule from "../../../lib/services.server";
import type {
  DropOfficeResult,
  SignupPageState,
  SignupResult,
} from "../../../lib/services.server";

const ORIGIN = "https://storefront.example.com";
const CONTAINER = "http://localhost:3000";
process.env.AUTH_URL = ORIGIN;

let session: Session | null = null;
let pageState: SignupPageState = { kind: "new" };
let continued: SignupResult | { ok: false; officeName: string } = {
  ok: false,
  reason: "",
};
let signedUp: SignupResult = { ok: false, reason: "" };
let dropped: DropOfficeResult = { kind: "form" };
/** The account and office of each drop the route asked for. */
let drops: [string, string][] = [];
// Each stand-in service records its name when the route calls it.
let calls: string[] = [];

// Outside a Next request `auth()` and `next/headers` throw, and the services
// need a database: the session, the language and the business answers
// are stand-ins. The origin check is the real one.
//
// A module mock outlives this file in Bun's shared test process and patches
// the bindings other files already imported, so the real exports are copied
// out first and put back when this file is done.
const realAuth = { ...authModule };
const realLanguage = { ...languageModule };
const realServices = { ...servicesModule };
await mock.module("../../../auth", () => ({
  ...realAuth,
  auth: async () => session,
}));
await mock.module("../../../lib/i18n/request.server", () => ({
  ...realLanguage,
  languageForRequest: async () => "en",
}));
await mock.module("../../../lib/services.server", () => ({
  ...realServices,
  signupPageState: async () => {
    calls.push("signupPageState");
    return pageState;
  },
  continueSignup: async () => {
    calls.push("continueSignup");
    return continued;
  },
  signUpOffice: async () => {
    calls.push("signUpOffice");
    return signedUp;
  },
  dropUnpaidOffice: async (
    _language: string,
    accountId: string,
    officeName: string,
  ) => {
    calls.push("dropUnpaidOffice");
    drops.push([accountId, officeName]);
    return dropped;
  },
}));
afterAll(async () => {
  await mock.module("../../../auth", () => realAuth);
  await mock.module("../../../lib/i18n/request.server", () => realLanguage);
  await mock.module("../../../lib/services.server", () => realServices);
});

const { POST } = await import("./route");

let address = 30;

function signupPost(fields: Record<string, string>, origin = ORIGIN): Request {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return new Request(`${CONTAINER}/api/signup`, {
    method: "POST",
    headers: { origin, "x-forwarded-for": `192.0.2.${address++}` },
    body: form,
  });
}

function location(response: Response): URL {
  expect(response.status).toBe(303);
  const value = response.headers.get("location") ?? "";
  expect(value).not.toBe("");
  return new URL(value);
}

const signedIn: Session = {
  accountId: "account-1",
  expires: new Date(Date.now() + 3_600_000).toISOString(),
};

beforeEach(() => {
  session = signedIn;
  pageState = { kind: "new" };
  calls = [];
  dropped = { kind: "form" };
  drops = [];
});

describe("POST /api/signup redirects to the configured origin", () => {
  test("not signed in: to sign-in", async () => {
    session = null;
    const target = location(await POST(signupPost({})));
    expect(target.origin).toBe(ORIGIN);
    expect(target.pathname).toBe("/signin");
  });

  test("continuing an office that already exists: to that office", async () => {
    pageState = { kind: "continue", officeName: "acme", plan: "office" };
    continued = { ok: false, officeName: "acme" };
    const target = location(
      await POST(signupPost({ signupIntent: "continue", officeName: "acme" })),
    );
    expect(target.origin).toBe(ORIGIN);
    expect(target.pathname).toBe("/office/acme");
  });

  test("a refused continue: back to the form with its reason", async () => {
    pageState = { kind: "continue", officeName: "acme", plan: "office" };
    continued = { ok: false, reason: "continue-refused" };
    const target = location(
      await POST(signupPost({ signupIntent: "continue", officeName: "acme" })),
    );
    expect(target.origin).toBe(ORIGIN);
    expect(target.pathname).toBe("/signup");
    expect(target.searchParams.get("error")).toBe("continue-refused");
  });

  test("a new-office post with a key reaches the new-office service; its refusal goes back to the form with its reason and the name", async () => {
    signedUp = { ok: false, reason: "signup-refused" };
    const target = location(
      await POST(
        signupPost({
          signupIntent: "new",
          officeName: "acme",
          plan: "standard",
          customerSshKey: "ssh-ed25519 AAAA",
        }),
      ),
    );
    expect(target.origin).toBe(ORIGIN);
    expect(target.pathname).toBe("/signup");
    expect(target.searchParams.get("error")).toBe("signup-refused");
    expect(target.searchParams.get("name")).toBe("acme");
    expect(calls).toContain("signUpOffice");
    expect(calls).not.toContain("continueSignup");
  });
});

// The intent field is the only branch selector: "new" opens the new-office
// path, "continue" the continuation, and anything else is refused before the
// route reads the account's state or calls a service.
describe("POST /api/signup selects its path only by signupIntent", () => {
  const newOffice = {
    officeName: "acme",
    plan: "standard",
    customerSshKey: "ssh-ed25519 AAAA",
  };

  test("a missing or unknown intent is refused before any service", async () => {
    for (const signupIntent of [undefined, "Continue", "renew", "new-office"]) {
      calls = [];
      const response = await POST(
        signupPost(
          signupIntent === undefined
            ? newOffice
            : { ...newOffice, signupIntent },
        ),
      );
      expect([signupIntent, response.status]).toEqual([signupIntent, 400]);
      expect([signupIntent, calls]).toEqual([signupIntent, []]);
    }
  });

  // A tab left open: the office was dropped, expired or paid in another one.
  test.each(["new", "paid"] as const)(
    "intent continue with no office held (%s) is answered by the continuation, with the name",
    async (kind) => {
      pageState = { kind };
      continued = { ok: false, reason: "continue-refused" };
      const target = location(
        await POST(
          signupPost({ signupIntent: "continue", officeName: "acme" }),
        ),
      );
      expect([target.origin, target.pathname]).toEqual([ORIGIN, "/signup"]);
      // Without the name, an account with a paid office is sent home and
      // never reads the reason.
      expect(Object.fromEntries(target.searchParams)).toEqual({
        error: "continue-refused",
        name: "acme",
      });
      expect(calls).not.toContain("signUpOffice");
    },
  );

  test("intent continue for an office paid in another tab goes to that office", async () => {
    pageState = { kind: "paid" };
    continued = { ok: false, officeName: "acme" };
    const target = location(
      await POST(signupPost({ signupIntent: "continue", officeName: "acme" })),
    );
    expect(target.pathname).toBe("/office/acme");
  });

  test("intent continue for another name than the reserved one is a conflict", async () => {
    pageState = { kind: "continue", officeName: "acme", plan: "office" };
    const response = await POST(
      signupPost({ signupIntent: "continue", officeName: "other" }),
    );
    expect(response.status).toBe(409);
    expect(calls).not.toContain("continueSignup");
  });
});

// "Choose another name or plan": the service decides if the office goes
// (web-drop-office.test.ts); the route says who asks and where the visitor
// lands.
describe("POST /api/signup with intent change", () => {
  const change = { signupIntent: "change", officeName: "acme" };

  test("the office is dropped for the session's account, and the form opens with its name and the plan", async () => {
    // The page state does not gate it: "paid" is an office paid in another tab.
    for (const state of [
      { kind: "continue", officeName: "acme", plan: "office" },
      { kind: "paid" },
      { kind: "new" },
    ] as const) {
      pageState = state;
      drops = [];
      const target = location(
        await POST(
          signupPost({ ...change, plan: "poweruser", accountId: "account-2" }),
        ),
      );
      expect(drops).toEqual([["account-1", "acme"]]);
      expect([target.origin, target.pathname]).toEqual([ORIGIN, "/signup"]);
      expect(Object.fromEntries(target.searchParams)).toEqual({
        name: "acme",
        plan: "poweruser",
      });
    }
    expect(calls).not.toContain("signUpOffice");
    expect(calls).not.toContain("continueSignup");
  });

  test("a plan that is not on sale is left out", async () => {
    const target = location(
      await POST(signupPost({ ...change, plan: "nope" })),
    );
    expect(Object.fromEntries(target.searchParams)).toEqual({ name: "acme" });
  });

  test("an office that was paid: to that office", async () => {
    dropped = { kind: "paid" };
    const target = location(
      await POST(signupPost({ ...change, plan: "poweruser" })),
    );
    expect([target.origin, target.pathname]).toEqual([ORIGIN, "/office/acme"]);
  });

  test("a refusal goes back to the held office with its reason, and keeps the plan for the next press", async () => {
    dropped = { kind: "refused", reason: "drop-refused" };
    const target = location(
      await POST(signupPost({ ...change, plan: "poweruser" })),
    );
    expect([target.origin, target.pathname]).toEqual([ORIGIN, "/signup"]);
    expect(target.searchParams.get("error")).toBe("drop-refused");
    expect(target.searchParams.get("plan")).toBe("poweruser");
  });

  test("a post from another site, or with no session, drops nothing", async () => {
    const foreign = await POST(
      signupPost({ ...change, plan: "poweruser" }, "https://evil.example"),
    );
    expect(foreign.status).toBe(403);
    session = null;
    const target = location(await POST(signupPost(change)));
    expect(target.pathname).toBe("/signin");
    expect(drops).toEqual([]);
  });
});
