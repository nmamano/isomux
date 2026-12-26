// Company sign-in, the first sign-in of a new person (task ab6183d8, part 3):
// owner Morgan's office at a test provider, with a real HTTP seat service where
// seats count. Call resetNewPeople() from afterEach.

import { expect } from "bun:test";
import { mkdirSync, rmdirSync } from "fs";
import { join } from "path";
import { officeAuditStore } from "../audit-store.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { resetOfficeLockGate } from "../office-lock-gate.ts";
import { getUserById, getUserByName, listUsers } from "../users.ts";
import type {
  CompanyAccessWire,
  CompanyWaitingPersonWire,
  CompanyWaitingReq,
  CompanyWaitingRes,
} from "../../shared/contract-shapes.ts";
import { en } from "../../shared/i18n/en.ts";
import type { AskMemberWire, UserRecord } from "../../shared/types.ts";
import {
  Browser,
  anotherSession,
  api,
  chooseAccess,
  code,
  connect,
  idOf,
  liveOffice,
  newProvider,
  resetCompanyFixture,
  staff,
  until,
} from "./company-sign-in-fixture.ts";
import { fakeSeatService, ok } from "./fake-seat-service.ts";
import type { TestServer } from "./harness.ts";
import type { TestPerson } from "./oidc-test-provider.ts";

type Service = ReturnType<typeof fakeSeatService>;
export let service: Service | null = null;
export async function resetNewPeople(): Promise<void> {
  resetOfficeLockGate();
  await resetCompanyFixture();
  service?.stop();
  service = null;
}

export const names = () =>
  listUsers()
    .map((u) => u.name)
    .sort();
export const person = (
  name: string,
  over: Partial<TestPerson> = {},
): TestPerson => ({
  ...staff(name.toLowerCase().replace(" ", ".")),
  name,
  ...over,
});

// The office, where a first sign-in makes a member. `seats`: it is in an
// Enterprise Contract, and `service` answers.
export async function openOffice(
  over: Partial<CompanyAccessWire> = {},
  { seats = false, provider = newProvider() } = {},
) {
  if (seats) service = fakeSeatService();
  const made = await liveOffice(provider, {
    server: {
      startServer: {
        installKind: "self-hosted",
        ...(service && {
          enterpriseSeats: { url: service.url, timeoutMs: 5000 },
        }),
      },
    },
  });
  const { srv, owner } = made;
  const session = owner.rawSessionId;
  if (seats) {
    await api(srv, "/api/office/enterprise", {
      method: "PUT",
      session,
      body: { enabled: true },
    });
    const secret = { method: "POST", session, body: { secret: "isx_ent_1_a" } };
    const r = await api(srv, "/api/office/enterprise/secret", secret);
    expect(r.status).toBe(200);
    service!.calls.length = 0;
  }
  await chooseAccess(srv, owner, { autoMembers: true, ...over });
  startOfficeCompanyChecks();
  return { ...made, session };
}
export type Office = Awaited<ReturnType<typeof openOffice>>;

export async function comes(
  { srv, p }: Pick<Office, "srv" | "p">,
  who: TestPerson,
) {
  p.person = who;
  const b = new Browser(srv);
  const res = await b.signIn(p);
  return { b, res, user: b.user(), page: pageOf(await res.text()) };
}
// The page of company sign-in that this is, by its text in the catalog.
type Page = Extract<keyof typeof en, `preAuth.company.${string}`>;
const PAGES = [
  "unknownPerson",
  "waiting",
  "notAllowed",
  "changed",
  "setUp",
  "noSeat",
  "seatRefused",
  "notSaved",
  "busy",
] as const;
const plain = (text: string) =>
  text.replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&quot;/g, '"');
export const pageOf = (html: string) =>
  PAGES.find((kind) =>
    plain(html).includes(en[`preAuth.company.${kind}` as Page] as string),
  ) ?? null;

// What a member can do and hears of.
export const given = ({
  role,
  allowedRooms,
  pack,
  notifRooms,
}: UserRecord) => ({
  role,
  allowedRooms,
  pack,
  notifRooms: [...notifRooms].sort(),
});
export const lines = (prefix: string) =>
  officeAuditStore()
    .list({ operation: prefix, limit: 50 })
    .items.sort((a, b) => a.sequence - b.sequence)
    .map((e) => [
      e.actor.kind,
      e.operation,
      e.targets.map((id) => getUserById(id)?.name).join(),
    ]);

// The cards of company sign-in in the Inbox of this session.
export async function cards(
  srv: TestServer,
  session: string,
): Promise<AskMemberWire[]> {
  const r = await srv.http("/api/asks", { rawSessionId: session });
  expect(r.status).toBe(200);
  return ((await r.json()) as AskMemberWire[]).filter(
    (a) => a.office?.feature === "company-sign-in",
  );
}

// ---- Seats ----

export const seatCalls = () => service!.calls.map((c) => c.body.add);
// The service heard how many members there are now, and that nobody came.
export async function seatGoesBack(): Promise<void> {
  await until(() => seatCalls().at(-1) === false);
  expect(service!.calls.at(-1)!.body.members).toBe(names().length);
}
// The service answers when the test says so.
export function slowSeats(): () => void {
  const gate = Promise.withResolvers<void>();
  service!.respond(async (call) => {
    if (call.body.add) await gate.promise;
    return ok();
  });
  return () => gate.resolve();
}

// No write of `file` works until the answer is called.
export function block(srv: TestServer, file: string): () => void {
  const inTheWay = join(srv.stateRoot, `${file}.tmp`);
  mkdirSync(inTheWay);
  return () => rmdirSync(inTheWay);
}

// ---- Who waits for an owner ----

// What the page of this session shows.
export async function waiting(
  o: Pick<Office, "srv" | "session">,
): Promise<CompanyWaitingRes> {
  const r = await api(o.srv, "/api/company-sign-in/waiting", {
    session: o.session,
  });
  expect(r.status).toBe(200);
  return r.body as unknown as CompanyWaitingRes;
}
// The one person there.
export async function onlyOne(
  o: Pick<Office, "srv" | "session">,
): Promise<CompanyWaitingPersonWire> {
  const { people } = await waiting(o);
  expect(people).toHaveLength(1);
  return people[0];
}
// A click on the line of `shown`: the status and the code of the answer.
export async function click(
  o: Pick<Office, "srv" | "session">,
  shown: Pick<CompanyWaitingPersonWire, "id" | "why" | "member">,
  what: CompanyWaitingReq["do"],
  name?: string,
): Promise<[number, unknown]> {
  const { id, why, member } = shown;
  const r = await api(o.srv, `/api/company-sign-in/waiting/${id}`, {
    method: "POST",
    session: o.session,
    body: { do: what, why, member, ...(name === undefined ? {} : { name }) },
  });
  // A click that worked answers the list after it.
  if (r.status === 200) expect(r.body as unknown).toEqual(await waiting(o));
  return [r.status, code(r)];
}
export async function removeMember(o: Office, name: string): Promise<string> {
  const id = idOf(name);
  const r = await api(o.srv, `/api/users/${encodeURIComponent(name)}`, {
    method: "DELETE",
    session: o.session,
  });
  expect(r.status).toBeLessThan(300);
  return id;
}
// Delete now: the 30 days in Removed members are over.
export async function purgeMember(o: Office, id: string): Promise<void> {
  const r = await api(o.srv, `/api/removed-members/${id}`, {
    method: "DELETE",
    session: o.session,
  });
  expect(r.status).toBeLessThan(300);
}
// A member who is connected to the account of `who`, in their own session.
export async function connected(
  o: Office,
  name: string,
  who: TestPerson = person(name),
): Promise<string> {
  const session = getUserByName(name)
    ? await anotherSession(name)
    : (await o.srv.seedMember(name)).rawSessionId;
  o.p.person = who;
  await connect(o.srv, session, name, o.p);
  return session;
}
