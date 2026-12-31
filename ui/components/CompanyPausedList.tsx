// The members whom company sign-in paused, for an owner: on the owners' card
// (AskCard, entry.companyPausedCard) and in Settings > Office > Sign-in, which
// still says it after the card is dismissed. Read from GET
// /api/company-sign-in/paused, again when the members or `after` change. Remove
// member is on the lines of refused members only: a hold is an outage, not a
// person who left. A second click confirms, with the note that Settings has.
//
// Selectors for tests: [data-company-paused] is the list, and
// [data-company-paused-member] each line, with the username; in a line,
// [data-company-remove] and, with data-confirm after the first click,
// [data-company-remove-error].

import { useEffect, useState } from "react";
import { COMPANY_LINES_MAX } from "../../shared/company-sign-in.ts";
import type {
  CompanyPauseCause,
  CompanyPausedMemberWire,
  CompanyPausedRes,
} from "../../shared/contract-shapes.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { useAppState } from "../store.tsx";
import { codeStyle, hint, subLabel } from "./access-shared.tsx";
import { Data } from "./Data.tsx";
import { armedConfirmLook, filledSecondaryBtn } from "./dialog-styles.ts";
import { HeldBar, HeldButton } from "./HeldBar.tsx";
import { LoadingDots } from "./LoadingDots.tsx";

const NO_LINES: readonly boolean[] = [];
const CAUSE_KEYS = {
  provider: "settings.companySignIn.paused.provider",
  groups: "settings.companySignIn.paused.groups",
  not_checked: "settings.companySignIn.paused.notChecked",
  sign_in_again: "settings.companySignIn.paused.signInAgain",
} as const satisfies Record<CompanyPauseCause, string>;

export function CompanyPausedList({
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
  const [members, setMembers] = useState<CompanyPausedMemberWire[] | null>(
    null,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const step = useConfirmStep();

  useEffect(() => {
    if (wait) return;
    let current = true;
    apiFetch<CompanyPausedRes>("GET", "/api/company-sign-in/paused")
      .then((res) => {
        if (current) setMembers(Array.isArray(res?.members) ? res.members : []);
      })
      // Not this person's to read, or the records cannot be read: the page
      // says that elsewhere. A list that is there stays.
      .catch(() => {
        if (current) setMembers((now) => now ?? []);
      });
    return () => {
      current = false;
    };
  }, [users, after, wait]);
  useEffect(() => {
    if (members) onLines?.(members.map(({ refused }) => refused));
  }, [members, onLines]);

  async function remove(username: string) {
    setRemoving(username);
    setErrors(({ [username]: _old, ...rest }) => rest);
    try {
      await apiFetch("DELETE", `/api/users/${encodeURIComponent(username)}`);
      setMembers((now) => now?.filter((m) => m.username !== username) ?? null);
    } catch (e) {
      setErrors((now) => ({
        ...now,
        [username]:
          e instanceof ApiError
            ? e.message
            : t("settings.profile.deleteFailed"),
      }));
    } finally {
      setRemoving(null);
    }
  }

  if (members === null && held.length === 0)
    return loading ? <LoadingDots /> : null;
  if (members?.length === 0) return null;
  const title = t("settings.companySignIn.paused.title");
  const removeStyle = {
    ...filledSecondaryBtn,
    ...(isMobile ? { padding: "8px 14px" } : {}),
  };
  const list = (
    <ul
      {...(members ? { "data-company-paused": "" } : { "aria-busy": true })}
      aria-label={title}
      style={{
        listStyle: "none",
        margin: "8px 0 0",
        padding: 0,
        maxHeight: 360,
        overflowY: "auto",
      }}
    >
      {!members &&
        held.slice(0, COMPANY_LINES_MAX).map((button, i) => (
          <li
            key={i}
            aria-hidden
            data-company-held-line={button ? "button" : "plain"}
            style={lineStyle}
          >
            <Line member={button ? REFUSED : ON_HOLD} held />
            {button && (
              <HeldButton style={removeStyle}>
                {t("asks.action.button.memberRemove")}
              </HeldButton>
            )}
          </li>
        ))}
      {members?.map((member) => {
        const { username } = member;
        const armed = step.armed === username;
        return (
          <li
            key={username}
            data-company-paused-member={username}
            style={lineStyle}
          >
            <Line member={member} />
            {member.refused && (
              <button
                type="button"
                data-company-remove=""
                {...(armed ? { "data-confirm": "" } : {})}
                {...step.bind(username)}
                disabled={removing !== null}
                onClick={() =>
                  step.confirm(username, () => void remove(username))
                }
                style={{
                  ...removeStyle,
                  ...(armed ? armedConfirmLook : {}),
                }}
              >
                {t(
                  armed
                    ? "common.confirmQuestion"
                    : "asks.action.button.memberRemove",
                )}
              </button>
            )}
            {armed && (
              <p style={{ ...hint, margin: 0, flexBasis: "100%" }}>
                {t("settings.profile.deleteNote")}{" "}
                {t("asks.action.removePasses")}
              </p>
            )}
            {errors[username] !== undefined && (
              <p
                role="status"
                data-company-remove-error=""
                style={{
                  ...hint,
                  margin: 0,
                  flexBasis: "100%",
                  color: "var(--red-text)",
                }}
              >
                {errors[username]}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
  if (!titled) return list;
  return (
    <>
      <div style={{ ...subLabel, marginTop: 14 }}>{title}</div>
      {list}
    </>
  );
}

const lineStyle = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "flex-start",
  gap: 8,
  borderTop: "1px solid var(--border)",
  padding: "8px 0",
} as const;

// What a held line draws. What is off or waits until the end of the pause, and
// the words of the provider, add lines.
const REFUSED: CompanyPausedMemberWire = {
  username: "\u00a0",
  owner: false,
  refused: true,
  since: 0,
  cause: "groups",
  detail: null,
  waits: { schedules: 0, webhooks: 0, scheduledMessages: 0 },
};
const ON_HOLD: CompanyPausedMemberWire = {
  ...REFUSED,
  refused: false,
  cause: "not_checked",
};

function Line({
  member,
  held = false,
}: {
  member: CompanyPausedMemberWire;
  held?: boolean;
}) {
  const { t, tn, language } = useI18n();
  const { schedules, webhooks, scheduledMessages } = member.waits;
  const off = [
    schedules && tn("settings.companySignIn.paused.schedules", schedules),
    webhooks && tn("settings.companySignIn.paused.webhooks", webhooks),
  ].filter((part) => typeof part === "string");
  const facts = [
    t(CAUSE_KEYS[member.cause]),
    member.since !== null &&
      t("settings.companySignIn.paused.since", {
        time: formatDateTime(language, member.since, "monthDayTime"),
      }),
    off.length > 0 &&
      t("settings.companySignIn.paused.off", { things: off.join(", ") }),
    scheduledMessages > 0 &&
      t("settings.companySignIn.paused.waits", {
        things: tn("settings.companySignIn.paused.messages", scheduledMessages),
      }),
  ].filter((part) => typeof part === "string");
  return (
    <div style={{ flex: "1 1 220px", minWidth: 0 }}>
      <HeldBar held={held} width="35%">
        <div
          style={{ fontSize: 12, fontWeight: 600, overflowWrap: "anywhere" }}
        >
          <Data>{member.username}</Data>
          {member.owner && (
            <span style={{ ...hint, fontWeight: 400 }}>
              {" "}
              · {t("settings.memberAccess.owner")}
            </span>
          )}
        </div>
      </HeldBar>
      <HeldBar held={held} width="85%">
        <p style={{ ...hint, margin: "2px 0 0" }}>{facts.join(" ")}</p>
      </HeldBar>
      {member.detail && (
        <p style={{ ...codeStyle, margin: "4px 0 0" }} {...noTranslate()}>
          {member.detail}
        </p>
      )}
    </div>
  );
}
