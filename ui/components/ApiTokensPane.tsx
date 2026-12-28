import { useEffect, useMemo, useState, type ReactNode } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  ApiTokenCreateRes,
  ApiTokenListRes,
  ApiTokenWire,
} from "../../shared/contract-shapes.ts";
import {
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  armedConfirmLook,
  disabledFieldLook,
} from "./dialog-styles.ts";
import {
  MintedSecretBox,
  cardStyle,
  hint,
  sectionHeader,
} from "./access-shared.tsx";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { applyRoomOrder } from "../../shared/room-order.ts";
import {
  getApiTokensHeldCount,
  setApiTokensHeldCount,
} from "../device-settings.ts";
import { Pill } from "../integrations/kit.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { Data } from "./Data.tsx";
import { RoomPicker } from "./RoomPicker.tsx";
import { TokenSendReachLine } from "./TokenSendReachLine.tsx";
import { AREA_LABEL, AreaLevelsGrid, LEVEL_LABEL } from "./AreaLevelsGrid.tsx";
import { formatDateTime } from "../../shared/i18n/time.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  API_TOKEN_AREAS,
  API_TOKEN_PRESETS,
  repliesOnlyLimits,
  type ApiTokenAccess,
  type ApiTokenArea,
  type ApiTokenAreaLevels,
  type ApiTokenLimits,
} from "../../shared/api-token-limits.ts";

const DEVELOPER_API_GUIDE = "https://isomux.com/docs/developer-api";

const EXPIRY_OPTIONS = [30, 365, null] as const;
type ExpiryChoice = (typeof EXPIRY_OPTIONS)[number];

// "full" mints without limits; the presets fill the area list, and any change
// to it makes the choice "custom".
const ACCESS_CHOICES = [
  "full",
  "readOnly",
  "talkToAgents",
  "repliesOnly",
  "custom",
] as const;
type AccessChoice = (typeof ACCESS_CHOICES)[number];
type Areas = ApiTokenAreaLevels;

// The mint form's state: editable, frozen while the mint is in flight, or
// frozen on what was minted, with its secret, until New token. A change to a
// frozen form would not reach the token.
type MintState = "editing" | "minting" | { token: string };

const ACCESS_LABEL: Record<AccessChoice, PlainMessageKey> = {
  full: "settings.apiTokens.access.full",
  readOnly: "settings.apiTokens.access.readOnly",
  talkToAgents: "settings.apiTokens.access.talkToAgents",
  repliesOnly: "settings.apiTokens.access.repliesOnly",
  custom: "settings.apiTokens.access.custom",
};

function sameAreas(a: Areas, b: Areas): boolean {
  const keys = Object.keys(a) as ApiTokenArea[];
  return (
    keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
  );
}

// The choice a token's limits match: no limits is full access, a preset by its
// name, anything else custom. A replies-only token by the limits it can use
// (repliesOnlyLimits): a stored write it cannot use is read.
function accessOf(stored: ApiTokenLimits | undefined): AccessChoice {
  const limits = stored && repliesOnlyLimits(stored);
  if (!limits?.areas) return limits?.repliesOnly ? "custom" : "full";
  const talk = sameAreas(limits.areas, API_TOKEN_PRESETS.talkToAgents.areas);
  if (limits.repliesOnly) return talk ? "repliesOnly" : "custom";
  if (sameAreas(limits.areas, API_TOKEN_PRESETS.readOnly.areas))
    return "readOnly";
  return talk ? "talkToAgents" : "custom";
}

export function ApiTokensPane() {
  const { t, tn, rich } = useI18n();
  // null until the list read answers.
  const [tokens, setTokens] = useState<ApiTokenWire[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const { sessionContext, hasReceivedInitialState } = useAppState();
  const self = sessionContext?.username ?? null;
  // The pane can draw before the session says who is viewing. An office that
  // has loaded with nobody signed in holds no rows.
  const nobody = self === null && hasReceivedInitialState;
  const heldCount = useMemo(
    () => (nobody ? 0 : getApiTokensHeldCount(self)),
    [nobody, self],
  );
  const [name, setName] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<ExpiryChoice>(30);
  const [access, setAccess] = useState<AccessChoice>("full");
  const [areas, setAreas] = useState<Areas>({});
  // Only while Agents is Read and write.
  const [repliesOnly, setRepliesOnly] = useState(false);
  // "all": no room limit. "some": only the picked rooms.
  const [roomScope, setRoomScope] = useState<"all" | "some">("all");
  const [pickedRooms, setPickedRooms] = useState<string[]>([]);
  const memberRooms = useMemberRooms();
  const [mint, setMint] = useState<MintState>("editing");
  const frozen = mint !== "editing";
  const [error, setError] = useState<string | null>(null);
  // New token clears a secret shown once: it asks first.
  const newTokenStep = useConfirmStep();

  function load() {
    apiFetch<ApiTokenListRes>("GET", "/api/me/api-tokens")
      .then((res) => setTokens(res.apiTokens))
      .catch((err) =>
        setError(
          err instanceof ApiError
            ? err.message
            : t("settings.apiTokens.loadFailed"),
        ),
      )
      .finally(() => setLoaded(true));
  }

  // Once, on mount. `load` reads the catalog for its error fallback, but a
  // language change is no reason to refetch the token list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  // The shape the next visit holds while the list loads.
  useEffect(() => {
    if (self && tokens) setApiTokensHeldCount(self, tokens.length);
  }, [self, tokens]);

  const limits = mintLimits(
    access,
    areas,
    repliesOnly,
    roomScope,
    pickedRooms,
    memberRooms,
  );

  function create() {
    if (frozen || !name.trim()) return;
    setMint("minting");
    setError(null);
    apiFetch<ApiTokenCreateRes>("POST", "/api/me/api-tokens", {
      name: name.trim(),
      expiresInDays,
      ...limits,
    })
      .then((res) => {
        setTokens((current) => [res.apiToken, ...(current ?? [])]);
        setMint({ token: res.token });
      })
      .catch((err) => {
        setMint("editing");
        setError(
          err instanceof ApiError
            ? err.message
            : t("settings.apiTokens.createFailed"),
        );
      });
  }

  // Clears the secret and starts a new token from the defaults.
  function newToken() {
    setMint("editing");
    setError(null);
    setName("");
    setExpiresInDays(30);
    setAccess("full");
    setAreas({});
    setRepliesOnly(false);
    setRoomScope("all");
    setPickedRooms([]);
  }

  function chooseAccess(choice: AccessChoice) {
    setAccess(choice);
    if (choice === "full") setAreas({});
    else if (choice !== "custom")
      setAreas({ ...API_TOKEN_PRESETS[choice].areas });
    if (choice !== "custom") setRepliesOnly(choice === "repliesOnly");
  }

  function setArea(area: ApiTokenArea, level: ApiTokenAccess | "none") {
    setAccess("custom");
    if (area === "agents" && level !== "write") setRepliesOnly(false);
    setAreas((current) => {
      const next = { ...current };
      if (level === "none") delete next[area];
      else next[area] = level;
      return next;
    });
  }

  // On lowers each write a replies-only token cannot use to read
  // (repliesOnlyLimits). Off keeps the lowered levels.
  function toggleRepliesOnly(on: boolean) {
    const next = on
      ? repliesOnlyLimits({ areas, repliesOnly: true }).areas!
      : areas;
    setRepliesOnly(on);
    setAreas(next);
    setAccess(accessOf({ areas: next, ...(on ? { repliesOnly: true } : {}) }));
  }

  function revoke(id: string) {
    setError(null);
    apiFetch<void>("DELETE", `/api/me/api-tokens/${encodeURIComponent(id)}`)
      .then(() =>
        setTokens(
          (current) => current?.filter((token) => token.id !== id) ?? null,
        ),
      )
      .catch((err) =>
        setError(
          err instanceof ApiError
            ? err.message
            : t("settings.apiTokens.revokeFailed"),
        ),
      );
  }

  return (
    <div style={{ marginTop: 24 }}>
      <h4 style={sectionHeader}>{t("settings.sidebar.apiTokens")}</h4>
      <p style={hint}>
        {rich("settings.apiTokens.intro", {
          link: (chunk) => (
            <a
              href={DEVELOPER_API_GUIDE}
              target="_blank"
              rel="noreferrer"
              style={{ color: "var(--accent-text)" }}
            >
              {chunk}
            </a>
          ),
        })}
      </p>
      <label style={{ ...dialogLabel, marginTop: 14 }}>
        {t("settings.apiTokens.howToUse")}
      </label>
      <pre
        style={{
          margin: "0 0 12px",
          padding: "8px 10px",
          borderRadius: 6,
          background: "var(--bg-code)",
          border: "1px solid var(--border)",
          fontSize: 11,
          lineHeight: 1.5,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          color: "var(--text-secondary)",
          userSelect: "text",
        }}
      >
        {`# list your agents and their ids
curl ${window.location.origin}/agents -H "Authorization: Bearer <token>"

# message one
curl -X POST ${window.location.origin}/api/agents/<id>/messages \\
  -H "Authorization: Bearer <token>" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"..."}'`}
      </pre>

      <div style={cardStyle}>
        <label style={{ display: "block", fontSize: 12, marginBottom: 8 }}>
          {t("common.name")}
          <input
            data-testid="api-token-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("settings.apiTokens.namePlaceholder")}
            maxLength={64}
            disabled={frozen}
            style={{
              ...dialogInput,
              display: "block",
              width: "100%",
              marginTop: 5,
              ...(frozen ? disabledFieldLook : {}),
            }}
          />
        </label>
        <label style={{ display: "block", fontSize: 12 }}>
          {t("settings.apiTokens.expiresAfter")}
          <select
            value={expiresInDays === null ? "never" : expiresInDays}
            onChange={(event) =>
              setExpiresInDays(
                event.target.value === "never"
                  ? null
                  : (Number(event.target.value) as ExpiryChoice),
              )
            }
            disabled={frozen}
            style={{
              ...dialogInput,
              display: "block",
              width: "100%",
              marginTop: 5,
              ...(frozen ? disabledFieldLook : {}),
            }}
          >
            {EXPIRY_OPTIONS.map((days) => (
              <option
                key={days === null ? "never" : days}
                value={days === null ? "never" : days}
              >
                {days === null
                  ? t("settings.apiTokens.unlimited")
                  : tn("common.days", days)}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: "block", fontSize: 12, marginTop: 8 }}>
          {t("settings.apiTokens.access")}
          <select
            data-testid="api-token-access"
            value={access}
            onChange={(event) =>
              chooseAccess(event.target.value as AccessChoice)
            }
            disabled={frozen}
            style={{
              ...dialogInput,
              display: "block",
              width: "100%",
              marginTop: 5,
              ...(frozen ? disabledFieldLook : {}),
            }}
          >
            {ACCESS_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {t(ACCESS_LABEL[choice])}
              </option>
            ))}
          </select>
        </label>
        <TokenSendReachLine
          limits={limits.limits}
          style={{ ...hint, marginTop: 5 }}
        />
        {access !== "full" && (
          <AreaLevelsGrid
            areas={areas}
            onArea={setArea}
            disabled={frozen}
            repliesOnly={repliesOnly}
          />
        )}
        {access !== "full" && areas.agents === "write" && (
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginTop: 10,
              fontSize: 12,
              ...(frozen ? { color: "var(--text-hint)" } : {}),
            }}
          >
            <input
              type="checkbox"
              data-testid="api-token-replies-only"
              disabled={frozen}
              checked={repliesOnly}
              onChange={(event) => toggleRepliesOnly(event.target.checked)}
            />
            {t("settings.apiTokens.access.repliesOnly")}
            <span style={hint}>{t("settings.apiTokens.repliesOnlyHint")}</span>
          </label>
        )}
        <RoomPicker
          scope={roomScope}
          onScope={setRoomScope}
          picked={pickedRooms}
          onPicked={setPickedRooms}
          rooms={memberRooms}
          testId="api-token-rooms"
          disabled={frozen}
        />
        {typeof mint === "object" ? (
          <>
            <div style={{ marginTop: 12 }}>
              <MintedSecretBox
                value={mint.token}
                label={t("settings.apiTokens.copyNow")}
                hint={t("settings.apiTokens.shownOnce")}
                blocked={t("settings.apiTokens.clipboardBlocked")}
              />
            </div>
            <button
              data-testid="api-token-new"
              {...newTokenStep.bind("new")}
              onClick={() => newTokenStep.confirm("new", newToken)}
              style={{
                ...dialogSaveBtn,
                marginTop: 12,
                ...(newTokenStep.armed === "new" ? armedConfirmLook : {}),
              }}
            >
              {t(
                newTokenStep.armed === "new"
                  ? "common.confirmQuestion"
                  : "settings.apiTokens.newToken",
              )}
            </button>
          </>
        ) : (
          <button
            data-testid="api-token-create"
            onClick={create}
            disabled={frozen || !name.trim()}
            style={{
              ...dialogSaveBtn,
              marginTop: 12,
            }}
          >
            {mint === "minting"
              ? t("settings.apiTokens.creating")
              : t("settings.apiTokens.create")}
          </button>
        )}
      </div>

      {error && (
        <p style={{ color: "var(--red-text)", fontSize: 12 }}>{error}</p>
      )}

      <div
        style={{ marginTop: 18 }}
        aria-busy={!loaded && heldCount > 0 ? true : undefined}
      >
        {!loaded ? (
          <HeldApiTokenCards count={heldCount} />
        ) : !tokens?.length ? (
          <p style={hint}>{t("settings.apiTokens.empty")}</p>
        ) : (
          <ApiTokenCards
            tokens={tokens}
            onRevoke={revoke}
            rooms={memberRooms}
          />
        )}
      </div>
    </div>
  );
}

export interface MemberRoom {
  id: string;
  name: string;
}

// The ordinary rooms the signed-in member can access (GET /api/me/rooms), for
// the room picker and to name a token's rooms, in the member's own room order.
// Empty until loaded or on error.
export function useMemberRooms(): MemberRoom[] {
  const [rooms, setRooms] = useState<MemberRoom[]>([]);
  useEffect(() => {
    let live = true;
    apiFetch<{ rooms: MemberRoom[] }>("GET", "/api/me/rooms")
      .then((res) => {
        if (live && Array.isArray(res.rooms)) setRooms(res.rooms);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const shown = useAppState().rooms;
  return useMemo(
    () =>
      applyRoomOrder(
        rooms,
        shown.map((r) => r.id),
      ),
    [rooms, shown],
  );
}

// The limits a mint sends: none for Full access on every room, else the
// areas (unless Full access), replies only while Agents is Read and write,
// and the picked rooms (in the picker's order).
function mintLimits(
  access: AccessChoice,
  areas: Areas,
  repliesOnly: boolean,
  roomScope: "all" | "some",
  picked: readonly string[],
  memberRooms: readonly MemberRoom[],
): { limits?: ApiTokenLimits } {
  const limits: ApiTokenLimits = {};
  if (access !== "full") limits.areas = areas;
  if (access !== "full" && repliesOnly && areas.agents === "write")
    limits.repliesOnly = true;
  if (roomScope === "some")
    limits.rooms = memberRooms
      .map((room) => room.id)
      .filter((id) => picked.includes(id));
  return Object.keys(limits).length ? { limits } : {};
}

// What a token card says about its rooms: every room, or the rooms it names.
// A room the viewer cannot name (closed, or out of reach) counts as "other".
export function roomsSummary(
  t: ReturnType<typeof useI18n>["t"],
  tn: ReturnType<typeof useI18n>["tn"],
  language: string,
  limits: ApiTokenLimits | undefined,
  rooms: readonly MemberRoom[],
): string {
  const ids = limits?.rooms;
  if (!ids) return t("settings.apiTokens.allRooms");
  if (ids.length === 0) return t("settings.apiTokens.noRooms");
  const names = rooms.filter((r) => ids.includes(r.id)).map((r) => r.name);
  const others = ids.length - names.length;
  if (others > 0) names.push(tn("settings.apiTokens.otherRooms", others));
  return new Intl.ListFormat(language, { type: "conjunction" }).format(names);
}

// What a token card says about its access: the preset name, or for custom
// each area with the level the token can use.
export function accessSummary(
  t: ReturnType<typeof useI18n>["t"],
  language: string,
  stored: ApiTokenLimits | undefined,
): string {
  const choice = accessOf(stored);
  if (choice !== "custom" || !stored) return t(ACCESS_LABEL[choice]);
  const limits = repliesOnlyLimits(stored);
  const areas = limits.areas;
  const granted = areas
    ? API_TOKEN_AREAS.filter((area) => areas[area]).map((area) =>
        t("settings.apiTokens.areaLevel", {
          area: t(AREA_LABEL[area]),
          level: t(LEVEL_LABEL[areas[area]!]),
        }),
      )
    : [t("settings.apiTokens.allAreas")];
  if (limits.repliesOnly) granted.push(t("settings.apiTokens.repliesOnlyItem"));
  return t("settings.apiTokens.customAccess", {
    areas: granted.length
      ? new Intl.ListFormat(language, { type: "conjunction" }).format(granted)
      : t("settings.apiTokens.noAreas"),
  });
}

// The token's id, which a member gives to an agent that writes to the token
// first. null, while the token list loads, holds the width of an id (16
// characters).
function TokenIdLine({ id }: { id: string | null }) {
  const { rich } = useI18n();
  return (
    <div style={{ ...hint, display: "flex", alignItems: "center", gap: 6 }}>
      <span>
        {rich("settings.apiTokens.idLine", {
          id: <Data>{id ?? "\u00a0".repeat(16)}</Data>,
        })}
      </span>
      <CopyButton getText={() => id ?? ""} size={22} disabled={id === null} />
    </div>
  );
}

// While the token list loads: `count` blank cards of the ApiTokenCards shape,
// the first saying Loading, with Copy and Revoke disabled; for 0, the one
// Loading line.
export function HeldApiTokenCards({ count }: { count: number }): ReactNode {
  const { t } = useI18n();
  if (count === 0) return <p style={hint}>{t("common.loading")}</p>;
  return Array.from({ length: count }, (_, i) => (
    <div key={i} style={{ ...cardStyle, marginBottom: 8 }}>
      <div
        style={{ display: "flex", justifyContent: "space-between", gap: 12 }}
      >
        <div>
          <strong style={{ fontSize: 13 }}>
            {i === 0 ? t("common.loading") : "\u00a0"}
          </strong>
          <TokenIdLine id={null} />
          <div style={hint}>{"\u00a0"}</div>
          <div style={hint}>{"\u00a0"}</div>
          <div style={hint}>{"\u00a0"}</div>
          <div style={hint}>{"\u00a0"}</div>
        </div>
        <button disabled style={{ ...dialogSaveBtn, alignSelf: "start" }}>
          {t("common.revoke")}
        </button>
      </div>
    </div>
  ));
}

// The tokens that no longer work, by the server's rule: a token works while
// expiresAt is later than now. One clock read for the whole list, outside the
// component, which stays pure.
function expiredIds(tokens: readonly ApiTokenWire[]): Set<string> {
  const now = Date.now();
  return new Set(
    tokens
      .filter((token) => token.expiresAt !== null && token.expiresAt <= now)
      .map((token) => token.id),
  );
}

// One card per token: name, id, prefix, expiry, last request, access and
// Revoke. The member's own pane and an owner's view of a member share it. An
// expired token carries an Expired pill and a muted name.
export function ApiTokenCards({
  tokens,
  onRevoke,
  rooms,
}: {
  tokens: ApiTokenWire[];
  onRevoke: (id: string) => void;
  // The viewer's rooms, to name a token's rooms.
  rooms: readonly MemberRoom[];
}) {
  const { t, tn, language } = useI18n();
  // A revoked token stops working at once, with no Undo: Revoke asks first.
  const revokeStep = useConfirmStep();
  const expired = expiredIds(tokens);
  return tokens.map((token) => (
    <div
      key={token.id}
      data-api-token={token.id}
      style={{ ...cardStyle, marginBottom: 8 }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <strong
            style={{
              fontSize: 13,
              overflowWrap: "anywhere",
              ...(expired.has(token.id)
                ? { color: "var(--text-muted)", marginRight: 8 }
                : {}),
            }}
          >
            {token.name}
          </strong>
          {expired.has(token.id) && (
            // The negative margin takes the pill's padding out of the line, so
            // the card is as tall as an active or a held one.
            <span style={{ display: "inline-block", margin: "-2px 0" }}>
              <Pill tone="red" data-token-expired="">
                {t("settings.apiTokens.expired")}
              </Pill>
            </span>
          )}
          <TokenIdLine id={token.id} />
          <div style={hint}>
            {token.tokenPrefix}… ·{" "}
            {token.expiresAt === null
              ? t("settings.apiTokens.neverExpires")
              : t(
                  expired.has(token.id)
                    ? "settings.apiTokens.expiredOn"
                    : "settings.apiTokens.expiresOn",
                  { date: formatDateTime(language, token.expiresAt, "date") },
                )}
          </div>
          <div style={hint}>
            {t("settings.apiTokens.lastRequest", {
              when: token.lastUsedAt
                ? t("settings.apiTokens.about", {
                    date: formatDateTime(
                      language,
                      token.lastUsedAt,
                      "dateTimeSeconds",
                    ),
                  })
                : t("settings.apiTokens.never"),
            })}
          </div>
          <div style={hint} data-token-access={accessOf(token.limits)}>
            {t("settings.apiTokens.accessLine", {
              access: accessSummary(t, language, token.limits),
            })}
          </div>
          <div
            style={hint}
            data-token-rooms={token.limits?.rooms ? "some" : "all"}
          >
            {t("settings.apiTokens.roomsLine", {
              rooms: roomsSummary(t, tn, language, token.limits, rooms),
            })}
          </div>
        </div>
        <button
          {...revokeStep.bind(token.id)}
          onClick={() => revokeStep.confirm(token.id, () => onRevoke(token.id))}
          style={{
            ...dialogSaveBtn,
            alignSelf: "start",
            ...(revokeStep.armed === token.id ? armedConfirmLook : {}),
          }}
        >
          {t(
            revokeStep.armed === token.id
              ? "common.confirmQuestion"
              : "common.revoke",
          )}
        </button>
      </div>
    </div>
  ));
}
