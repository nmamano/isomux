// Notifications on this device. PushDevicesBlock is Integrations → Pager →
// This device: switch pushes on or off for this browser, send a test, and
// remove the member's other devices (a collapsed row). PushThisDevice is the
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
import { cardStyle } from "./access-shared.tsx";
import { SavedMark, useSavedMark } from "./SavedMark.tsx";
import { onShellHello, useShellTakes } from "../app-channel.ts";
import {
  lookAtAppPush,
  turnOffAppPush,
  turnOnAppPush,
  type NoAddress,
  type PushHere,
  type TurnedOn,
} from "../app-push.ts";
import { getDevice } from "../device-settings.ts";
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
    // The viewer is not known yet (PagerSettingsPane.tsx).
    if (!username) return;
    const loadNow = () =>
      void load().catch(() => {
        // The block stays hidden: the pager pane above reports a dead server.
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
      label: getDevice() ?? guessDeviceLabel(env),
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
// this browser without a trip to the Pager page.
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

export function PushDevicesBlock({ username }: { username: string }) {
  const { t } = useI18n();
  const {
    data,
    support,
    thisId,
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
  const [othersOpen, setOthersOpen] = useState(false);
  // A removed device stops getting pages, and only that device can add
  // itself again: Remove asks first.
  const removeStep = useConfirmStep();
  const others = data?.devices.filter((d) => d.id !== thisId) ?? [];
  // The switch's own result; removing another device does not change it.
  const mark = useSavedMark();
  const toggle = async () => {
    mark.clear();
    if (await (thisId ? remove(thisId) : turnOn())) mark.saved();
  };

  return (
    <div style={cardStyle} data-testid="push-devices">
      {support === "ok" ? (
        <div style={{ ...row, minHeight: FIRST_LINE_MIN_HEIGHT }}>
          {pagerWrite && (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                data-testid="push-toggle"
                data-on={on}
                onClick={() => void toggle()}
                disabled={busy || !data}
                style={{
                  ...switchButton,
                }}
              >
                <span
                  aria-hidden
                  style={{
                    ...switchTrack,
                    background: on ? "var(--accent)" : "var(--border-medium)",
                  }}
                >
                  <span style={{ ...switchKnob, left: on ? 16 : 2 }} />
                </span>
                {t("push.settings.switch")}
              </button>
              <SavedMark state={mark.state} />
              {on && (
                <button
                  data-testid="push-test"
                  onClick={() => void test()}
                  disabled={busy}
                  style={cardActionBtn}
                >
                  {t("push.settings.test")}
                </button>
              )}
            </>
          )}
          {status && statusLine(status)}
        </div>
      ) : (
        <p
          data-testid="push-unsupported"
          data-reason={support}
          style={{ ...dialogHint, margin: 0, minHeight: FIRST_LINE_MIN_HEIGHT }}
        >
          {support === "ios-install"
            ? t("push.settings.iosInstall")
            : t("push.settings.unsupported")}
        </p>
      )}
      {blocked && (
        <p style={{ ...dialogHint, margin: "8px 0 0" }}>{blockedText}</p>
      )}
      {others.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            data-testid="push-others"
            aria-expanded={othersOpen}
            onClick={() => setOthersOpen(!othersOpen)}
            style={disclosure}
          >
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              aria-hidden
              style={{
                transform: othersOpen ? "rotate(90deg)" : undefined,
                transition: "transform 120ms",
              }}
            >
              <path
                d="M3 1.5 L7 5 L3 8.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
            {t("push.settings.otherDevices", { count: others.length })}
          </button>
          {othersOpen &&
            others.map((d) => (
              <div
                key={d.id}
                data-testid="push-device"
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  marginTop: 6,
                  paddingLeft: 16,
                  fontSize: 12,
                  color: "var(--text-secondary)",
                }}
              >
                <span>{d.label || t("push.settings.unnamed")}</span>
                {d.lastFailure && (
                  <span style={{ color: "var(--red-text)", fontSize: 11 }}>
                    {t("pager.delivery.failed", {
                      reason: t(PUSH_FAILURE_KEYS[d.lastFailure]),
                    })}
                  </span>
                )}
                {pagerWrite && (
                  <button
                    data-testid="push-remove"
                    {...removeStep.bind(d.id)}
                    onClick={() =>
                      removeStep.confirm(d.id, () => void remove(d.id))
                    }
                    disabled={busy}
                    style={{
                      ...cardActionBtn,
                      ...(removeStep.armed === d.id ? armedConfirmLook : null),
                    }}
                  >
                    {t(
                      removeStep.armed === d.id
                        ? "common.confirmQuestion"
                        : "push.settings.remove",
                    )}
                  </button>
                )}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

// The block's first line, the switch row or the line that says this browser
// cannot take push, keeps one height: before the devices answer, the block
// guesses from the browser, and the answer can say the office has no push key.
// The switch track's height.
const FIRST_LINE_MIN_HEIGHT = 18;

const row: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 10,
};

const switchButton: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  padding: 0,
  border: "none",
  background: "transparent",
  color: "var(--text-primary)",
  fontSize: 13,
  cursor: "pointer",
};

const switchTrack: React.CSSProperties = {
  position: "relative",
  display: "inline-block",
  width: 32,
  height: 18,
  borderRadius: 9,
  transition: "background 120ms",
};

const switchKnob: React.CSSProperties = {
  position: "absolute",
  top: 2,
  width: 14,
  height: 14,
  borderRadius: "50%",
  background: "#fff",
  transition: "left 120ms",
};

const disclosure: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: 0,
  border: "none",
  background: "transparent",
  color: "var(--text-secondary)",
  fontSize: 12,
  cursor: "pointer",
};
