// WhatsApp on the Messages page (task d03a61d8): the member links their own
// WhatsApp as a linked device, by QR or by a pairing code, and routes its chats
// to their agents. Only the viewer's own: no owner links a member's phone.
// While a read is out, the card holds the layout this device last saw, so it
// does not grow when the answer arrives (task eeec205a).

import { useEffect, useId, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { QrImage } from "../components/QrImage.tsx";
import { getWhatsAppLayout, setWhatsAppLayout } from "../device-settings.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import {
  WHATSAPP_APP,
  WHATSAPP_PREFIX_MAX,
  WHATSAPP_ROUTE_NAME_MAX,
  normaliseWhatsAppPhone,
  type WhatsAppChatSeen,
  type WhatsAppLinkReq,
  type WhatsAppReason,
  type WhatsAppRoute,
  type WhatsAppRouteCreateReq,
  type WhatsAppRouteTrigger,
  type WhatsAppRouteUpdateReq,
  type WhatsAppStatus,
} from "../../shared/whatsapp.ts";
import { messagingRight, type MessagingRight } from "../../shared/messaging.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { AgentOptions } from "../components/AgentOptions.tsx";
import { SearchPicker } from "../components/SearchPicker.tsx";
import type { PickerItem, PickerSection } from "../search-picker.ts";
import {
  Btn,
  Choice,
  Empty,
  Field,
  FormButtons,
  errorText,
  flatCard,
  hintText,
  input,
} from "./kit.tsx";
import {
  AppName,
  ChatRow,
  ConfirmButton,
  RightField,
  SourceChats,
  SourceFoot,
  SourceHead,
  useRouteAgents,
  type SectionProps,
} from "./message-parts.tsx";
import { sourceState, whatsappSource, type Answer } from "./messages-data.ts";

export const WHATSAPP_REASON: Record<WhatsAppReason, PlainMessageKey> = {
  link_expired: "integrations.whatsapp.reason.linkExpired",
  code_expired: "integrations.whatsapp.reason.codeExpired",
  code_refused: "integrations.whatsapp.reason.codeRefused",
  install_failed: "integrations.whatsapp.reason.installFailed",
  unlinked_by_phone: "integrations.whatsapp.reason.unlinkedByPhone",
  replaced: "integrations.whatsapp.reason.replaced",
  crash_loop: "integrations.whatsapp.reason.crashLoop",
};

const ERROR: Record<number, PlainMessageKey> = {
  400: "integrations.whatsapp.error.phone",
  429: "integrations.whatsapp.error.tooSoon",
};

// The changes of the link, and what they show while they run.
function useWhatsAppLink() {
  const dispatch = useDispatch();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);
  const show = (status: WhatsAppStatus) =>
    dispatch({ type: "whatsapp_status", status });

  async function act(run: () => Promise<WhatsAppStatus>) {
    setBusy(true);
    setError(null);
    try {
      show(await run());
    } catch (err) {
      const code = err instanceof ApiError ? err.status : 0;
      setError(ERROR[code] ?? "integrations.whatsapp.error.failed");
      // Another tab or device changed the link: show where it is now.
      if (code === 409)
        await apiFetch<WhatsAppStatus>("GET", "/api/whatsapp")
          .then(show)
          .catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    error,
    link: (req: WhatsAppLinkReq) =>
      act(() => apiFetch<WhatsAppStatus>("POST", "/api/whatsapp/link", req)),
    unlink: () =>
      act(async () => {
        await apiFetch("DELETE", "/api/whatsapp");
        return { state: "unlinked" };
      }),
  };
}

const alertLine = (text: string) => (
  <p role="alert" style={{ ...errorText, margin: "10px 0 0" }}>
    {text}
  </p>
);

// The buttons that link the member's phone. `again`: after a link that
// stopped. `deadCodePhone`: the number of a pairing code that no longer works.
export function WhatsAppLinkForm({
  again,
  deadCodePhone,
}: {
  again?: boolean;
  deadCodePhone?: string;
}) {
  const { t } = useI18n();
  const { busy, error, link } = useWhatsAppLink();
  const [codeForm, setCodeForm] = useState(!!deadCodePhone);
  const [phone, setPhone] = useState(deadCodePhone ? `+${deadCodePhone}` : "");
  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Btn
          kind="primary"
          disabled={busy}
          onClick={() => void link({ method: "qr" })}
          data-whatsapp-link=""
        >
          {again
            ? t("integrations.whatsapp.linkAgain")
            : t("integrations.whatsapp.link")}
        </Btn>
        {!codeForm && (
          <Btn onClick={() => setCodeForm(true)} data-whatsapp-code-form="">
            {t("integrations.whatsapp.useCode")}
          </Btn>
        )}
      </div>
      {codeForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void link({ method: "code", phone });
          }}
          style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}
        >
          <input
            type="tel"
            name="whatsappPhone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={t("integrations.whatsapp.phonePlaceholder")}
            aria-label={t("integrations.whatsapp.phoneLabel")}
            style={{ ...input, width: 220 }}
          />
          <Btn
            disabled={busy || !phone.trim()}
            onClick={() => void link({ method: "code", phone })}
            data-whatsapp-get-code=""
          >
            {deadCodePhone
              ? t("integrations.whatsapp.newCode")
              : t("integrations.whatsapp.getCode")}
          </Btn>
        </form>
      )}
      <p style={{ ...hintText, margin: "12px 0 0" }}>
        {t("integrations.whatsapp.warning")}
      </p>
      {error && alertLine(t(error))}
    </>
  );
}

// The code that the member's phone reads or types.
function Linking({
  status,
  write,
}: {
  status: Extract<WhatsAppStatus, { state: "linking" }>;
  write: boolean;
}) {
  const { t } = useI18n();
  const { busy, error, unlink } = useWhatsAppLink();
  // Link again is in the Needs attention card, which can be far above.
  const here = useRef<HTMLDivElement>(null);
  useEffect(() => {
    here.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <div ref={here}>
      {status.method === "qr" && status.qrSvg && (
        <QrImage
          data-whatsapp-qr=""
          alt={t("integrations.whatsapp.qrAlt")}
          svg={status.qrSvg}
        />
      )}
      {status.method === "code" && status.pairingCode && (
        <p
          data-whatsapp-pairing-code=""
          style={{
            fontFamily: "var(--font-mono, monospace)",
            fontSize: 24,
            letterSpacing: 4,
            margin: "4px 0",
          }}
        >
          {status.pairingCode}
        </p>
      )}
      <p style={{ ...hintText, margin: "10px 0" }}>
        {!status.qrSvg && !status.pairingCode
          ? t("integrations.whatsapp.starting")
          : status.method === "qr"
            ? t("integrations.whatsapp.scanSteps")
            : t("integrations.whatsapp.codeSteps")}
      </p>
      {write && (
        <Btn
          disabled={busy}
          onClick={() => void unlink()}
          data-whatsapp-cancel=""
        >
          {t("common.cancel")}
        </Btn>
      )}
      {error && alertLine(t(error))}
    </div>
  );
}

export function WhatsAppSection({
  routes,
  failed,
  paused,
  open,
  setOpen,
  known,
}: SectionProps & {
  routes: Answer<WhatsAppRoute[]>;
  // The state could not be read.
  failed: boolean;
}) {
  const { t } = useI18n();
  const { whatsappStatus: status } = useAppState();
  // A pack that gives environment at read shows the link, not its changes.
  const write = useCan("environment", "write");
  const { busy, error, unlink } = useWhatsAppLink();
  const [held] = useState(getWhatsAppLayout);
  const rows = routes.value;

  // Each answer: the next load holds this layout.
  useEffect(() => {
    if (!status) return;
    const linked = status.state === "linked" || status.state === "dead";
    setWhatsAppLayout({
      linked,
      rows: rows ? rows.length : getWhatsAppLayout().rows,
    });
  }, [status, rows]);

  const source =
    status?.state === "linked" || status?.state === "dead" ? status : null;
  const connected = source !== null || (!status && !failed && held.linked);
  const now = source && whatsappSource(source);
  const info = known(WHATSAPP_APP);

  const linkedCard = (
    <>
      <SourceHead
        app="WhatsApp"
        source={
          source &&
          now && {
            id: WHATSAPP_APP,
            who: source.phone ? `+${source.phone}` : "WhatsApp",
            state: sourceState(now, paused),
            since: now.since,
            lastAt: info?.lastAt,
          }
        }
        open={open}
        setOpen={setOpen}
        manage={
          write ? (
            <ConfirmButton
              id="whatsapp"
              filled
              label={t("integrations.whatsapp.unlink")}
              disabled={busy}
              onConfirm={() => void unlink()}
              data-whatsapp-unlink=""
            />
          ) : undefined
        }
      />
      {error && alertLine(t(error))}
      <WhatsAppChats
        routes={routes}
        heldRows={held.rows}
        ready={source !== null}
        others={info?.others}
        selfPhone={source?.phone}
        write={write}
        open={open}
        setOpen={setOpen}
      />
    </>
  );

  return (
    <section
      data-integrations-card="whatsapp"
      data-whatsapp-state={status?.state ?? "loading"}
      style={flatCard}
      aria-busy={!status && !failed}
    >
      {connected ? (
        source ? (
          linkedCard
        ) : (
          <Reserved dim>{linkedCard}</Reserved>
        )
      ) : (
        <>
          <AppName app="WhatsApp" />
          {status && "reason" in status && status.reason && (
            <p
              data-whatsapp-reason={status.reason}
              style={{
                ...hintText,
                color: "var(--orange-text)",
                margin: "0 0 12px",
              }}
            >
              {t(WHATSAPP_REASON[status.reason])}
            </p>
          )}
          {status?.state === "linking" && (
            <Linking status={status} write={write} />
          )}
          {status?.state === "unlinked" && write && (
            <WhatsAppLinkForm key={status.phone} deadCodePhone={status.phone} />
          )}
          {!status &&
            (failed
              ? alertLine(t("integrations.whatsapp.error.failed"))
              : write && (
                  <Reserved dim>
                    <WhatsAppLinkForm />
                  </Reserved>
                ))}
        </>
      )}
    </section>
  );
}

const TRIGGER: Record<WhatsAppRouteTrigger, PlainMessageKey> = {
  mention: "integrations.whatsapp.rows.trigger.mention",
  all: "integrations.whatsapp.rows.trigger.all",
};

// Turning a right on turns the other one off; drafts names both.
const RIGHT_BODY: Record<
  MessagingRight,
  Pick<WhatsAppRouteUpdateReq, "readOnly" | "sendDirect">
> = {
  read: { readOnly: true },
  draft: { readOnly: false, sendDirect: false },
  auto: { readOnly: false, sendDirect: true },
};

// "+447700900123" for a contact by number; null for a LID or a group.
function chatNumber(chat: string): string | null {
  const m = /^([0-9]+)@s\.whatsapp\.net$/.exec(chat);
  return m ? `+${m[1]}` : null;
}

function chatItem({ chat, name }: WhatsAppChatSeen): PickerItem {
  const number = chatNumber(chat);
  const digits = number?.slice(1);
  return {
    value: chat,
    label: name,
    data: true,
    digits,
    // A person with no saved name is listed by the number already.
    detail: number && name.replace(/\D/g, "") !== digits ? number : undefined,
  };
}

// The chats that reach an agent. `ready` false: the card is held.
function WhatsAppChats({
  routes,
  heldRows,
  ready,
  others,
  selfPhone,
  write,
  open,
  setOpen,
}: {
  routes: Answer<WhatsAppRoute[]>;
  heldRows: number;
  ready: boolean;
  others?: number;
  selfPhone?: string;
  write: boolean;
} & Pick<SectionProps, "open" | "setOpen">) {
  const { t } = useI18n();
  const { agents } = useAppState();
  const list = ready ? routes.value : null;
  const autoHint = t("integrations.whatsapp.rows.directHint");
  const adding = open?.kind === "add" && open.id === WHATSAPP_APP;
  const foot = (
    <SourceFoot
      sourceId={list ? WHATSAPP_APP : null}
      others={list ? others : undefined}
      write={write}
      setOpen={setOpen}
    />
  );
  return (
    <SourceChats>
      <div data-whatsapp-rows="">
        {list === null ? (
          routes.failed ? (
            alertLine(t("integrations.whatsapp.error.failed"))
          ) : (
            <Reserved dim>
              {heldRows === 0 && (
                <Empty>{t("integrations.whatsapp.rows.empty")}</Empty>
              )}
              {Array.from({ length: heldRows }, (_, i) => (
                <ChatRow
                  key={i}
                  chat={null}
                  write={write}
                  autoHint={autoHint}
                  shellWarning={null}
                />
              ))}
              {foot}
            </Reserved>
          )
        ) : (
          <>
            {list.length === 0 && (
              <Empty>{t("integrations.whatsapp.rows.empty")}</Empty>
            )}
            {list.map((r) => {
              const agent = agents.find((a) => a.id === r.agentId);
              return (
                <ChatRow
                  key={r.id}
                  data-whatsapp-row={r.id}
                  chat={{
                    id: r.id,
                    name: r.name,
                    agent: agent?.name ?? null,
                    more:
                      r.group && r.trigger !== "all"
                        ? [t(TRIGGER.mention)]
                        : [],
                    right: messagingRight(r),
                    dead: r.dead,
                  }}
                  write={write}
                  autoHint={autoHint}
                  shellWarning={
                    agent && !belowStandard(agentAccessOf(agent))
                      ? t("integrations.whatsapp.rows.shellWarning")
                      : null
                  }
                  onRight={async (right) => {
                    await apiFetch(
                      "PATCH",
                      `/api/whatsapp/routes/${r.id}`,
                      RIGHT_BODY[right],
                    );
                    await routes.read();
                  }}
                  editing={open?.kind === "edit" && open.id === r.id}
                  onEdit={() =>
                    setOpen(
                      open?.kind === "edit" && open.id === r.id
                        ? null
                        : { kind: "edit", id: r.id },
                    )
                  }
                  editHook={{ "data-whatsapp-row-edit": r.id }}
                >
                  <ChatForm
                    editing={r}
                    routes={list}
                    selfPhone={selfPhone}
                    reload={routes.read}
                    onClose={() => setOpen(null)}
                  />
                </ChatRow>
              );
            })}
            {adding && write ? (
              <ChatForm
                editing={null}
                routes={list}
                selfPhone={selfPhone}
                reload={routes.read}
                onClose={() => setOpen(null)}
              />
            ) : (
              foot
            )}
          </>
        )}
      </div>
    </SourceChats>
  );
}

// The picker's prompt (nothing picked yet) and its "by number" choice. A
// chat id always holds "@", so neither is a chat.
const NO_CHAT = "";
const BY_NUMBER = "#number";
const checkLabel = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 12,
  color: "var(--text-primary)",
  marginTop: 12,
} as const;

// As tall as the form's selects, with the text where theirs starts.
const chatMenuBox = {
  ...input,
  padding: "8px 11px 8px 15px",
  lineHeight: "17px",
} as const;

// The Add form, or the Edit form of `editing`, whose chat is fixed. `selfPhone`:
// the linked number, whose own chat the picker lists first.
function ChatForm({
  editing,
  routes,
  selfPhone,
  reload,
  onClose,
}: {
  editing: WhatsAppRoute | null;
  routes: WhatsAppRoute[];
  selfPhone?: string;
  reload: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { rooms } = useAppState();
  const { mine, start } = useRouteAgents();
  const chatLabelId = useId();
  const [chats, setChats] = useState<WhatsAppChatSeen[]>([]);
  const [chatsRead, setChatsRead] = useState(false);
  const [chat, setChat] = useState(NO_CHAT);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState(editing?.name ?? "");
  const [agentId, setAgentId] = useState(() => start(editing?.agentId));
  const [trigger, setTrigger] = useState<WhatsAppRouteTrigger>(
    editing?.trigger ?? "mention",
  );
  const [right, setRight] = useState<MessagingRight>("read");
  const [prefix, setPrefix] = useState(editing?.prefix ?? "");
  const [ownMessages, setOwnMessages] = useState(editing?.ownMessages === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainMessageKey | null>(null);

  useEffect(() => {
    if (editing) return;
    apiFetch<WhatsAppChatSeen[]>("GET", "/api/whatsapp/chats")
      .then(setChats)
      .catch(() => {})
      .finally(() => setChatsRead(true));
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const picked = chats.find((c) => c.chat === chat) ?? null;
  const group = editing ? editing.group : (picked?.group ?? false);
  const routed = new Set(routes.map((r) => r.chat));
  const free = chats.filter((c) => !routed.has(c.chat));
  const selfChat =
    selfPhone && !routed.has(`${selfPhone}@s.whatsapp.net`)
      ? `${selfPhone}@s.whatsapp.net`
      : null;
  const sections: PickerSection[] = [
    {
      id: "self",
      items: selfChat
        ? [
            {
              value: selfChat,
              label: t("integrations.whatsapp.rows.myself", {
                phone: `+${selfPhone}`,
              }),
              digits: selfPhone,
            },
          ]
        : [],
    },
    {
      id: "number",
      items: [
        { value: BY_NUMBER, label: t("integrations.whatsapp.rows.byNumber") },
      ],
      always: true,
    },
    {
      id: "groups",
      label: t("integrations.whatsapp.rows.groups"),
      items: free.filter((c) => c.group).map(chatItem),
    },
    {
      id: "people",
      label: t("integrations.whatsapp.rows.people"),
      items: free.filter((c) => !c.group).map(chatItem),
    },
  ];
  const agent = mine.find((a) => a.id === agentId) ?? null;

  // `query`: what the member searched for before the pick.
  function pick(next: string, query: string) {
    setChat(next);
    // A searched number goes to the Number field when it is complete.
    if (next === BY_NUMBER && normaliseWhatsAppPhone(query))
      setPhone(query.trim());
    const ownName = `+${selfPhone}`;
    // Every message in the member's own chat is theirs.
    if (next === selfChat) {
      if (!name.trim()) setName(ownName);
      setOwnMessages(true);
      return;
    }
    // Away from the own chat: undo what its pick filled in.
    let current = name;
    if (chat === selfChat) {
      setOwnMessages(false);
      if (name === ownName) current = "";
    }
    const seen = chats.find((c) => c.chat === next);
    // A group's name can be longer than the server takes.
    if (seen && !current.trim())
      current = [...seen.name].slice(0, WHATSAPP_ROUTE_NAME_MAX).join("");
    setName(current);
  }

  async function run(work: () => Promise<unknown>, byNumber = false) {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      onClose();
    } catch (err) {
      const code = err instanceof ApiError ? err.status : 0;
      setError(
        code === 409
          ? "integrations.whatsapp.rows.error.taken"
          : code === 400 && byNumber
            ? "integrations.whatsapp.error.phone"
            : "integrations.whatsapp.error.failed",
      );
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (editing) {
      const update: WhatsAppRouteUpdateReq = {
        name,
        agentId,
        ...(group ? { trigger } : {}),
        prefix,
        ownMessages,
      };
      await run(() =>
        apiFetch("PATCH", `/api/whatsapp/routes/${editing.id}`, update),
      );
      return;
    }
    const settings = {
      ...RIGHT_BODY[right],
      ...(prefix.trim() ? { prefix } : {}),
      ...(ownMessages ? { ownMessages: true } : {}),
    };
    const req: WhatsAppRouteCreateReq =
      chat === BY_NUMBER
        ? { phone, name, agentId, ...settings }
        : { chat, name, agentId, ...(group ? { trigger } : {}), ...settings };
    await run(
      () => apiFetch("POST", "/api/whatsapp/routes", req),
      chat === BY_NUMBER,
    );
  }

  const ready =
    (editing !== null || chat !== NO_CHAT) &&
    name.trim() !== "" &&
    agent !== null &&
    (editing !== null || chat !== BY_NUMBER || phone.trim() !== "");

  return (
    <form
      data-whatsapp-add-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) void save();
      }}
      style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 4 }}
    >
      {editing ? (
        <Field label={t("integrations.whatsapp.rows.chat")}>
          <span style={{ fontSize: 12.5 }}>
            {editing.group
              ? t("integrations.whatsapp.rows.group")
              : (chatNumber(editing.chat) ?? editing.chat.split("@")[0])}
          </span>
        </Field>
      ) : (
        <Field
          label={t("integrations.whatsapp.rows.chat")}
          labelId={chatLabelId}
          hint={t("integrations.whatsapp.rows.chatHint")}
        >
          <SearchPicker
            name="whatsappChat"
            value={chat}
            sections={sections}
            prompt={t("integrations.whatsapp.rows.chatPrompt")}
            searchLabel={t("integrations.whatsapp.rows.chatSearch")}
            labelledBy={chatLabelId}
            // Until the chats are here, so that the open list never grows.
            disabled={!chatsRead}
            onPick={pick}
            style={chatMenuBox}
          />
        </Field>
      )}
      {!editing && chat === BY_NUMBER && (
        <Field label={t("integrations.whatsapp.rows.number")}>
          <input
            type="tel"
            name="whatsappRowPhone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={t("integrations.whatsapp.phonePlaceholder")}
            style={{ ...input, width: "100%" }}
          />
        </Field>
      )}
      <Field
        label={t("integrations.whatsapp.rows.name")}
        hint={t("integrations.whatsapp.rows.nameHint")}
      >
        <input
          name="whatsappRowName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={WHATSAPP_ROUTE_NAME_MAX}
          style={{ ...input, width: "100%" }}
        />
      </Field>
      <Field label={t("integrations.whatsapp.rows.agent")}>
        {mine.length === 0 ? (
          <span style={hintText}>
            {t("integrations.whatsapp.rows.noAgents")}
          </span>
        ) : (
          <select
            name="whatsappRowAgent"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            style={{ ...input, width: "100%" }}
          >
            <AgentOptions agents={mine} rooms={rooms} />
          </select>
        )}
      </Field>
      {group && (
        <Field label={t("integrations.whatsapp.rows.trigger")}>
          <Choice
            label={t("integrations.whatsapp.rows.trigger")}
            value={trigger}
            onChange={setTrigger}
            options={(["mention", "all"] as const).map((v) => ({
              value: v,
              label: t(TRIGGER[v]),
            }))}
          />
        </Field>
      )}
      {agent && !belowStandard(agentAccessOf(agent)) && (
        <p
          data-whatsapp-shell-warning=""
          style={{
            ...hintText,
            color: "var(--orange-text)",
            margin: "10px 0 0",
          }}
        >
          {t("integrations.whatsapp.rows.shellWarning")}
        </p>
      )}
      <label style={checkLabel}>
        <input
          type="checkbox"
          name="whatsappRowOwnMessages"
          checked={ownMessages}
          onChange={() => setOwnMessages(!ownMessages)}
        />
        {t("integrations.whatsapp.rows.ownMessages")}
      </label>
      {!ownMessages && (
        <p data-whatsapp-own-hint="" style={{ ...hintText, margin: "6px 0 0" }}>
          {t("integrations.whatsapp.rows.ownMessagesHint")}
        </p>
      )}
      {!editing && (
        <RightField
          value={right}
          onChange={setRight}
          autoHint={t("integrations.whatsapp.rows.directHint")}
        />
      )}
      <Field
        label={t("integrations.whatsapp.rows.prefix")}
        hint={t("integrations.whatsapp.rows.prefixHint")}
      >
        <input
          name="whatsappRowPrefix"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          maxLength={WHATSAPP_PREFIX_MAX}
          style={{ ...input, width: "100%" }}
        />
      </Field>
      <FormButtons
        ready={ready}
        busy={busy}
        onCancel={onClose}
        onSave={save}
        saveLabel={t(
          editing ? "common.save" : "integrations.whatsapp.rows.save",
        )}
        start={
          editing && (
            <ConfirmButton
              id={editing.id}
              label={t("common.delete")}
              disabled={busy}
              onConfirm={() =>
                void run(() =>
                  apiFetch("DELETE", `/api/whatsapp/routes/${editing.id}`),
                )
              }
              data-whatsapp-row-delete={editing.id}
            />
          )
        }
      />
      {error && alertLine(t(error))}
    </form>
  );
}
