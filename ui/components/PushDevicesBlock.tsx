// The member's devices. PushDevicesBlock is Settings → You → Notifications →
// Devices: the switch of this device, a test, and the other devices, which can
// only be turned off here. PushThisDevice is the
// "Turn on for this device" control under the Push level of the room view
// legend. Both read and change the same devices through usePushDevices, in a
// browser (ui/push-subscription.ts) and in our phone app (ui/app-push.ts).
// Server side: server/web-push-*.ts and the pushDevices.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  PushDevice,
  PushDeviceFailure,
  PushDeviceKind,
  PushDeviceReq,
  PushDevicesRes,
  PushTestRes,
} from "../../shared/contract-shapes.ts";
import type { MessageKey } from "../../shared/i18n/en.ts";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
} from "./dialog-styles.ts";
import { card, Placeholder } from "../integrations/kit.tsx";
import { noTranslate } from "../no-translate.ts";
import { Reserved } from "./Reserved.tsx";
import { SavedMark, useSavedMark } from "./SavedMark.tsx";
import { Switch } from "./Switch.tsx";
import { onShellHello, useShellTakes } from "../app-channel.ts";
import {
  lookAtAppPush,
  turnOffAppPush,
  turnOnAppPush,
  type NoAddress,
  type PushHere,
  type TurnedOn,
} from "../app-push.ts";
import {
  getDevice,
  getPushDevicesLayout,
  setPushDevicesLayout,
} from "../device-settings.ts";
import { useAppState } from "../store.tsx";
import {
  currentDeviceId,
  guessDeviceLabel,
  pushSupport,
  readPushEnv,
  subscribe,
  unsubscribe,
} from "../push-subscription.ts";

const PUSH_FAILURE_KEYS = {
  gone: "push.failure.gone",
  rejected: "push.failure.rejected",
  unreachable: "push.failure.unreachable",
} as const satisfies Record<PushDeviceFailure, MessageKey>;

// Why our phone app has no address for notifications.
const NO_ADDRESS_KEYS = {
  "no-answer": "push.settings.noAnswer",
  "no-google": "push.settings.noGoogle",
  refused: "push.settings.refused",
} as const satisfies Record<NoAddress, MessageKey>;

// The member's push devices and this browser's place among them.
export function usePushDevices(username: string) {
  const { t } = useI18n();
  const path = `/api/users/${encodeURIComponent(username)}/push-devices`;
  const [env] = useState(readPushEnv);
  const takesNotifications = useShellTakes("notifications");
  const { sessionContext } = useAppState();
  // Only the member's own page has this block.
  const member = takesNotifications ? sessionContext : null;
  const inApp = member !== null;
  const [here, setHere] = useState<PushHere | null>(null);
  const data = here?.data ?? null;
  const thisId = here?.id ?? null;
  const label = getDevice() ?? guessDeviceLabel(env);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const mounted = useRef(true);
  // An office with no key (the demo) cannot send.
  const support =
    data?.publicKey === "" ? "unsupported" : inApp ? "ok" : pushSupport(env);

  const blockedText = t(
    inApp ? "push.settings.blockedInApp" : "push.settings.blocked",
  );

  async function lookAtBrowser(): Promise<PushHere> {
    const next = await apiFetch<PushDevicesRes>("GET", path);
    if (!next.publicKey || pushSupport(env) !== "ok")
      return { data: next, id: null, blocked: false };
    const sub = await currentDeviceId(next.publicKey).catch(() => null);
    const id = next.devices.some((d) => d.id === sub) ? sub : null;
    return {
      data: next,
      id,
      blocked: !id && Notification.permission === "denied",
    };
  }

  async function load() {
    const next = await (member ? lookAtAppPush(member) : lookAtBrowser());
    if (mounted.current) setHere(next);
  }

  useEffect(() => {
    mounted.current = true;
    // The viewer is not known yet (NotificationsPane.tsx).
    if (!username) return;
    const loadNow = () =>
      void load().catch(() => {
        // The block stays hidden: the page's menus report a dead server.
      });
    loadNow();
    // The app says hello again when the phone has a new address.
    const stop = inApp ? onShellHello(loadNow) : undefined;
    return () => {
      mounted.current = false;
      stop?.();
    };
    // load reads only path, inApp and the browser.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, inApp]);

  async function run(
    work: () => Promise<{ ok: boolean; text: string } | null>,
  ) {
    setBusy(true);
    setStatus(null);
    try {
      const result = await work();
      if (mounted.current) setStatus(result);
    } catch (e) {
      if (mounted.current) {
        setStatus({
          ok: false,
          text: e instanceof ApiError ? e.message : t("push.settings.failed"),
        });
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function turnOnBrowser(publicKey: string): Promise<TurnedOn> {
    // First, inside the tap: iOS asks only from a user gesture.
    const permission = await Notification.requestPermission();
    if (permission === "default") return "dismissed";
    if (permission !== "granted") return "blocked";
    const sub = await subscribe(publicKey);
    const body: PushDeviceReq = {
      ...sub,
      label,
      kind: "browser",
    };
    await apiFetch<PushDevice>("POST", path, body);
    return "on";
  }

  // Each resolves true only when this device really turned on or off.
  const turnOn = async () => {
    let done = false;
    await run(async () => {
      const result = await (member
        ? turnOnAppPush(member, data!)
        : turnOnBrowser(data!.publicKey));
      // A dismissed prompt is not a refusal: nothing to say, tap again.
      if (result === "dismissed") return null;
      if (result === "blocked") {
        if (mounted.current) setHere((now) => now && { ...now, blocked: true });
        return { ok: false, text: blockedText };
      }
      if (result !== "on")
        return { ok: false, text: t(NO_ADDRESS_KEYS[result]) };
      await load();
      done = true;
      return null;
    });
    return done;
  };

  const remove = async (id: string) => {
    let done = false;
    await run(async () => {
      await apiFetch<void>("DELETE", `${path}/${encodeURIComponent(id)}`);
      if (id === thisId) {
        if (inApp) turnOffAppPush(data!.publicKey);
        else await unsubscribe().catch(() => {});
      }
      await load();
      done = true;
      return null;
    });
    return done;
  };

  const test = () =>
    run(async () => {
      const res = await apiFetch<PushTestRes>(
        "POST",
        `${path}/${encodeURIComponent(thisId!)}/test`,
      );
      if (res.delivered) return { ok: true, text: t("push.settings.testSent") };
      if (res.failure === "gone") await load();
      return {
        ok: false,
        text: t("push.settings.testFailed", {
          reason: t(PUSH_FAILURE_KEYS[res.failure]),
        }),
      };
    });

  return {
    data,
    support,
    thisId,
    inApp,
    // What this device is called when it turns on.
    label,
    on: thisId !== null,
    blocked: support === "ok" && (here?.blocked ?? false),
    blockedText,
    busy,
    status,
    turnOn,
    remove,
    test,
  };
}

// Under the Push level of the room view legend: turn on notifications for
// this browser without a trip to the Notifications page.
export function PushThisDevice({
  username,
}: {
  username: string;
}): React.ReactElement | null {
  const { t } = useI18n();
  const { data, support, on, blocked, blockedText, busy, status, turnOn } =
    usePushDevices(username);
  // Set by a tap here, so a browser that was on before says nothing.
  const [tapped, setTapped] = useState(false);
  // Turning on saves a device, a change on pager.
  const pagerWrite = useCan("pager", "write");

  if (!data || !pagerWrite) return null;
  if (support !== "ok") {
    return (
      <p
        data-testid="push-unsupported"
        data-reason={support}
        style={{ ...dialogHint, margin: 0 }}
      >
        {support === "ios-install"
          ? t("push.settings.iosInstall")
          : t("push.settings.unsupported")}
      </p>
    );
  }
  if (on)
    return tapped
      ? statusLine({ ok: true, text: t("settings.room.pushOn") })
      : null;
  // A refused prompt leaves the browser blocked: one line says so.
  if (blocked) {
    return <p style={{ ...dialogHint, margin: 0 }}>{blockedText}</p>;
  }
  return (
    <div style={row}>
      <button
        type="button"
        data-testid="push-turn-on"
        onClick={() => {
          setTapped(true);
          void turnOn();
        }}
        disabled={busy}
        style={cardActionBtn}
      >
        {t("settings.room.pushTurnOn")}
      </button>
      {status && statusLine(status)}
    </div>
  );
}

function statusLine(status: { ok: boolean; text: string }) {
  return (
    <span
      role="status"
      data-testid="push-status"
      data-ok={status.ok}
      style={{
        fontSize: 11,
        color: status.ok ? "var(--text-muted)" : "var(--red-text)",
      }}
    >
      {status.text}
    </span>
  );
}

// The name of a device and what holds it. Nothing for an old entry at an
// address that does not tell.
function DeviceName({ label, kind }: { label: string; kind?: PushDeviceKind }) {
  const { t, rich } = useI18n();
  const name = (
    <span {...noTranslate()}>{label || t("push.settings.unnamed")}</span>
  );
  return (
    <span>
      {kind === undefined
        ? name
        : rich(
            kind === "app" ? "push.settings.inApp" : "push.settings.inBrowser",
            { device: name },
          )}
    </span>
  );
}

const sameLabel = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export function PushDevicesBlock({ username }: { username: string }) {
  const { t } = useI18n();
  const {
    data,
    support,
    thisId,
    inApp,
    label,
    on,
    blocked,
    blockedText,
    busy,
    status,
    turnOn,
    remove,
    test,
  } = usePushDevices(username);
  // A pack that gives pager at read lists the devices, not their changes.
  const pagerWrite = useCan("pager", "write");
  // A device that is off gets nothing, and only that device can turn itself
  // on again: Turn off asks first.
  const removeStep = useConfirmStep();
  // While the list loads, as many rows as last time.
  const [held] = useState(getPushDevicesLayout);
  const mine = data?.devices.find((d) => d.id === thisId);
  const others = data?.devices.filter((d) => d.id !== thisId) ?? [];
  useEffect(() => {
    if (data) setPushDevicesLayout({ others: others.length });
  }, [data, others.length]);
  // The switch's own result; turning another device off does not change it.
  const mark = useSavedMark();
  const toggle = async () => {
    mark.clear();
    if (await (thisId ? remove(thisId) : turnOn())) mark.saved();
  };
  const myLabel = mine?.label || label;

  return (
    <div style={{ ...card, marginTop: 12 }} data-testid="push-devices">
      {support === "ok" ? (
        <div data-testid="push-this-device" style={deviceRow}>
          <span style={{ minWidth: 0 }}>
            <DeviceName label={myLabel} kind={inApp ? "app" : "browser"} />{" "}
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {t("push.settings.thisDevice")}
            </span>
          </span>
          <span style={{ ...row, justifyContent: "flex-end" }}>
            <SavedMark state={mark.state} />
            <Switch
              data-testid="push-toggle"
              data-on={on}
              on={on}
              label={t("push.settings.switch")}
              disabled={busy || !data || !pagerWrite}
              onChange={() => void toggle()}
            />
          </span>
        </div>
      ) : (
        <p
          data-testid="push-unsupported"
          data-reason={support}
          style={{ ...dialogHint, ...deviceRow, fontSize: 12, margin: 0 }}
        >
          {support === "ios-install"
            ? t("push.settings.iosInstall")
            : t("push.settings.unsupported")}
        </p>
      )}
      {blocked && (
        <p style={{ ...dialogHint, margin: "0 0 8px" }}>{blockedText}</p>
      )}
      {!data &&
        Array.from({ length: held.others }, (_, n) => (
          <div key={n} style={{ ...deviceRow, ...ruled }}>
            <span>
              <Placeholder width="9em" />
            </span>
            <Reserved dim>
              <button type="button" style={cardActionBtn}>
                {t("push.settings.turnOff")}
              </button>
            </Reserved>
          </div>
        ))}
      {others.map((d) => (
        <div
          key={d.id}
          data-testid="push-device"
          data-device-id={d.id}
          data-device-kind={d.kind}
          style={{ ...deviceRow, ...ruled }}
        >
          <div style={{ minWidth: 0 }}>
            <DeviceName label={d.label} kind={d.kind} />
            {inApp && on && d.kind !== "app" && sameLabel(d.label, myLabel) && (
              <p
                data-testid="push-twice"
                style={{ ...dialogHint, margin: "2px 0 0" }}
              >
                {t("push.settings.twice")}
              </p>
            )}
            {d.lastFailure && (
              <p
                style={{
                  ...dialogHint,
                  margin: "2px 0 0",
                  color: "var(--red-text)",
                }}
              >
                {t("pager.delivery.failed", {
                  reason: t(PUSH_FAILURE_KEYS[d.lastFailure]),
                })}
              </p>
            )}
          </div>
          {pagerWrite && (
            <button
              type="button"
              data-testid="push-remove"
              {...removeStep.bind(d.id)}
              onClick={() => removeStep.confirm(d.id, () => void remove(d.id))}
              disabled={busy}
              style={{
                ...cardActionBtn,
                flexShrink: 0,
                ...(removeStep.armed === d.id ? armedConfirmLook : null),
              }}
            >
              {t(
                removeStep.armed === d.id
                  ? "common.confirmQuestion"
                  : "push.settings.turnOff",
              )}
            </button>
          )}
        </div>
      ))}
      {pagerWrite && (
        <div style={{ ...ruled, paddingTop: 10 }}>
          <p style={{ ...dialogHint, margin: "0 0 8px" }}>
            {t("push.settings.addDevice")}
          </p>
          <div style={row}>
            <button
              type="button"
              data-testid="push-test"
              onClick={() => void test()}
              disabled={busy || !on}
              style={cardActionBtn}
            >
              {t("push.settings.test")}
            </button>
            {status && statusLine(status)}
          </div>
        </div>
      )}
    </div>
  );
}

const row: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 10,
};

// Before the devices answer, the first row guesses from the browser, and the
// answer can say that the office has no push key: both fit this height.
const deviceRow: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
  minHeight: 40,
  padding: "6px 0",
  fontSize: 13,
  color: "var(--text-primary)",
};

const ruled: React.CSSProperties = {
  borderTop: "1px solid var(--border-subtle)",
};
