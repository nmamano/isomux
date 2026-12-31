// Who may come in with a company account, and what a new member gets: the part
// "Who can sign in" of the company sign-in card. It saves with its own button,
// and asks again, with the numbers, before a change that costs members their
// access or makes owners (409 "changes_access"). Server side:
// companySignIn.setAccess.
//
// Selectors for tests: [data-company-access] is the section; in it
// [data-company-who="everyone"|"groups"] the two radios,
// [data-company-group="<name>"] each allowed group with its remove button,
// [data-company-group-new] and [data-company-group-add],
// [data-company-owners-group], [data-company-auto], [data-company-room="<id>"],
// [data-company-level] the access of a new member, [data-company-access-save],
// and [data-company-access-changes] the question with [data-company-access-
// confirm] and [data-company-access-cancel]. The notes: [data-company-note=
// "assignment"|"no-rooms"|"office-wide"|"owners"], and under the checkbox of the
// new members [data-company-auto-off] and [data-company-enterprise-hint].

import { useEffect, useRef, useState, type ReactNode } from "react";
import { GOOGLE_ISSUER } from "../../shared/company-sign-in.ts";
import type {
  CompanyAccessChangeWire,
  CompanyAccessReq,
  CompanyAccessWire,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import type { CompanySignInLayout } from "../device-settings.ts";
import { ordinaryRooms } from "../../shared/types.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import {
  memberLevelOf,
  presetValues,
  type MemberLevel,
} from "../member-access.ts";
import { noTranslate } from "../no-translate.ts";
import { useEveryRoom } from "../store.tsx";
import {
  cardStyle,
  hint,
  subLabel,
  subsectionHeader,
} from "./access-shared.tsx";
import {
  changesOf,
  CompanyChangesQuestion,
} from "./CompanyChangesQuestion.tsx";
import {
  cardActionBtn,
  dialogInput,
  filledSecondaryBtn,
} from "./dialog-styles.ts";
import { ENTERPRISE_DETAILS_URL } from "./EnterpriseContractSection.tsx";
import { LEVEL_LABEL } from "./MemberAccessControl.tsx";
import { SavedMarkRow, useSavedMark } from "./SavedMark.tsx";

export const ENTRA =
  /^https:\/\/login\.(microsoftonline|partner\.microsoftonline)\./i;
const LEVELS = [
  "readOnly",
  "workWithAgents",
  "full",
] as const satisfies readonly MemberLevel[];

// Drawn, disabled, until the settings arrive.
const LOADING: CompanyAccessWire = {
  version: "",
  chosen: false,
  allowedGroups: null,
  ownersGroup: null,
  autoMembers: true,
  newMembers: { rooms: [], pack: presetValues("workWithAgents").pack },
};

const groupStyle = {
  ...cardStyle,
  marginTop: 0,
  padding: "3px 4px 3px 8px",
  display: "flex",
  alignItems: "center",
  gap: 6,
  maxWidth: "100%",
  fontSize: 12,
};
const groupButton = { ...filledSecondaryBtn, padding: "0 6px" };

interface Form {
  // Null: the owner did not choose yet, so nothing is picked for them.
  who: "everyone" | "groups" | null;
  groups: string[];
  // In the field, not added yet. A save takes it too.
  typed: string;
  owners: string;
  auto: boolean;
  rooms: string[];
  pack: MemberPack | null;
}
function formOf(access: CompanyAccessWire): Form {
  const { allowedGroups, newMembers } = access;
  return {
    who: !access.chosen ? null : allowedGroups ? "groups" : "everyone",
    groups: allowedGroups ?? [],
    typed: "",
    owners: access.ownersGroup ?? "",
    auto: access.autoMembers,
    ...newMembers,
  };
}
function groupsOf({ groups, typed }: Form): string[] {
  const more = typed.trim();
  return more && !groups.includes(more) ? [...groups, more] : groups;
}
function bodyOf(
  form: Form,
  version: string,
  rooms: readonly { id: string }[],
): CompanyAccessReq {
  return {
    version,
    allowedGroups: form.who === "groups" ? groupsOf(form) : null,
    ownersGroup: form.owners.trim() || null,
    autoMembers: form.auto,
    newMembers: {
      // A room can go while the page is open, and then no box shows it.
      rooms: form.rooms.filter((id) => rooms.some((room) => room.id === id)),
      pack: form.pack,
    },
  };
}

export function CompanyAccessSection({
  access: loaded,
  held,
  issuer,
  draftWaits,
  enterpriseHint,
  addGroup,
  onSaved,
  onDirty,
}: {
  // Null: not here yet.
  access: CompanyAccessWire | null;
  // Which parts to draw until then.
  held: CompanySignInLayout;
  // Of the provider that the groups belong to. Null: there is none, and nothing
  // here can be used.
  issuer: string | null;
  // A draft waits while the switch is on: the groups are the draft's, and the
  // new member's values apply at once.
  draftWaits: boolean;
  // The office can be in an Enterprise Contract, and does not say that it is.
  enterpriseHint?: boolean;
  // "Add" on a group of the test: added to the form, not saved.
  addGroup: { group: string } | null;
  onSaved: (next: CompanySignInWire) => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const { t, rich } = useI18n();
  const access = loaded ?? LOADING;
  const rooms = ordinaryRooms(useEveryRoom());
  const mark = useSavedMark();
  const [form, setForm] = useState(() => formOf(access));
  const [version, setVersion] = useState(access.version);
  const [added, setAdded] = useState<typeof addGroup>(null);
  const [asked, setAsked] = useState<CompanyAccessChangeWire | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function edit(change: Partial<Form>) {
    setAsked(null);
    setForm((now) => ({ ...now, ...change }));
  }
  const withGroup = (group: string): Partial<Form> => ({
    who: "groups",
    groups: form.groups.includes(group) ? form.groups : [...form.groups, group],
  });
  // The saved values are others now.
  if (version !== access.version) {
    setVersion(access.version);
    setForm(formOf(access));
    setAsked(null);
  }
  if (added !== addGroup) {
    setAdded(addGroup);
    if (addGroup) edit(withGroup(addGroup.group));
  }

  const google = loaded ? issuer === GOOGLE_ISSUER : held.kind === "google";
  const entra = loaded ? ENTRA.test(issuer ?? "") : held.kind === "entra";
  const shownWho = loaded ? form.who : held.who;
  const body = bodyOf(form, access.version, rooms);
  const saved = bodyOf(formOf(access), access.version, rooms);
  const dirty =
    form.who !== formOf(access).who ||
    JSON.stringify(body) !== JSON.stringify(saved);
  const owners = loaded
    ? body.ownersGroup === null
      ? "none"
      : body.allowedGroups && !body.allowedGroups.includes(body.ownersGroup)
        ? "too"
        : "in"
    : held.owners;
  const complete = form.who !== null && body.allowedGroups?.length !== 0;
  useEffect(() => {
    onDirty?.(dirty);
    // A discard starts this section again.
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const failed = t("common.saveFailed");
  // Entra sends no names.
  const groupLabel = t(
    entra
      ? "settings.companySignIn.access.groupNewEntra"
      : "settings.companySignIn.access.groupNew",
  );

  async function save(confirm?: CompanyAccessChangeWire) {
    setBusy(true);
    setAsked(null);
    mark.clear();
    setForm({ ...form, groups: groupsOf(form), typed: "" });
    try {
      const next = await apiFetch<CompanySignInWire>(
        "PUT",
        "/api/company-sign-in/access",
        confirm ? { ...body, confirm } : body,
      );
      if (!mounted.current) return;
      onSaved(next);
      mark.saved();
    } catch (e) {
      if (!mounted.current) return;
      const changes = changesOf(e);
      if (changes) setAsked(changes);
      else if (e instanceof ApiError && e.code === "changed") await reload();
      else mark.failed(e instanceof ApiError ? e.message : failed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  // Somebody else saved meanwhile: the owner decides again on the new values.
  async function reload() {
    try {
      const next = await apiFetch<CompanySignInWire>(
        "GET",
        "/api/company-sign-in",
      );
      if (!mounted.current) return;
      onSaved(next);
      mark.failed(t("settings.companySignIn.access.changed"));
    } catch {
      if (mounted.current) mark.failed(failed);
    }
  }

  const note = (
    kind: "assignment" | "no-rooms" | "office-wide" | "owners",
    text: string,
  ) => (
    <p data-company-note={kind} style={{ ...hint, margin: "4px 0 0" }}>
      {text}
    </p>
  );
  // One of the two at a time, and each has its place always: what is below moves
  // at no load and no click.
  const underAuto = (shown: boolean, mark: string, text: ReactNode) => (
    <p
      {...(shown ? { [mark]: "" } : { "aria-hidden": true })}
      style={{
        ...hint,
        margin: "4px 0 0",
        gridArea: "1 / 1",
        visibility: shown ? "visible" : "hidden",
      }}
    >
      {text}
    </p>
  );
  const row = { display: "flex", gap: 6, fontSize: 12, marginTop: 8 };
  const who = (value: "everyone" | "groups", label: string) => (
    <label style={row}>
      <input
        type="radio"
        name="company-who"
        data-company-who={value}
        checked={form.who === value}
        onChange={() => edit({ who: value })}
      />
      {label}
    </label>
  );
  const level = memberLevelOf({ owner: false, pack: form.pack });
  const addTyped = () => {
    if (form.typed.trim()) edit({ groups: groupsOf(form), typed: "" });
  };

  return (
    <fieldset
      disabled={busy || issuer === null}
      data-company-access=""
      style={{
        border: 0,
        borderTop: "1px solid var(--border)",
        padding: 0,
        margin: "14px 0 0",
        minWidth: 0,
        // While it loads, the card around it is dimmed.
        opacity: loaded && issuer === null ? 0.5 : 1,
      }}
    >
      <h6 style={{ ...subsectionHeader, margin: "12px 0 0" }}>
        {t("settings.companySignIn.access.title")}
      </h6>
      {who("everyone", t("settings.companySignIn.access.everyone"))}
      {entra &&
        shownWho === "everyone" &&
        note("assignment", t("settings.companySignIn.access.assignment"))}
      {google ? (
        <p style={{ ...hint, margin: "4px 0 0" }}>
          {t("settings.companySignIn.access.noGoogleGroups")}
        </p>
      ) : (
        who("groups", t("settings.companySignIn.access.groups"))
      )}
      {!google && shownWho === "groups" && (
        <div style={{ margin: "6px 0 0 20px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {!loaded &&
              Array.from({ length: held.groups }, (_, i) => (
                <span key={i} aria-hidden style={groupStyle}>
                  {"\u00a0".repeat(16)}
                  <button type="button" disabled style={groupButton}>
                    ×
                  </button>
                </span>
              ))}
            {form.groups.map((group) => (
              <span key={group} data-company-group={group} style={groupStyle}>
                <span {...noTranslate()} style={{ overflowWrap: "anywhere" }}>
                  {group}
                </span>
                <button
                  type="button"
                  aria-label={t("settings.companySignIn.access.groupRemove", {
                    group,
                  })}
                  onClick={() =>
                    edit({ groups: form.groups.filter((g) => g !== group) })
                  }
                  style={groupButton}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            <input
              value={form.typed}
              maxLength={256}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              data-company-group-new=""
              aria-label={groupLabel}
              placeholder={groupLabel}
              onChange={(e) => edit({ typed: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                addTyped();
              }}
              style={{ ...dialogInput, minWidth: 0 }}
            />
            <button
              type="button"
              data-company-group-add=""
              onClick={addTyped}
              style={{ ...filledSecondaryBtn, flexShrink: 0 }}
            >
              {t("settings.companySignIn.access.groupAdd")}
            </button>
          </div>
        </div>
      )}
      {!google && (
        <>
          <label style={{ ...subLabel, marginTop: 12 }}>
            {t("settings.companySignIn.access.owners")}
            <input
              value={form.owners}
              maxLength={256}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={groupLabel}
              data-company-owners-group=""
              onChange={(e) => edit({ owners: e.target.value })}
              style={{ ...dialogInput, marginTop: 5 }}
            />
          </label>
          {owners !== "none" &&
            note(
              "owners",
              [
                t("settings.companySignIn.access.ownersNote"),
                owners === "too" &&
                  t("settings.companySignIn.access.ownersToo"),
              ]
                .filter(Boolean)
                .join(" "),
            )}
        </>
      )}
      <label style={{ ...row, marginTop: 14 }}>
        <input
          type="checkbox"
          data-company-auto=""
          // Unknown until the settings arrive: never a real "on".
          ref={(box) => {
            if (box) box.indeterminate = !loaded;
          }}
          checked={form.auto}
          onChange={(e) => edit({ auto: e.target.checked })}
        />
        {t("settings.companySignIn.access.auto")}
      </label>
      <div style={{ display: "grid" }}>
        {underAuto(
          !!loaded && !form.auto,
          "data-company-auto-off",
          t("settings.companySignIn.access.autoOff"),
        )}
        {underAuto(
          !!loaded && form.auto && !!enterpriseHint,
          "data-company-enterprise-hint",
          rich("settings.companySignIn.access.enterpriseHint", {
            link: (chunk) => (
              <a
                href={ENTERPRISE_DETAILS_URL}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--accent-text)" }}
              >
                {chunk}
              </a>
            ),
          }),
        )}
      </div>
      <label style={{ ...subLabel, marginTop: 12 }}>
        {t("settings.companySignIn.access.newMembers")}
        <select
          value={level}
          data-company-level=""
          onChange={(e) => {
            const picked = LEVELS.find((l) => l === e.target.value);
            if (picked) edit({ pack: presetValues(picked).pack });
          }}
          style={{ ...dialogInput, marginTop: 5 }}
        >
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {t(LEVEL_LABEL[l])}
            </option>
          ))}
          {level === "custom" && (
            <option value="custom">
              {t("settings.apiTokens.access.custom")}
            </option>
          )}
        </select>
      </label>
      {rooms.length > 0 && (
        <div
          role="group"
          aria-label={t("common.rooms")}
          style={{ display: "flex", flexWrap: "wrap", columnGap: 16 }}
        >
          {rooms.map((room) => (
            <label key={room.id} style={row}>
              <input
                type="checkbox"
                data-company-room={room.id}
                checked={form.rooms.includes(room.id)}
                onChange={(e) =>
                  edit({
                    rooms: e.target.checked
                      ? [...form.rooms, room.id]
                      : form.rooms.filter((id) => id !== room.id),
                  })
                }
              />
              <span {...noTranslate()}>{room.name}</span>
            </label>
          ))}
        </div>
      )}
      {loaded && form.auto && body.newMembers.rooms.length === 0 ? (
        note("no-rooms", t("settings.companySignIn.access.noRooms"))
      ) : (
        // Its line stays, so nothing jumps when the settings arrive.
        <p style={{ ...hint, margin: "4px 0 0" }}>{"\u00a0"}</p>
      )}
      {draftWaits &&
        note("office-wide", t("settings.companySignIn.access.officeWide"))}
      <SavedMarkRow state={mark.state} style={{ marginTop: 12 }}>
        <button
          type="button"
          data-company-access-save=""
          disabled={!dirty || !complete || asked !== null}
          onClick={() => void save()}
          style={cardActionBtn}
        >
          {t("common.save")}
        </button>
      </SavedMarkRow>
      {asked && (
        <CompanyChangesQuestion
          changes={asked}
          busy={busy}
          onConfirm={() => void save(asked)}
          onCancel={() => setAsked(null)}
        />
      )}
    </fieldset>
  );
}
