// Gmail on the Messages page (task 1afcdfba): the member connects their
// mailbox with their own Google key, and sends its new email to their agents
// by tab, sender or label. On a route that the member sets to "draft" or "ask",
// the agent can write an answer, which the member puts in Gmail as a draft, or
// sends, from the Inbox. Only the viewer's own.
//
// The key lives only in the connect form's own state, until its sign-in ends
// or the page leaves for Google: never in the store, the held layout, the note
// (gmail-setup.ts) or a log.
//
// The hooks, for the tests:
//   data-integrations-card="gmail"   the section
//   data-gmail-open                  Connect, for a member with no mailbox
//   data-gmail-step="1|2|3"          a step that shows
//   data-gmail-redirect              the return address to copy
//   data-gmail-google                the link to Google's page for the key
//   name="gmailKeyFile"              the file
//   data-gmail-paste                 shows the two fields instead:
//   name="gmailClientId", name="gmailClientSecret"
//   data-gmail-key-error=<KeyFileError>
//   name="gmailEmails"               step 3: an EmailPick
//   name="gmailAgent"                step 3 and the route form: an agent's id,
//                                    or NEW_AGENT
//   data-gmail-readers               who can open the agent's chat: the names
//   data-gmail-shell-warning         the picked agent has a shell
//   data-gmail-no-model              the login has no model for the new agent
//   name="gmailReplies"              step 3 and the route form: read | draft |
//                                    ask
//   data-gmail-draft-note            while "draft" is picked: what the member
//                                    does with the answer
//   data-gmail-send-note             while "ask" is picked: what a Send needs
//   data-gmail-reply-limits          with both: the limits of Google's tools
//   data-gmail-permission-stays=<draft|ask>   the route leaves this mode, and
//                                    Google's permission for it stays
//   data-gmail-sign-in-to-send       instead of Save, Add or data-gmail-save:
//                                    "draft" or "ask" is picked, and Google has
//                                    not given its permission. Under the form, a
//                                    Desktop key has the same paste field as
//                                    the connect form.
//   data-gmail-no-permission         a sign-in for a mode came back without it
//   data-gmail-cannot-send=<id>      a route on "draft" or "ask" without the
//                                    permission, with data-gmail-sign-in-to-send
//   data-gmail-asks-google=<read|draft|ask|draft ask>   beside the sign-in:
//                                    what it asks for
//   data-gmail-connect               Sign in with Google
//   data-gmail-connect-cancel        closes the form
//   data-gmail-sign-in-link          Google's sign-in, for a Desktop key
//   name="gmailAddress"              the address that the browser stopped on
//   data-gmail-finish                sends it
//   data-gmail-sign-in-error=<GmailSignInError>   over the form, or at the
//                                    mailbox's head when there is one
//   data-gmail-save                  step 3 with a mailbox and no route
//   data-gmail-saving                instead of step 3, while the page makes
//                                    the agent and the routes
//   data-gmail-missing=<names>       the routes that were not saved
//   data-gmail-others=<count>        emails of today with no agent
//   data-gmail-held-back=<count>     emails that Google did not give
//   data-gmail-new-key               New key, under Edit and in Needs attention
//   data-gmail-new-key-note          what a key of another mailbox ends
//   data-gmail-disconnect            under Edit, with
//   data-gmail-disconnect-note       what goes and what stays
//   data-gmail-route=<id>            a row; data-gmail-route-edit=<id> its Edit
//   data-gmail-route-form            the form, Add or Edit, with
//   name="gmailRouteKind"            sender, label or tab
//   name="gmailRouteSender" | "gmailRouteLabel" | "gmailRouteTab"
//   name="gmailRouteName"
//   data-gmail-route-conflict=<taken|full>
//   data-gmail-route-delete=<id>
// Needs attention: the row's id is "gmail", with data-gmail-sign-in-again or
// data-gmail-new-key. The log: data-message-log-sender (its title is the
// address), data-message-log-subject and data-message-log-passed-by=<name>.

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api.ts";
import { sentenceGap, useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { dataList } from "../components/Data.tsx";
import { getGmailLayout, setGmailLayout } from "../device-settings.ts";
import {
  GMAIL_APP,
  gmailAllows,
  gmailSignInModes,
  type GmailHeldBack,
  type GmailMatch,
  type GmailReplyMode,
  type GmailRoute,
  type GmailSignInError,
  type GmailStatus,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import {
  saveGmailChoice,
  takeGmailNote,
  type EmailPick,
  type GmailChoice,
  type SaveFailure,
} from "./gmail-setup.ts";
import { useSaveCalls, type MadeAgent } from "./gmail-agent.tsx";
import { GmailSignInFailure, useGmailSignIn } from "./gmail-sign-in.tsx";
import { CannotSend, NoPermission, REPLIES_LABEL } from "./gmail-replies.tsx";
import {
  GmailConnectForm,
  GmailNewKeyForm,
  GmailReadersForm,
} from "./GmailConnect.tsx";
import {
  GmailRouteForm,
  TAB_NAME,
  type RouteDraft,
} from "./GmailRouteForm.tsx";
import {
  Btn,
  Empty,
  Logo,
  Placeholder,
  errorText,
  flatCard,
  hintText,
} from "./kit.tsx";
import {
  ChatRow,
  ConfirmButton,
  SourceChats,
  SourceHead,
  type SectionProps,
} from "./message-parts.tsx";
import { gmailSource, sourceState, type Answer } from "./messages-data.ts";

export { NEW_AGENT } from "./gmail-agent.tsx";

const DAY_MS = 24 * 3_600_000;

// The tabs of a first choice; "chosen" has its routes in the route form.
const TABS_OF = {
  primary: ["primary"],
  primary_updates: ["primary", "updates"],
} as const satisfies Record<Exclude<EmailPick, "chosen">, unknown>;

// The last step: after the sign-in, the agent and the routes.
type LastStep =
  // Nothing to do, or done. A mailbox with no route shows step 3, with
  // `choice` when a save failed.
  | { step: "rest"; choice?: GmailChoice; failure?: SaveFailure }
  // Back from Google: the note waits for the session, which says whose it is.
  | { step: "back" }
  // Waits until the server gave the mailbox and its routes. `replies`: the
  // mode whose permission the sign-in was for, or "read".
  | { step: "due"; choice: GmailChoice | null; replies: GmailReplyMode }
  | { step: "saving" };

export function GmailSection({
  routes,
  failed,
  back,
  endBack,
  now,
  paused,
  open,
  setOpen,
  known,
}: SectionProps & {
  routes: Answer<GmailRoute[]>;
  // The state could not be read.
  failed: boolean;
  // How a sign-in that left the page ended, when it just came back.
  back: "ok" | GmailSignInError | null;
  // The page says no more of it: the member cancels or tries again.
  endBack: () => void;
  now: number;
}) {
  const { t } = useI18n();
  const { gmailStatus: gmail, sessionContext, rooms, agents } = useAppState();
  const write = useCan("environment", "write");
  const mayMake = useCan("agentManagement", "write");
  const [held] = useState(getGmailLayout);
  const list = routes.value;
  // A sign-in was for the permission of this mode and came back without it.
  const [notGiven, setNotGiven] = useState<GmailWriteMode | null>(null);
  const sayIfNotGiven = (now: GmailStatus, mode: GmailReplyMode) =>
    setNotGiven(mode === "read" || gmailAllows(now, mode) ? null : mode);
  const beginSignIn = () => {
    endBack();
    setNotGiven(null);
  };
  const signedInForMode = async (now: GmailStatus, mode: GmailWriteMode) => {
    await routes.read();
    sayIfNotGiven(now, mode);
  };
  const signIn = useGmailSignIn(beginSignIn);
  // The connect form, with the choice that it starts on.
  const [connecting, setConnecting] = useState<{
    start: GmailChoice | null;
  } | null>(null);
  const [last, setLast] = useState<LastStep>({
    step: back === null ? "rest" : "back",
  });
  const [draft, setDraft] = useState<RouteDraft | null>(null);
  const [made, setMade] = useState<MadeAgent | null>(null);
  const calls = useSaveCalls(setMade);
  // One run at a time, whatever draws again meanwhile.
  const running = useRef(false);

  // Each answer: the next load holds this layout.
  useEffect(() => {
    if (gmail !== undefined && list)
      setGmailLayout({
        mailbox: gmail !== null,
        rows: gmail ? list.length : 0,
        others: !!gmail?.others,
      });
  }, [gmail, list]);

  const addRoute = (next: RouteDraft | null) => {
    setDraft(next);
    setOpen({ kind: "add", id: GMAIL_APP });
  };

  async function run(choice: GmailChoice) {
    if (choice.emails === "chosen") {
      setLast({ step: "rest", choice });
      addRoute({ agent: choice.agent, replies: choice.replies });
      return;
    }
    if (running.current) return;
    running.current = true;
    setLast({ step: "saving" });
    const wanted = TABS_OF[choice.emails].map((tab) => ({
      name: t(TAB_NAME[tab]),
      match: { kind: "tab", tab } satisfies GmailMatch,
    }));
    const { agentId, missing, noModel, noPermission } = await saveGmailChoice(
      {
        agent: choice.agent,
        routes: wanted,
        names: agents.map((a) => a.name),
        // Without the permission the agent can only read, as the page says.
        replyMode:
          gmail && gmailAllows(gmail, choice.replies) ? choice.replies : "read",
      },
      calls,
    );
    // After a failure too: the answer alone can be lost.
    await routes.read();
    running.current = false;
    const agent =
      agentId === null
        ? choice.agent
        : ({ kind: "agent", agentId } satisfies GmailChoice["agent"]);
    if (missing.length === wanted.length)
      setLast({
        step: "rest",
        choice: { ...choice, agent },
        failure: noModel
          ? "no_model"
          : noPermission
            ? "no_permission"
            : "failed",
      });
    else {
      setLast({ step: "rest" });
      if (missing.length > 0)
        addRoute({ agent, replies: choice.replies, missing: missing[0] });
    }
  }

  // The steps after a sign-in. They wait for what the tab kept and for the
  // server's answers, and nothing draws twice: each step ends at once.
  /* eslint-disable react-hooks/set-state-in-effect */
  const userId = sessionContext?.userId;
  useEffect(() => {
    if (last.step === "back" && userId !== undefined) {
      const note = takeGmailNote(userId);
      setLast({
        step: "due",
        choice: note && "emails" in note ? note : null,
        // A sign-in that failed says why by itself.
        replies: (back === "ok" && note?.replies) || "read",
      });
    }
  }, [last, userId, back]);

  useEffect(() => {
    if (last.step !== "due" || gmail === undefined) return;
    const { choice, replies } = last;
    if (gmail === null) {
      setLast({ step: "rest" });
      // The form again, under the reason.
      if (back !== null && back !== "ok" && write)
        setConnecting({ start: choice });
      return;
    }
    // No rooms: the office has not come yet.
    if (list === null || routes.failed || rooms.length === 0) return;
    if (replies !== "read") sayIfNotGiven(gmail, replies);
    const agent = choice?.agent;
    const there =
      agent?.kind === "new"
        ? mayMake && rooms.some((r) => r.id === agent.roomId)
        : agents.some((a) => a.id === agent?.agentId);
    if (choice && there && write && list.length === 0) void run(choice);
    else setLast({ step: "rest", ...(choice ? { choice } : {}) });
    // What it waits for, not the functions of this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, gmail, list, routes.failed, rooms.length]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const saving = last.step === "saving" || signIn.now.step === "finishing";
  const error = back === "ok" ? null : back;
  const card = (
    <>
      <SourceHead
        app="Gmail"
        source={
          gmail
            ? {
                id: GMAIL_APP,
                who: gmail.address ?? "",
                state: sourceState(gmailSource(gmail), paused),
                since: gmailSource(gmail).since,
                lastAt: gmail.lastEmailAt ?? known(GMAIL_APP)?.lastAt,
              }
            : null
        }
        open={open}
        setOpen={setOpen}
        manage={
          write ? (
            <Manage routes={routes} setOpen={setOpen} onSignIn={beginSignIn} />
          ) : undefined
        }
      />
      {error && (
        <SourceChats>
          <div style={{ paddingBottom: 10 }}>
            <GmailSignInFailure error={error} />
          </div>
        </SourceChats>
      )}
      {notGiven && gmail && !gmailAllows(gmail, notGiven) && (
        <SourceChats>
          <div style={{ paddingBottom: 10 }}>
            <NoPermission />
          </div>
        </SourceChats>
      )}
      <SourceChats>
        {!gmail || list === null ? (
          gmail && routes.failed ? (
            alertLine(t("integrations.whatsapp.error.failed"))
          ) : (
            <Reserved dim>
              {held.rows === 0 && write ? (
                <GmailReadersForm
                  start={null}
                  made={null}
                  failure={null}
                  onSave={() => {}}
                  onSignIn={() => {}}
                  onSignedIn={async () => {}}
                />
              ) : (
                <>
                  {Array.from({ length: held.rows }, (_, i) => (
                    <ChatRow key={i} chat={null} write={write} onlyRead />
                  ))}
                  <Foot
                    write={write}
                    onAdd={null}
                    others={held.others ? null : 0}
                  />
                </>
              )}
            </Reserved>
          )
        ) : (
          <Routes
            list={list}
            write={write}
            open={open}
            setOpen={setOpen}
            saving={saving}
            below={({ id, dead, replyMode: mode = "read" }) =>
              mode !== "read" &&
              !dead &&
              !gmailAllows(gmail, mode) &&
              gmail.status.state === "connected" && (
                <CannotSend
                  routeId={id}
                  mode={mode}
                  write={write}
                  onSignIn={beginSignIn}
                  onSignedIn={signedInForMode}
                />
              )
            }
            form={(editing) => (
              <GmailRouteForm
                key={editing?.id ?? "add"}
                editing={editing}
                draft={editing ? null : draft}
                routes={list}
                made={made}
                calls={calls}
                reload={routes.read}
                onSignIn={beginSignIn}
                onSignedIn={signedInForMode}
                onClose={() => {
                  setDraft(null);
                  setOpen(null);
                }}
              />
            )}
            first={
              // A list that was read before the sign-in says nothing now.
              routes.failed ? (
                alertLine(t("integrations.whatsapp.error.failed"))
              ) : last.step === "rest" ? (
                <GmailReadersForm
                  start={last.choice ?? null}
                  made={made}
                  failure={last.failure ?? null}
                  onSave={(choice) => void run(choice)}
                  onSignIn={beginSignIn}
                  onSignedIn={async (choice) => {
                    await routes.read();
                    setLast({ step: "due", choice, replies: choice.replies });
                  }}
                />
              ) : null
            }
            foot={
              <Foot
                write={write}
                onAdd={() => addRoute(null)}
                others={gmail.others}
                heldBack={
                  gmail.heldBack && now - gmail.heldBack.at < DAY_MS
                    ? gmail.heldBack
                    : undefined
                }
              />
            }
          />
        )}
      </SourceChats>
    </>
  );

  return (
    <section
      data-integrations-card="gmail"
      style={flatCard}
      aria-busy={gmail === undefined && !failed}
    >
      {gmail ? (
        card
      ) : gmail === undefined && !failed && held.mailbox ? (
        // The layout this device last saw, until the mailbox answers.
        <Reserved dim>{card}</Reserved>
      ) : (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              margin: "0 0 12px",
            }}
          >
            <Logo label="Gmail" />
            <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>
              Gmail
            </span>
            {write && !failed && !connecting && (
              <Btn
                small
                disabled={gmail === undefined}
                onClick={() => setConnecting({ start: null })}
                style={gmail === undefined ? { opacity: 0.45 } : undefined}
                data-gmail-open=""
              >
                {t("integrations.gmail.connect")}
              </Btn>
            )}
          </div>
          {failed && alertLine(t("integrations.whatsapp.error.failed"))}
          {error && (gmail === undefined || connecting) && (
            <div style={{ paddingBottom: 12 }}>
              <GmailSignInFailure error={error} fileAgain />
            </div>
          )}
          {gmail === null && connecting && write && (
            <GmailConnectForm
              signIn={signIn}
              start={connecting.start}
              onCancel={() => {
                signIn.reset();
                beginSignIn();
                setConnecting(null);
              }}
              onConnected={async (choice) => {
                await routes.read();
                setConnecting(null);
                setLast({
                  step: "due",
                  choice,
                  replies: choice.replies,
                });
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

const alertLine = (text: string) => (
  <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
    {text}
  </p>
);

// Under Edit: another key, and the end.
function Manage({
  routes,
  setOpen,
  onSignIn,
}: {
  routes: Answer<GmailRoute[]>;
  setOpen: SectionProps["setOpen"];
  onSignIn: () => void;
}) {
  const { t, rich, language } = useI18n();
  const { agents } = useAppState();
  const dispatch = useDispatch();
  const signIn = useGmailSignIn(onSignIn);
  const [newKey, setNewKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function disconnect() {
    setBusy(true);
    setFailed(false);
    try {
      await apiFetch("DELETE", "/api/gmail");
      setOpen(null);
      dispatch({ type: "gmail_status", gmail: null });
      // The server removed the routes with the key.
      await routes.read();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const full = { flex: "1 1 100%", minWidth: 0 } as const;
  if (newKey)
    return (
      <div style={full}>
        <GmailNewKeyForm
          modes={gmailSignInModes(routes.value ?? [])}
          signIn={signIn}
          onCancel={() => {
            signIn.reset();
            setNewKey(false);
          }}
          onConnected={async () => {
            await routes.read();
            setOpen(null);
          }}
        />
      </div>
    );
  // The agents of today: one that had a route before got emails too.
  const names = agents
    .filter((a) => routes.value?.some((r) => r.agentId === a.id))
    .map((a) => a.name);
  return (
    <>
      <p
        data-gmail-disconnect-note=""
        style={{ ...hintText, ...full, margin: 0 }}
      >
        {t("integrations.gmail.disconnect.goes")}
        {sentenceGap(language)}
        {names.length === 0
          ? t("integrations.gmail.disconnect.stays")
          : rich("integrations.gmail.disconnect.staysWith", {
              agents: dataList(names),
            })}
        {sentenceGap(language)}
        {gmailSignInModes(routes.value ?? []).size > 0 && (
          <>
            {t("integrations.gmail.disconnect.replies")}
            {sentenceGap(language)}
          </>
        )}
        {t("integrations.gmail.disconnect.others")}
      </p>
      <Btn small onClick={() => setNewKey(true)} data-gmail-new-key="">
        {t("integrations.gmail.newKey")}
      </Btn>
      <ConfirmButton
        id="gmail"
        filled
        label={t("integrations.discord.disconnect")}
        disabled={busy}
        onConfirm={() => void disconnect()}
        data-gmail-disconnect=""
      />
      {failed && (
        <div style={full}>
          {alertLine(t("integrations.whatsapp.error.failed"))}
        </div>
      )}
    </>
  );
}

function useTakes(): (match: GmailMatch) => string {
  const { t } = useI18n();
  return (match) =>
    match.kind === "sender"
      ? t("integrations.gmail.takes.sender", {
          sender: match.value.includes("@") ? match.value : `@${match.value}`,
        })
      : match.kind === "label"
        ? t("integrations.gmail.takes.label", { label: match.name })
        : t("integrations.gmail.takes.tab", { tab: t(TAB_NAME[match.tab]) });
}

function Routes({
  list,
  write,
  open,
  setOpen,
  saving,
  below,
  form,
  first,
  foot,
}: {
  list: GmailRoute[];
  write: boolean;
  saving: boolean;
  // A line under a route.
  below: (route: GmailRoute) => React.ReactNode;
  // The route form: null adds one.
  form: (editing: GmailRoute | null) => React.ReactNode;
  // Step 3, for a mailbox with no route.
  first: React.ReactNode;
  foot: React.ReactNode;
} & Pick<SectionProps, "open" | "setOpen">) {
  const { t } = useI18n();
  const { agents } = useAppState();
  const takes = useTakes();
  const adding = write && open?.kind === "add" && open.id === GMAIL_APP;
  if (saving)
    return (
      <p
        role="status"
        data-gmail-saving=""
        style={{ ...hintText, margin: "0 0 10px" }}
      >
        {t("integrations.gmail.saving")}
      </p>
    );
  if (list.length === 0 && !adding)
    return write ? (
      first
    ) : (
      <>
        <Empty>{t("integrations.gmail.noRoutes")}</Empty>
        {foot}
      </>
    );
  return (
    <>
      {list.map((r) => {
        const editing = open?.kind === "edit" && open.id === r.id;
        return (
          <ChatRow
            key={r.id}
            data-gmail-route={r.id}
            chat={{
              id: r.id,
              name: r.name,
              agent: agents.find((a) => a.id === r.agentId)?.name ?? null,
              more: [takes(r.match)],
              right: "read",
              ...(r.replyMode
                ? { rightText: t(REPLIES_LABEL[r.replyMode]) }
                : {}),
              dead: r.dead,
            }}
            write={write}
            onlyRead
            // The form says it too, with its own sign-in.
            below={!editing && below(r)}
            editing={editing}
            onEdit={() => setOpen(editing ? null : { kind: "edit", id: r.id })}
            editHook={{ "data-gmail-route-edit": r.id }}
          >
            {form(r)}
          </ChatRow>
        );
      })}
      {adding ? form(null) : foot}
    </>
  );
}

// Under the routes: Add, the emails that went to no agent, and those that
// Google did not give. `onAdd` null: the section is held.
function Foot({
  write,
  onAdd,
  others,
  heldBack,
}: {
  write: boolean;
  onAdd: (() => void) | null;
  // Null: some, not known yet.
  others: number | null;
  heldBack?: GmailHeldBack;
}) {
  const { t, tn } = useI18n();
  const held = Object.values(heldBack?.reasons ?? {}).reduce(
    (sum, n) => sum + n,
    0,
  );
  if (!write && others === 0 && held === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "6px 10px",
        flexWrap: "wrap",
        borderTop: "1px solid var(--border-subtle)",
        padding: "10px 2px 4px",
      }}
    >
      {write && (
        <Btn
          small
          disabled={onAdd === null}
          onClick={() => onAdd?.()}
          data-integrations-add=""
          {...(onAdd === null ? {} : { "data-message-add": GMAIL_APP })}
        >
          + {t("integrations.gmail.add")}
        </Btn>
      )}
      {others === null && (
        <span style={hintText}>
          <Placeholder width="16em" />
        </span>
      )}
      {!!others && (
        <span data-gmail-others={String(others)} style={hintText}>
          {tn("integrations.gmail.others", others)}
        </span>
      )}
      {held > 0 && (
        <span
          data-gmail-held-back={String(held)}
          style={{ ...hintText, flex: "1 1 100%" }}
        >
          {tn("integrations.gmail.heldBack", held, {
            // Google's own words, such as SUSPICIOUS_CONTENT.
            reasons: Object.keys(heldBack?.reasons ?? {})
              .map((r) => r.toLowerCase().replaceAll("_", " "))
              .join(", "),
          })}
        </span>
      )}
    </div>
  );
}
