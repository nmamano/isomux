// The people who signed in at the company's provider and wait for an owner: on
// the owners' card (AskCard, entry.companyWaitingCard) and in Settings > Office >
// Sign-in, which still says it after the card is dismissed. From GET
// /api/company-sign-in/waiting; each button sends what the line showed, and the
// office answers with the list after it.
//
// Selectors for tests: [data-company-waiting] is the list, and in it
// [data-company-waiting-person="<id>"] each line, with
// [data-company-waiting-why="<why>"], [data-company-waiting-connect] (with
// data-confirm after the first click, and then [data-company-waiting-note]),
// [data-company-waiting-restore], [data-company-waiting-create], which opens
// [data-company-waiting-name] and [data-company-waiting-create-confirm],
// [data-company-waiting-dismiss] and [data-company-waiting-error].
// [data-company-waiting-more]: the list is full.

import { useEffect, useRef, useState } from "react";
import {
  COMPANY_LINES_MAX,
  waitingLineHasButton,
} from "../../shared/company-sign-in.ts";
import type {
  CompanyWaitingPersonWire,
  CompanyWaitingReq,
  CompanyWaitingRes,
} from "../../shared/contract-shapes.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { tagLook } from "../log-view/AskTags.tsx";
import { noTranslate } from "../no-translate.ts";
import { useAppState } from "../store.tsx";
import { hint, subLabel } from "./access-shared.tsx";
import { Data, dataList } from "./Data.tsx";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogInput,
  filledSecondaryBtn,
} from "./dialog-styles.ts";
import { HeldBar, HeldButton } from "./HeldBar.tsx";
import { LoadingDots } from "./LoadingDots.tsx";

const LIST = "/api/company-sign-in/waiting";
const GROUPS_SHOWN = 8;
const NO_LINES: readonly boolean[] = [];
const NOBODY: CompanyWaitingRes = { people: [], more: false };
const without = <T,>(of: Record<string, T>, id: string): Record<string, T> => {
  const { [id]: _old, ...rest } = of;
  return rest;
};

export function CompanyWaitingList({
  isMobile,
  loading = false,
  titled = false,
  after,
  wait = false,
  held = NO_LINES,
  onLines,
}: {
  isMobile: boolean;
  // The place expects a list, so it shows that one is on its way.
  loading?: boolean;
  // With a title of its own.
  titled?: boolean;
  // Loads the list again when it changes.
  after?: unknown;
  // What it waits for is not here yet: it asks nothing.
  wait?: boolean;
  // The lines that the place has until the list is here: whether each has the
  // button for a member (AskMemberWire.companyLines).
  held?: readonly boolean[];
  // The lines that it has now, as in `held`.
  onLines?: (lines: boolean[]) => void;
}) {
  const { t } = useI18n();
  const { users } = useAppState();
  const [list, setList] = useState<CompanyWaitingRes | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The name field of each line whose "Create as a new member" is open.
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const step = useConfirmStep();
  // Only the newest answer counts.
  const asked = useRef(0);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    if (wait) return;
    const mine = ++asked.current;
    apiFetch<CompanyWaitingRes>("GET", LIST)
      .then((res) => {
        if (mine === asked.current)
          setList(Array.isArray(res?.people) ? res : NOBODY);
      })
      // Not this person's to read, or the records cannot be read: the page
      // says that elsewhere. A list that is there stays.
      .catch(() => {
        if (mine === asked.current) setList((now) => now ?? NOBODY);
      });
  }, [users, after, again, wait]);
  useEffect(() => {
    if (list) onLines?.(list.people.map(waitingLineHasButton));
  }, [list, onLines]);

  async function send(
    { id, why, member }: CompanyWaitingPersonWire,
    what:
      | { do: "connect" | "restore" | "dismiss" }
      | { do: "create"; name: string },
  ) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setErrors((now) => without(now, id));
    try {
      const body: CompanyWaitingReq = { ...what, why, member };
      const res = await apiFetch<CompanyWaitingRes>(
        "POST",
        `${LIST}/${id}`,
        body,
      );
      asked.current++;
      setList(res);
      setNames((now) => without(now, id));
    } catch (e) {
      const error = e instanceof ApiError ? e : null;
      setErrors((now) => ({
        ...now,
        [id]: error?.message ?? t("common.saveFailed"),
      }));
      // The line is an old one.
      if (error?.status === 409) setAgain((n) => n + 1);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (list === null && held.length === 0)
    return loading ? <LoadingDots /> : null;
  if (list?.people.length === 0) return null;
  const title = t("settings.companySignIn.waiting.title");
  const button = {
    ...filledSecondaryBtn,
    ...(isMobile ? { padding: "8px 14px" } : {}),
  };

  // Gives a member away, or brings one back: a second click confirms. A line that
  // names another member by now asks again.
  const stepOf = (
    { id, member }: CompanyWaitingPersonWire,
    what: "connect" | "restore",
  ) => JSON.stringify([what, id, member]);
  function asksFirst(
    person: CompanyWaitingPersonWire,
    what: "connect" | "restore",
    member: string,
  ) {
    const key = stepOf(person, what);
    const armed = step.armed === key;
    return (
      <button
        type="button"
        {...{ [`data-company-waiting-${what}`]: "" }}
        {...(armed ? { "data-confirm": "" } : {})}
        {...step.bind(key)}
        disabled={busy}
        onClick={() => step.confirm(key, () => void send(person, { do: what }))}
        style={{ ...button, ...(armed ? armedConfirmLook : {}) }}
      >
        {armed
          ? t("common.confirmQuestion")
          : t(`settings.companySignIn.waiting.${what}`, { member })}
      </button>
    );
  }

  function line(person: CompanyWaitingPersonWire) {
    const { id, member } = person;
    const name = names[id];
    const typed = name?.trim() ?? "";
    return (
      <li key={id} data-company-waiting-person={id} style={lineStyle}>
        <Who person={person} />
        <div style={buttonsStyle}>
          {member !== null &&
            person.connect &&
            asksFirst(person, "connect", member)}
          {member !== null &&
            person.restore &&
            asksFirst(person, "restore", member)}
          <button
            type="button"
            data-company-waiting-create=""
            aria-expanded={name !== undefined}
            disabled={busy}
            onClick={() =>
              setNames((now) =>
                name === undefined
                  ? { ...now, [id]: person.newName }
                  : without(now, id),
              )
            }
            style={button}
          >
            {t("settings.companySignIn.waiting.create")}
          </button>
          <button
            type="button"
            data-company-waiting-dismiss=""
            disabled={busy}
            onClick={() => void send(person, { do: "dismiss" })}
            style={{ ...button, ...tagLook("dismiss") }}
          >
            {t("settings.companySignIn.waiting.dismiss")}
          </button>
        </div>
        {member !== null && step.armed === stepOf(person, "connect") && (
          <p
            data-company-waiting-note=""
            style={{ ...hint, margin: "8px 0 0" }}
          >
            {t("settings.companySignIn.waiting.connectNote", { member })}
          </p>
        )}
        {name !== undefined && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (typed) void send(person, { do: "create", name: typed });
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}
          >
            <input
              data-company-waiting-name=""
              autoFocus
              aria-label={t("settings.companySignIn.waiting.name")}
              placeholder={t("settings.companySignIn.waiting.name")}
              maxLength={64}
              value={name}
              onChange={(e) => {
                const { value } = e.target;
                setNames((now) => ({ ...now, [id]: value }));
              }}
              style={{ ...dialogInput, flex: "1 1 160px", width: "auto" }}
              {...noTranslate()}
            />
            <button
              type="submit"
              data-company-waiting-create-confirm=""
              disabled={busy || !typed}
              style={{
                ...cardActionBtn,
                ...(isMobile ? { padding: "8px 14px" } : {}),
                ...(busy || !typed ? { opacity: 0.5 } : {}),
              }}
            >
              {t("settings.companySignIn.waiting.createConfirm")}
            </button>
          </form>
        )}
        {errors[id] !== undefined && (
          <p
            role="status"
            data-company-waiting-error=""
            style={{ ...hint, margin: "8px 0 0", color: "var(--red-text)" }}
          >
            {errors[id]}
          </p>
        )}
      </li>
    );
  }

  return (
    <>
      {titled && <div style={{ ...subLabel, marginTop: 14 }}>{title}</div>}
      <ul
        {...(list ? { "data-company-waiting": "" } : { "aria-busy": true })}
        aria-label={title}
        style={{
          listStyle: "none",
          margin: "8px 0 12px",
          padding: 0,
          maxHeight: 420,
          overflowY: "auto",
          // Its end, above the card's own Dismiss.
          borderBottom: "1px solid var(--border)",
        }}
      >
        {list
          ? list.people.map(line)
          : held.slice(0, COMPANY_LINES_MAX).map((forMember, i) => (
              <li
                key={i}
                aria-hidden
                data-company-held-line={forMember ? "button" : "plain"}
                style={lineStyle}
              >
                <Who person={forMember ? ALIKE : NEW} held />
                <div style={buttonsStyle}>
                  {(
                    [
                      ...(forMember ? (["connect"] as const) : []),
                      "create",
                      "dismiss",
                    ] as const
                  ).map((what) => (
                    <HeldButton key={what} style={button}>
                      {t(`settings.companySignIn.waiting.${what}`, {
                        member: BLANK,
                      })}
                    </HeldButton>
                  ))}
                </div>
              </li>
            ))}
      </ul>
      {list?.more && (
        <p data-company-waiting-more="" style={{ ...hint, margin: "8px 0 0" }}>
          {t("settings.companySignIn.waiting.more")}
        </p>
      )}
    </>
  );
}

const lineStyle = {
  borderTop: "1px solid var(--border)",
  padding: "8px 0",
} as const;
const buttonsStyle = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  marginTop: 8,
} as const;

// What a held line draws. A longer name or more groups can add a line.
const BLANK = "\u00a0".repeat(10);
const ALIKE: CompanyWaitingPersonWire = {
  id: "",
  name: BLANK,
  email: BLANK + BLANK,
  groups: [BLANK],
  at: 0,
  why: "same-name",
  member: BLANK,
  connect: true,
  restore: false,
  newName: "",
};
const NEW: CompanyWaitingPersonWire = {
  ...ALIKE,
  why: "new",
  member: null,
  connect: false,
};

function Who({
  person,
  held = false,
}: {
  person: CompanyWaitingPersonWire;
  held?: boolean;
}) {
  const { t, rich, language } = useI18n();
  const { name, email, groups, why, member } = person;
  const who = member !== null && { member: <Data>{member}</Data> };
  const WHY = {
    new: () => t("settings.companySignIn.waiting.new"),
    "same-name": () =>
      who && rich("settings.companySignIn.waiting.sameName", who),
    "same-email": () =>
      who && rich("settings.companySignIn.waiting.sameEmail", who),
    // Restore is there for the 30 days, and only then `member` had the account.
    removed: () =>
      !who
        ? t("settings.companySignIn.waiting.removedLongAgo")
        : person.restore
          ? rich("settings.companySignIn.waiting.removed", who)
          : rich("settings.companySignIn.waiting.removedAlike", who),
  };
  const title = name ?? email;
  // The office puts the ones that its settings name first.
  const all = groups === "too-many" ? [] : groups;
  const shown = all.slice(0, GROUPS_SHOWN);
  const cut = shown.length < all.length;
  return (
    <>
      <HeldBar held={held} width="45%">
        <div
          style={{ fontSize: 12, fontWeight: 600, overflowWrap: "anywhere" }}
        >
          {title === null ? (
            t("settings.companySignIn.waiting.noName")
          ) : (
            <Data>{title}</Data>
          )}
          {name !== null && email !== null && (
            <span style={{ ...hint, fontWeight: 400 }} {...noTranslate()}>
              {" "}
              {email}
            </span>
          )}
        </div>
      </HeldBar>
      <HeldBar held={held} width="80%">
        <p style={{ ...hint, margin: "4px 0 0" }}>
          <span data-company-waiting-why={why}>{WHY[why]()}</span>{" "}
          {t("settings.companySignIn.waiting.tried", {
            time: formatDateTime(language, person.at, "monthDayTime"),
          })}
        </p>
      </HeldBar>
      {groups.length > 0 && (
        <HeldBar held={held} width="30%">
          <p
            style={{ ...hint, margin: "4px 0 0" }}
            title={cut ? all.join(", ") : undefined}
          >
            {groups === "too-many"
              ? t("settings.companySignIn.waiting.tooManyGroups")
              : rich("settings.companySignIn.waiting.groups", {
                  groups: (
                    <>
                      {dataList(shown)}
                      {cut && ", …"}
                    </>
                  ),
                })}
          </p>
        </HeldBar>
      )}
    </>
  );
}
