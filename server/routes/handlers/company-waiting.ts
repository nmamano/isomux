// The people who wait for an owner of company sign-in (task ab6183d8): opIds
// companySignIn.{waiting,decideWaiting}. Human-only (invite:manage). 404 while the
// feature is hidden, and 503 while its files cannot be read.
//
// Each click brings back what the page showed. It is asked again in the step that
// writes, and another answer changes nothing: the page can be old, and a seat or
// the auth mutex can take a while.

import {
  authorizeAtWrite,
  fail,
  ok,
  type HandlerResult,
  type RouteHandler,
} from "../executor.ts";
import type {
  CompanyWaitingReq,
  CompanyWaitingRes,
  CompanyWaitingWhy,
} from "../../../shared/contract-shapes.ts";
import { companySignInReady } from "../../../shared/company-sign-in.ts";
import { noteAuditTarget, requireAuditContext } from "../../audit-context.ts";
import { recordAudit } from "../../audit-store.ts";
import { companyStep, connectCompanyAccount } from "../../auth.ts";
import { ownerConnects } from "../../company-sign-in/accounts.ts";
import { addCompanyMember } from "../../company-sign-in/add-member.ts";
import { isJson } from "../../company-sign-in/files.ts";
import { tellNewMember } from "../../company-sign-in/new-member.ts";
import { companyRules } from "../../company-sign-in/settings.ts";
import {
  dismissWaiting,
  moreWait,
  waitingPeople,
  type WaitingPerson,
} from "../../company-sign-in/waiting.ts";
import { officeLockedNow } from "../../office-lock-gate.ts";
import { memberNameRefusal } from "../../users.ts";
import { recordsUnreadable } from "./company-sign-in.ts";
import type { UsersDeps } from "./users.ts";

export interface CompanyWaitingDeps extends Pick<
  UsersDeps,
  "restore" | "attributionFor"
> {
  // Runs `add` with a seat of the Enterprise Contract, as users.create. Null:
  // `add` made a member. The seat goes back when it answers a refusal or throws.
  addWithSeat(
    add: () => Promise<HandlerResult | null>,
  ): Promise<HandlerResult | null>;
}

type Ctx = Parameters<RouteHandler>[0];
type Found = { person: WaitingPerson } | { refusal: HandlerResult };

const WHYS: readonly CompanyWaitingWhy[] = [
  "new",
  "same-name",
  "same-email",
  "removed",
];
function readBody(body: unknown): CompanyWaitingReq | null {
  if (!isJson(body)) return null;
  const { member, name } = body;
  const why = WHYS.find((one) => one === body.why);
  if (!why || (member !== null && typeof member !== "string")) return null;
  switch (body.do) {
    case "connect":
    case "restore":
    case "dismiss":
      return { do: body.do, why, member };
    case "create":
      return typeof name === "string"
        ? { do: "create", why, member, name: name.trim() }
        : null;
    default:
      return null;
  }
}

const changed = () =>
  fail(409, "changed", "This changed since the page opened. Look again.");
const notSaved = () => {
  // No error text: it can name a file.
  console.error("[company-sign-in] an owner's decision was not saved");
  return fail(500, "not_saved", "The office could not save this.");
};

// The person, while all that the page showed is still so.
function find(id: string, asked: CompanyWaitingReq): Found {
  const people = waitingPeople();
  const rules = companyRules();
  if (!people || rules === "unreadable")
    return { refusal: recordsUnreadable() };
  if (!rules.on)
    return { refusal: fail(409, "off", "Company sign-in is off.") };
  const person = people.find(({ wire }) => wire.id === id);
  if (!person || officeLockedNow()) return { refusal: changed() };
  const { why, member, connect, restore } = person.wire;
  const fits =
    why === asked.why &&
    member === asked.member &&
    (asked.do !== "connect" || connect) &&
    (asked.do !== "restore" || restore);
  return fits ? { person } : { refusal: changed() };
}

function badName(name: string): HandlerResult | null {
  const refusal = memberNameRefusal(name);
  return (
    refusal &&
    fail(refusal.code === "name_taken" ? 409 : 422, refusal.code, refusal.error)
  );
}

export function companyWaitingHandlers(
  deps: CompanyWaitingDeps,
): Record<string, RouteHandler> {
  function list(): HandlerResult {
    const people = waitingPeople();
    return people
      ? ok({
          people: people.map(({ wire }) => wire),
          more: moreWait(),
        } satisfies CompanyWaitingRes)
      : recordsUnreadable();
  }

  // Each answers null when it is done. `again`: the caller and the person, asked
  // in the step that writes.
  async function connect(memberId: string, again: () => Found) {
    return connectCompanyAccount(memberId, () => {
      const now = again();
      if ("refusal" in now) return now.refusal;
      if (now.person.memberId !== memberId) return changed();
      ownerConnects(memberId, now.person.entry);
      noteAuditTarget(memberId);
      return null;
    });
  }

  async function restore(ctx: Ctx, memberId: string, again: () => Found) {
    const { actor } = requireAuditContext();
    const end = { refused: null as HandlerResult | null, saved: true };
    let person: WaitingPerson | null = null;
    const r = await deps.restore({
      id: memberId,
      agents: true,
      actor: deps.attributionFor(ctx.identity).createdBy,
      stillAllowed: () => {
        const now = again();
        if ("person" in now && now.person.memberId === memberId)
          person = now.person;
        else end.refused = "refusal" in now ? now.refusal : changed();
        return end.refused === null;
      },
      // The restore goes on without the account: the list then offers Connect.
      withRecord: () => {
        try {
          ownerConnects(memberId, person!.entry);
        } catch {
          end.saved = false;
        }
      },
    });
    if (end.refused) return end.refused;
    if (!r.ok) return fail(r.status, r.code, r.error);
    if (end.saved) {
      noteAuditTarget(memberId);
      return null;
    }
    // An error leaves no row of its own, and the member is back.
    recordAudit({
      actor,
      operation: "users.restore",
      targets: [memberId],
      fields: [],
    });
    return notSaved();
  }

  async function create(name: string, again: () => Found) {
    const { actor } = requireAuditContext();
    const refused = badName(name);
    if (refused) return refused;
    return deps.addWithSeat(() =>
      companyStep(() => {
        const now = again();
        if ("refusal" in now) return now.refusal;
        const taken = badName(name);
        if (taken) return taken;
        const { entry, inOwnersGroup } = now.person;
        try {
          noteAuditTarget(
            addCompanyMember({
              name,
              inOwnersGroup,
              identity: entry,
              actor,
              saveAccount: (userId) => ownerConnects(userId, entry),
            }),
          );
        } finally {
          tellNewMember();
        }
        return null;
      }),
    );
  }

  async function decide(
    ctx: Ctx,
    asked: CompanyWaitingReq,
  ): Promise<HandlerResult | null> {
    const { id } = ctx.params;
    const found = find(id, asked);
    if ("refusal" in found) return found.refusal;
    const atWrite = authorizeAtWrite(ctx);
    const again = (): Found =>
      atWrite.stillAllowed()
        ? find(id, asked)
        : { refusal: atWrite.refusal() ?? changed() };
    const { memberId } = found.person;
    if (asked.do === "restore")
      return memberId ? restore(ctx, memberId, again) : changed();
    try {
      if (asked.do === "connect")
        return memberId ? await connect(memberId, again) : changed();
      if (asked.do === "create") return await create(asked.name, again);
      return await companyStep(() => {
        const now = again();
        if ("refusal" in now) return now.refusal;
        dismissWaiting(id);
        return null;
      });
    } catch {
      return notSaved();
    }
  }

  return {
    "companySignIn.waiting": () =>
      companySignInReady() ? list() : fail(404, "not_found"),

    "companySignIn.decideWaiting": async (ctx) => {
      if (!companySignInReady()) return fail(404, "not_found");
      const asked = readBody(ctx.body);
      if (!asked) return fail(422, "invalid_request");
      return (await decide(ctx, asked)) ?? list();
    },
  };
}
