// The GitHub issues tab of Integrations (task 7ac5ba2e; the link itself is
// task 7fc83592), for office owners only. A Room select picks the room, and
// the form below it saves that room's link on its own (it is not part of the
// room's PATCH). The select names each room's linked repo, so the tab also
// reads as the list of links. The token is picked from the office secrets
// the sync will send to GitHub (task edcc3e34). While the reads are out, the
// card holds the form this device last opened on (task eeec205a).

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useEveryRoom } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { getGithubLayout, setGithubLayout } from "../device-settings.ts";
import { onConnectionsChanged } from "../connections-events.ts";
import { noTranslate } from "../no-translate.ts";
import {
  dialogCancelBtn,
  dialogHint,
  dialogInput,
  dialogLabel,
  dialogSaveBtn,
  armedConfirmLook,
} from "../components/dialog-styles.ts";
import {
  Btn,
  Placeholder,
  card,
  hintText,
  hintWithBtn,
  input,
} from "./kit.tsx";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  ordinaryRooms,
  type GithubLinkStatus,
  type GithubLinkWire,
} from "../../shared/types.ts";
import type { SecretListRes } from "../../shared/contract-shapes.ts";
import {
  DEFAULT_GITHUB_SYNC_SECRET,
  GITHUB_HOST,
} from "../../shared/github-sync.ts";

// The secret a new link starts on: the default name, else the only choice.
function defaultSecret(usable: string[]): string {
  if (usable.includes(DEFAULT_GITHUB_SYNC_SECRET))
    return DEFAULT_GITHUB_SYNC_SECRET;
  return usable.length === 1 ? usable[0] : "";
}

// The missing secret's line has a button to the Secrets tab.
const MISSING = "paused:missing";
const STATUS_TEXT: Record<string, PlainMessageKey> = {
  pending: "integrations.github.status.pending",
  ok: "integrations.github.status.ok",
  [MISSING]: "integrations.github.status.missing",
  "paused:host": "integrations.github.status.host",
  "paused:refused": "integrations.github.status.refused",
  "paused:no_access": "integrations.github.status.noAccess",
  waiting: "integrations.github.status.waiting",
  error: "integrations.github.status.error",
};

function statusKey(status: GithubLinkStatus): PlainMessageKey {
  return (
    STATUS_TEXT[`${status.kind}:${status.reason}`] ??
    STATUS_TEXT[status.kind] ??
    STATUS_TEXT.error
  );
}

// A line that can end in a small button. It has the button's height without
// one too, so the status that loads moves nothing below it.
const hintLine: React.CSSProperties = {
  ...dialogHint,
  ...hintWithBtn,
  minHeight: 22,
};

// What a held card's form shows for a linked room: no repo, labels or secret
// it does not know yet.
const HELD_LINK: GithubLinkWire = {
  id: "held",
  roomId: "held",
  repo: "",
  labels: [],
  collaboratorsOnly: false,
  secretName: "",
  createdByUserId: "",
  createdAt: 0,
  status: { kind: "ok" },
};

// The names of the office secrets the sync may send to GitHub; null until
// the list answered, and nothing is read while `waiting`. A failed load offers
// none. Also the ask card's (task e3d1bc63).
export function useGithubSecrets(waiting = false): string[] | null {
  const [usable, setUsable] = useState<string[] | null>(null);
  useEffect(() => {
    if (waiting) return;
    let alive = true;
    // Only the newest load may set the list: an older answer can come last.
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      return apiFetch<SecretListRes>("GET", "/api/office/secrets")
        .then((result) =>
          result.secrets
            .filter((secret) => secret.hosts.includes(GITHUB_HOST))
            .map((secret) => secret.name),
        )
        .catch(() => [])
        .then((names) => {
          if (alive && mine === latest) setUsable(names);
        });
    };
    void load();
    // A secret added or removed on the Secrets tab changes the choices.
    const stop = onConnectionsChanged(() => void load());
    return () => {
      alive = false;
      stop();
    };
  }, [waiting]);
  return usable;
}

// onSecrets switches the page to the Secrets tab. `waiting`: the role or the
// rooms are still to come, so the card reads nothing and draws its held form.
export function GithubSection({
  onSecrets,
  waiting = false,
}: {
  onSecrets: () => void;
  waiting?: boolean;
}) {
  const { t } = useI18n();
  const choices = ordinaryRooms(useEveryRoom());
  const shownIds = choices.map((room) => room.id).join(",");
  // The set of rooms, whatever their order: a reorder reads no link again.
  const ids = choices
    .map((room) => room.id)
    .sort()
    .join(",");
  const shownIdsRef = useRef(shownIds);
  useEffect(() => {
    shownIdsRef.current = shownIds;
  }, [shownIds]);
  // The saved link of each room, by room id; null until every room answered.
  const [links, setLinks] = useState<Record<string, GithubLinkWire> | null>(
    null,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const usable = useGithubSecrets(waiting);
  const [held] = useState(getGithubLayout);

  // The next load opens on a linked room when there is one (below), so that
  // is the form it holds. Each answer, each save or unlink, and each change
  // to the secrets.
  useEffect(() => {
    if (links && usable)
      setGithubLayout({
        linked: Object.keys(links).length > 0,
        secret: usable.length > 0,
      });
  }, [links, usable]);

  useEffect(() => {
    if (waiting) return;
    let cancelled = false;
    const roomIds = ids ? ids.split(",") : [];
    void Promise.all(
      roomIds.map((roomId) =>
        apiFetch<{ link: GithubLinkWire | null }>(
          "GET",
          `/api/rooms/${roomId}/github-link`,
        )
          .then((r) => r.link)
          .catch(() => null),
      ),
    ).then((found) => {
      if (cancelled) return;
      const next: Record<string, GithubLinkWire> = {};
      for (const link of found) if (link) next[link.roomId] = link;
      setLinks(next);
      // Open on the first linked room of the menu, else its first room.
      const shown = shownIdsRef.current.split(",").filter(Boolean);
      setPicked(
        (prev) =>
          prev ?? shown.find((roomId) => next[roomId]) ?? shown[0] ?? null,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [ids, waiting]);

  if (choices.length === 0 && !waiting)
    return (
      <section style={card}>
        <p data-github-link-empty style={{ ...hintText, margin: 0 }}>
          {t("integrations.github.empty")}
        </p>
      </section>
    );
  // The room select and its form. A held card (`waiting`) draws them from
  // placeholders: room names without repos, and no room when it does not
  // know which one opens ("").
  const body = (
    roomId: string,
    shown: Record<string, GithubLinkWire>,
    saved: GithubLinkWire | null,
    names: string[],
    waiting = false,
  ) => (
    <>
      <label style={dialogLabel}>{t("integrations.github.room")}</label>
      <select
        data-github-link-room
        value={roomId}
        onChange={(e) => setPicked(e.target.value)}
        style={input}
      >
        {roomId === "" && <option value="" />}
        {choices.map((room) => (
          <option key={room.id} value={room.id}>
            {shown[room.id]
              ? `${room.name} · ${shown[room.id].repo}`
              : room.name}
          </option>
        ))}
      </select>
      <RoomGithubLink
        key={roomId}
        roomId={roomId}
        saved={saved}
        usable={names}
        waiting={waiting}
        onSecrets={onSecrets}
        onSaved={(link) =>
          setLinks((prev) => {
            const next = { ...prev };
            if (link) next[roomId] = link;
            else delete next[roomId];
            return next;
          })
        }
      />
    </>
  );

  if (!links || !picked || !usable) {
    // The room the live form opens on (above), as far as it is known: a
    // remembered link opens on a linked room, but not which one.
    const opens = held.linked ? "" : (choices[0]?.id ?? "");
    return (
      <section data-integrations-card="github" style={card}>
        <Reserved dim>
          {body(
            opens,
            {},
            held.linked ? HELD_LINK : null,
            held.secret ? [DEFAULT_GITHUB_SYNC_SECRET] : [],
            true,
          )}
        </Reserved>
      </section>
    );
  }
  const roomId = choices.some((room) => room.id === picked)
    ? picked
    : choices[0].id;
  return (
    <section data-integrations-card="github" style={card}>
      {body(roomId, links, links[roomId] ?? null, usable)}
    </section>
  );
}

// One room's link: the saved link and its status, Save and Unlink.
// `waiting`: a held form, with no secret picked and a bar for the status.
// Also the form of a GitHub link step ask (task e3d1bc63).
export function RoomGithubLink({
  roomId,
  saved,
  usable,
  waiting,
  onSecrets,
  onSaved,
}: {
  roomId: string;
  saved: GithubLinkWire | null;
  usable: string[];
  waiting: boolean;
  onSecrets: () => void;
  onSaved: (link: GithubLinkWire | null) => void;
}) {
  const { t } = useI18n();
  // Keyed by room: a new room starts a new form from its saved link.
  const [link, setLink] = useState(saved);
  const [repo, setRepo] = useState(saved?.repo ?? "");
  const [labels, setLabels] = useState(saved ? saved.labels.join(", ") : "");
  const [collaboratorsOnly, setCollaboratorsOnly] = useState(
    saved?.collaboratorsOnly ?? false,
  );
  // "" until the member picks a secret, for a new link.
  const [pickedSecret, setPickedSecret] = useState(saved?.secretName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Unlink drops the link settings, with no Undo: it asks first.
  const unlinkStep = useConfirmStep();

  function show(next: GithubLinkWire | null) {
    setLink(next);
    setRepo(next?.repo ?? "");
    setLabels(next ? next.labels.join(", ") : "");
    setCollaboratorsOnly(next?.collaboratorsOnly ?? false);
    setPickedSecret(next?.secretName ?? "");
  }

  // The choices keep the saved and the picked secret even when the office
  // no longer offers them, so the select always shows what Save sends.
  const secretName = waiting ? "" : pickedSecret || defaultSecret(usable);
  const choices = [...usable];
  for (const name of [link?.secretName, secretName])
    if (name && !choices.includes(name)) choices.push(name);
  const ready = repo.trim() !== "" && secretName !== "";

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("common.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      const result = await apiFetch<{ link: GithubLinkWire }>(
        "PUT",
        `/api/rooms/${roomId}/github-link`,
        {
          repo: repo.trim(),
          labels: labels
            .split(",")
            .map((label) => label.trim())
            .filter(Boolean),
          collaboratorsOnly,
          secretName,
        },
      );
      show(result.link);
      onSaved(result.link);
    });

  const unlink = () =>
    run(async () => {
      await apiFetch<void>("DELETE", `/api/rooms/${roomId}/github-link`);
      show(null);
      onSaved(null);
    });

  const label: React.CSSProperties = { ...dialogLabel, marginTop: 14 };
  const openSecrets = (
    <Btn small onClick={onSecrets} data-go-secrets>
      {t("integrations.github.openSecrets")}
    </Btn>
  );
  return (
    <div data-github-link>
      <label style={label}>{t("integrations.github.repo")}</label>
      <input
        {...noTranslate()}
        data-github-link-repo
        value={repo}
        onChange={(e) => setRepo(e.target.value)}
        placeholder="owner/repo"
        style={dialogInput}
      />
      <label style={label}>{t("integrations.github.labels")}</label>
      <input
        {...noTranslate()}
        data-github-link-labels
        value={labels}
        onChange={(e) => setLabels(e.target.value)}
        style={dialogInput}
      />
      <p style={{ ...dialogHint, marginTop: 4 }}>
        {t("integrations.github.labelsHint")}
      </p>
      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          fontSize: 12,
          color: "var(--text-primary)",
          marginTop: 10,
        }}
      >
        <input
          type="checkbox"
          data-github-link-collaborators
          checked={collaboratorsOnly}
          onChange={() => setCollaboratorsOnly(!collaboratorsOnly)}
        />
        {t("integrations.github.collaboratorsOnly")}
      </label>
      <label style={label}>{t("integrations.github.secret")}</label>
      {choices.length > 0 ? (
        <>
          <select
            {...noTranslate()}
            data-github-link-secret
            value={secretName}
            onChange={(e) => setPickedSecret(e.target.value)}
            style={dialogInput}
          >
            <option value="" disabled hidden>
              {!waiting && t("integrations.github.pickSecret")}
            </option>
            {choices.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <p style={{ ...dialogHint, marginTop: 4 }}>
            {t("integrations.github.secretHint")}
          </p>
        </>
      ) : (
        <p data-github-link-no-secret style={{ ...hintLine, marginTop: 4 }}>
          {t("integrations.github.noSecret")}
          {openSecrets}
        </p>
      )}
      {link && waiting && (
        <p data-github-link-status style={{ ...hintLine, marginTop: 10 }}>
          <Placeholder width="8em" />
        </p>
      )}
      {link && !waiting && (
        <p
          data-github-link-status
          data-kind={link.status.kind}
          style={{ ...hintLine, marginTop: 10 }}
        >
          {t(statusKey(link.status))}
          {`${link.status.kind}:${link.status.reason}` === MISSING &&
            openSecrets}
        </p>
      )}
      {error && (
        <p
          style={{ fontSize: 10, color: "var(--red-text)", margin: "6px 0 0" }}
        >
          {error}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button
          data-github-link-save
          onClick={() => void save()}
          disabled={busy || !ready}
          style={{
            ...dialogSaveBtn,
          }}
        >
          {t(link ? "integrations.github.update" : "integrations.github.link")}
        </button>
        {link && (
          <button
            data-github-link-unlink
            {...unlinkStep.bind("unlink")}
            onClick={() => unlinkStep.confirm("unlink", () => void unlink())}
            disabled={busy}
            style={{
              ...dialogCancelBtn,
              ...(unlinkStep.armed ? armedConfirmLook : {}),
            }}
          >
            {t(
              unlinkStep.armed
                ? "common.confirmQuestion"
                : "integrations.github.unlink",
            )}
          </button>
        )}
      </div>
    </div>
  );
}
