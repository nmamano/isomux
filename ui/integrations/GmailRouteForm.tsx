// The form of one Gmail route (task 1afcdfba), Add or Edit: which emails, by
// sender, label or tab, and the agent that gets them.

import { useEffect, useState } from "react";
import { apiFetch } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { noTranslate } from "../no-translate.ts";
import { dataList } from "../components/Data.tsx";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  GMAIL_ROUTE_NAME_MAX,
  GMAIL_ROUTES_MAX,
  GMAIL_TABS,
  gmailAllows,
  normaliseGmailSender,
  type GmailLabel,
  type GmailMatch,
  type GmailReplyMode,
  type GmailRoute,
  type GmailRouteUpdateReq,
  type GmailStatus,
  type GmailTab,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import {
  newestRouteAgent,
  routeConflict,
  saveGmailChoice,
  type AgentPick,
  type SaveCalls,
  type SaveFailure,
} from "./gmail-setup.ts";
import {
  AgentField,
  AgentNotes,
  SaveFailureLine,
  isNoPermission,
  useAgentChoice,
  useGmailSetup,
  type MadeAgent,
} from "./gmail-agent.tsx";
import {
  GmailPasteAddress,
  GmailSignInFailure,
  useGmailSignIn,
} from "./gmail-sign-in.tsx";
import { RepliesField } from "./gmail-replies.tsx";
import { Field, FormButtons, errorText, hintText, input } from "./kit.tsx";
import { ConfirmButton } from "./message-parts.tsx";

export const TAB_NAME: Record<GmailTab, PlainMessageKey> = {
  primary: "integrations.gmail.tab.primary",
  updates: "integrations.gmail.tab.updates",
  promotions: "integrations.gmail.tab.promotions",
  social: "integrations.gmail.tab.social",
  forums: "integrations.gmail.tab.forums",
};

const KINDS = ["sender", "label", "tab"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABEL: Record<Kind, PlainMessageKey> = {
  sender: "integrations.gmail.route.kind.sender",
  label: "integrations.gmail.route.kind.label",
  tab: "integrations.gmail.route.kind.tab",
};

// What an Add form starts with, when the page opens it by itself.
export interface RouteDraft {
  agent: AgentPick;
  // What step 3 said that the agent may do.
  replies: GmailReplyMode;
  // The route that the last step did not save.
  missing?: { name: string; match: GmailMatch };
}

export function GmailRouteForm({
  editing,
  draft,
  routes,
  made,
  calls,
  reload,
  onSignIn,
  onSignedIn,
  onClose,
}: {
  editing: GmailRoute | null;
  draft: RouteDraft | null;
  routes: GmailRoute[];
  made: MadeAgent | null;
  calls: SaveCalls;
  reload: () => Promise<void>;
  // A sign-in for the permission of this mode begins, and ended well.
  onSignIn: () => void;
  onSignedIn: (gmail: GmailStatus, mode: GmailWriteMode) => Promise<void>;
  onClose: () => void;
}) {
  const { t, rich } = useI18n();
  const { agents, gmailStatus } = useAppState();
  const first = editing ?? draft?.missing ?? null;
  const match = first?.match;
  const [kind, setKind] = useState<Kind>(match?.kind ?? "sender");
  const [sender, setSender] = useState(
    match?.kind === "sender" ? match.value : "",
  );
  // The label of a route that works. A gone one has no id to go back to.
  const held: GmailLabel | null =
    match?.kind === "label" && editing?.dead !== "label_gone"
      ? { id: match.labelId, name: match.name }
      : null;
  const [labelId, setLabelId] = useState(held?.id ?? "");
  const [tab, setTab] = useState<GmailTab>(
    match?.kind === "tab" ? match.tab : "primary",
  );
  // Null: the name follows the emails.
  const [ownName, setOwnName] = useState<string | null>(first?.name ?? null);

  // Gmail's labels, once a label is asked for.
  const [labels, setLabels] = useState<GmailLabel[] | "failed" | null>(null);
  const wantsLabels = kind === "label";
  useEffect(() => {
    if (!wantsLabels) return;
    apiFetch<GmailLabel[]>("GET", "/api/gmail/labels")
      .then(setLabels)
      .catch(() => setLabels("failed"));
  }, [wantsLabels]);
  const listed = Array.isArray(labels) ? labels : [];
  const options =
    held && !listed.some((l) => l.id === held.id) ? [held, ...listed] : listed;

  const answer = useGmailSetup();
  const newest = newestRouteAgent(routes);
  const agent = useAgentChoice(
    answer,
    editing
      ? { kind: "agent", agentId: editing.agentId }
      : (draft?.agent ?? (newest ? { kind: "agent", agentId: newest } : null)),
    made,
  );

  // The route that this form made, when the sign-in after it did not begin.
  const [madeId, setMadeId] = useState<string | null>(null);
  const routeId = editing?.id ?? madeId;
  const storedReplies = editing?.replyMode ?? "read";
  const [replies, setReplies] = useState<GmailReplyMode>(
    editing ? storedReplies : (draft?.replies ?? "read"),
  );
  // The server said that the permission is missing, whatever the page knew.
  const [refused, setRefused] = useState<GmailReplyMode | null>(null);
  // The mode that needs a sign-in first, or null.
  const toAllow =
    replies !== "read" &&
    (refused === replies || !gmailStatus || !gmailAllows(gmailStatus, replies))
      ? replies
      : null;
  const signIn = useGmailSignIn(onSignIn);
  // The mode that the sign-in is for: the select can change meanwhile.
  const [asked, setAsked] = useState<GmailWriteMode | null>(null);

  const [saving, setSaving] = useState(false);
  const busy = saving || signIn.busy;
  const [failure, setFailure] = useState<SaveFailure | null>(null);

  const label = options.find((l) => l.id === labelId);
  const address = normaliseGmailSender(sender);
  const next: GmailMatch | null =
    kind === "sender"
      ? address === null
        ? null
        : { kind, value: address }
      : kind === "label"
        ? label
          ? { kind, labelId: label.id, name: label.name }
          : null
        : { kind, tab };
  const conflict = next
    ? routeConflict(next, routes, routeId ?? undefined)
    : routeId === null && routes.length >= GMAIL_ROUTES_MAX
      ? "full"
      : null;
  const name =
    ownName ??
    (next === null
      ? ""
      : next.kind === "sender"
        ? next.value
        : next.kind === "label"
          ? next.name
          : t(TAB_NAME[next.tab])
    ).slice(0, GMAIL_ROUTE_NAME_MAX);
  const ready =
    next !== null &&
    conflict === null &&
    name.trim() !== "" &&
    agent.pick !== null &&
    !agent.waiting;

  // `work` gives why it did not work, or null; a throw is "failed".
  async function attempt(
    work: () => Promise<SaveFailure | null>,
  ): Promise<boolean> {
    setSaving(true);
    setFailure(null);
    const why = await work().catch((caught: unknown) =>
      isNoPermission(caught) ? "no_permission" : "failed",
    );
    // After a failure too: the answer alone can be lost.
    await reload();
    setSaving(false);
    setFailure(why);
    if (why === "no_permission") setRefused(replies);
    return why === null;
  }

  // Saves the form and gives the route's id, or null. While the permission is
  // missing, a route keeps the mode that it has: the sign-in switches it.
  async function store(): Promise<string | null> {
    const replyMode = toAllow ? storedReplies : replies;
    let id = routeId;
    const saved = await attempt(async () => {
      if (!next || !agent.pick) return "failed";
      const made = await saveGmailChoice(
        {
          agent: agent.pick,
          routes: id === null ? [{ name: name.trim(), match: next }] : [],
          names: agents.map((a) => a.name),
          replyMode,
        },
        calls,
      );
      const { agentId, missing, noModel, noPermission } = made;
      if (agentId === null) return noModel ? "no_model" : "failed";
      // The next try takes the agent and the route that this one made.
      agent.setValue(agentId);
      if (id === null) {
        if (missing.length > 0 || made.routeId === undefined)
          return noPermission ? "no_permission" : "failed";
        id = made.routeId;
        setMadeId(id);
        return null;
      }
      const update: GmailRouteUpdateReq = {
        name: name.trim(),
        agentId,
        match: next,
        ...(toAllow && replyMode === "read" ? {} : { replyMode }),
      };
      await apiFetch("PATCH", `/api/gmail/routes/${id}`, update);
      return null;
    });
    return saved ? id : null;
  }

  async function save() {
    if (toAllow && gmailStatus) {
      setAsked(toAllow);
      await signIn.start(gmailStatus.keyType, null, {
        route: store,
        mode: toAllow,
      });
    } else if ((await store()) !== null) onClose();
  }

  return (
    <>
      <form
        data-gmail-route-form=""
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void save();
        }}
        style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 4 }}
      >
        {draft?.missing && (
          <p
            role="alert"
            data-gmail-missing={draft.missing.name}
            style={{ ...errorText, margin: "10px 0 0" }}
          >
            {rich("integrations.gmail.route.missing", {
              name: dataList([draft.missing.name]),
            })}
          </p>
        )}
        <Field label={t("integrations.gmail.emails")}>
          <select
            name="gmailRouteKind"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
            style={input}
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(KIND_LABEL[k])}
              </option>
            ))}
          </select>
        </Field>
        {kind === "sender" && (
          <Field
            label={t("integrations.gmail.route.sender")}
            hint={t("integrations.gmail.route.senderHint")}
          >
            <input
              name="gmailRouteSender"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={sender}
              onChange={(e) => setSender(e.target.value)}
              style={input}
            />
          </Field>
        )}
        {kind === "label" && (
          <Field
            label={t("integrations.gmail.route.label")}
            hint={
              labels === "failed"
                ? t("integrations.gmail.route.labelsFailed")
                : labels?.length === 0
                  ? t("integrations.gmail.route.noLabels")
                  : undefined
            }
          >
            <select
              name="gmailRouteLabel"
              value={label ? labelId : ""}
              disabled={options.length === 0}
              onChange={(e) => setLabelId(e.target.value)}
              style={{ ...input, opacity: options.length === 0 ? 0.45 : 1 }}
            >
              <option value="" disabled hidden>
                {t("integrations.gmail.route.labelPrompt")}
              </option>
              {options.map((l) => (
                <option key={l.id} value={l.id} {...noTranslate()}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {kind === "tab" && (
          <Field label={t("integrations.gmail.route.tab")}>
            <select
              name="gmailRouteTab"
              value={tab}
              onChange={(e) => setTab(e.target.value as GmailTab)}
              style={input}
            >
              {GMAIL_TABS.map((one) => (
                <option key={one} value={one}>
                  {t(TAB_NAME[one])}
                </option>
              ))}
            </select>
          </Field>
        )}
        {conflict && (
          <p
            data-gmail-route-conflict={conflict}
            style={{
              ...hintText,
              color: "var(--orange-text)",
              margin: "10px 0 0",
            }}
          >
            {conflict === "taken"
              ? t("integrations.gmail.route.taken")
              : t("integrations.gmail.route.full", { max: GMAIL_ROUTES_MAX })}
          </p>
        )}
        <Field
          label={t("integrations.whatsapp.rows.name")}
          hint={t("integrations.whatsapp.rows.nameHint")}
        >
          <input
            name="gmailRouteName"
            value={name}
            onChange={(e) => setOwnName(e.target.value)}
            maxLength={GMAIL_ROUTE_NAME_MAX}
            style={input}
          />
        </Field>
        <AgentField choice={agent} answer={answer} />
        <AgentNotes choice={agent} answer={answer} />
        <RepliesField
          value={replies}
          stored={storedReplies}
          signsIn={toAllow !== null}
          onChange={setReplies}
        />
        <FormButtons
          ready={ready}
          busy={busy}
          onCancel={onClose}
          onSave={save}
          saveLabel={t(
            toAllow
              ? "integrations.gmail.signIn"
              : editing
                ? "common.save"
                : "integrations.whatsapp.rows.save",
          )}
          {...(toAllow
            ? { saveHook: { "data-gmail-sign-in-to-send": "" } }
            : {})}
          start={
            editing && (
              <ConfirmButton
                id={editing.id}
                label={t("common.delete")}
                disabled={busy}
                onConfirm={() =>
                  void attempt(async () => {
                    await apiFetch("DELETE", `/api/gmail/routes/${editing.id}`);
                    return null;
                  }).then((gone) => gone && onClose())
                }
                data-gmail-route-delete={editing.id}
              />
            )
          }
        />
        {failure && <SaveFailureLine failure={failure} />}
        {signIn.error && <GmailSignInFailure error={signIn.error} />}
      </form>
      <GmailPasteAddress
        signIn={signIn}
        connected={async (gmail) => {
          if (asked) await onSignedIn(gmail, asked);
          onClose();
        }}
      />
    </>
  );
}
