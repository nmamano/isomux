// The demo's server: it answers the client in the browser, with no network.
// Each area of ui/demo/ holds its data, its state and its routes.
import { recentMembersChatPins } from "../shared/members-chat.ts";
import {
  accountUsageOrder,
  accountUsageRowShape,
} from "../shared/account-usage.ts";
import {
  companySignInReady,
  waitingLineHasButton,
} from "../shared/company-sign-in.ts";
import type { ClientCommand } from "../shared/types.ts";
import { LOBBY_ROOM_ID } from "../shared/types.ts";
import { shimEmit } from "./ws.ts";
import { demoAccountUsageRows } from "./demo-account-usage.ts";
import { demoSecretsRoute } from "./demo-secrets.ts";
import { demoMcpServersRoute } from "./demo-mcp-servers.ts";
import type { ApiMethod } from "./api.ts";
import {
  companySignInLayoutOf,
  drawnProviderRow,
  enterpriseLayoutOf,
  getProviderLayout,
  setAccountUsageLayout,
  setCompanySignInLayout,
  setDiscordLayout,
  setTelegramLayout,
  setGmailLayout,
  setEnterpriseLayout,
  setExternalAccessLayout,
  setMemberUsageLayout,
  setMessagesLayout,
  setPagerLayout,
  setProviderLayout,
  setWhatsAppLayout,
} from "./device-settings.ts";
import { agentRoutes } from "./demo/agents.ts";
import { appRoutes } from "./demo/apps.ts";
import { askRoutes } from "./demo/asks.ts";
import {
  companySignInRoutes,
  demoCompanySettings,
  demoCompanyWaiting,
} from "./demo/company-sign-in.ts";
import { integrationRoutes } from "./demo/integrations.ts";
import { demoMessagesLayout, messageRoutes } from "./demo/messages.ts";
import { demoPagerSettingsOf, meRoutes } from "./demo/me.ts";
import { memberRoutes } from "./demo/members.ts";
import {
  demoEnterpriseView,
  demoFloors,
  demoOfficeAccess,
  demoOfficeSwitches,
  demoUpdateStatus,
  officeRoutes,
} from "./demo/office.ts";
import { demoProviderAccounts, providerRoutes } from "./demo/providers.ts";
import { demoDmSummaries, demoRoomChat, roomRoutes } from "./demo/rooms.ts";
import {
  setDemoStill,
  startFlightCycle,
  startGhostCycle,
} from "./demo/scenery.ts";
import {
  cronjobs,
  cronjobsPrompt,
  demoCronjobWire,
  scheduleRoutes,
} from "./demo/schedules.ts";
import { ensureSeeded } from "./demo/seed.ts";
import { skillRoutes } from "./demo/skills.ts";
import {
  DEMO_USERNAME,
  type DemoCall,
  NO_ROUTE,
  sessionContext,
  state,
  users,
} from "./demo/state.ts";
import { storageRoutes } from "./demo/storage.ts";
import { taskRoutes } from "./demo/tasks.ts";
import { demoSessionRead, seedLogs } from "./demo/transcripts.ts";
import { usageRoutes } from "./demo/usage.ts";
import { variableRoutes } from "./demo/variables.ts";
import { webhookRoutes } from "./demo/webhooks.ts";

export { DEMO_USERNAME, setEmbedMode } from "./demo/state.ts";
export { setDemoStill } from "./demo/scenery.ts";
export { DEMO_ROOM_NAMES, DEMO_ROOM_SKINS } from "./demo/rooms.ts";
export { setDemoFloors } from "./demo/office.ts";

export function seedDemoHeldLayouts(): void {
  setEnterpriseLayout(enterpriseLayoutOf(demoEnterpriseView));
  if (companySignInReady()) {
    // Its answers name the members.
    ensureSeeded();
    setCompanySignInLayout(
      companySignInLayoutOf(demoCompanySettings(), {
        people: demoCompanyWaiting().people.map(waitingLineHasButton),
        paused: [],
      }),
    );
  }
  setExternalAccessLayout({
    hosted: demoOfficeAccess.hosted,
    enabled: demoOfficeAccess.externalAccess,
  });
  const messages = demoMessagesLayout();
  setWhatsAppLayout({ linked: true, rows: messages.whatsapp });
  setDiscordLayout(messages.discord);
  setTelegramLayout(messages.telegram);
  setGmailLayout(messages.gmail);
  setMessagesLayout(messages.attention);
  setPagerLayout({
    webhook: !!demoPagerSettingsOf(DEMO_USERNAME).webhookUrlMasked,
  });
  // The demo answers no member usage status: with the cap on, every
  // provider's read fails and draws no line.
  setMemberUsageLayout({
    share:
      demoOfficeSwitches.memberUsageCap &&
      demoOfficeSwitches.memberUsageShare !== undefined,
    status: 0,
  });
  const accountRows = demoAccountUsageRows();
  const now = Date.now();
  setAccountUsageLayout(
    accountUsageOrder([], accountRows, now).map((id) =>
      accountUsageRowShape(
        accountRows.find((row) => row.id === id)!,
        now,
      )!,
    ),
  );
  const layout = getProviderLayout();
  for (const account of demoProviderAccounts()) {
    const row = drawnProviderRow(account);
    if (row) layout[account.scope][account.provider] = row;
  }
  setProviderLayout(layout);
}

// The landing's hero names the departments without the company.
const COMPANY = "AntiFeed ";
let shortRoomNames = false;
export function setHeroMode(): void {
  shortRoomNames = true;
  setDemoStill(true);
}
/** The ghosts start to walk. No envelopes: nothing turns up in the hero. */
export function startHero(): void {
  setDemoStill(false);
  startGhostCycle();
}
/** The ghosts stand where they are until the next startHero. */
export function stopHero(): void {
  setDemoStill(true);
}

const ROUTE_GROUPS: ((call: DemoCall) => unknown)[] = [
  agentRoutes,
  askRoutes,
  taskRoutes,
  usageRoutes,
  skillRoutes,
  providerRoutes,
  integrationRoutes,
  messageRoutes,
  variableRoutes,
  meRoutes,
  scheduleRoutes,
  webhookRoutes,
  appRoutes,
  storageRoutes,
  roomRoutes,
  officeRoutes,
  companySignInRoutes,
  memberRoutes,
];

// Demo counterpart to the server's REST executor. Registered via setApiShim() in
// demo-entry; apiFetch routes here instead of the network when the demo is live.
export async function demoApi(
  method: ApiMethod,
  path: string,
  body?: unknown,
): Promise<unknown> {
  ensureSeeded();
  // Split the query string off before matching: query/param routes (e.g.
  // the audit log reads carry filters) can't be matched by exact full-path.
  const pathname = path.split("?")[0];
  const route = `${method} ${pathname}`;
  const viewer = {
    userId: sessionContext?.userId ?? null,
    owner: sessionContext?.role === "owner",
  };
  const secretsRoute = demoSecretsRoute(
    method,
    pathname,
    body,
    (username) => users.get(username.toLowerCase())?.id ?? null,
    viewer,
  );
  if (secretsRoute) return secretsRoute.result;
  const mcpServersRoute = demoMcpServersRoute(
    method,
    pathname,
    body,
    (username) => users.get(username.toLowerCase())?.id ?? null,
    viewer,
  );
  if (mcpServersRoute) return mcpServersRoute.result;
  // At most one group knows a request, so their order does not matter.
  for (const routes of ROUTE_GROUPS) {
    const answer = routes({ method, path, pathname, route, body });
    if (answer !== NO_ROUTE) return answer;
  }
  throw new Error(`demoApi: unhandled route ${route}`);
}

export function handleCommand(cmd: ClientCommand) {
  switch (cmd.type) {
    case "open_log":
      // The demo replays every chat at connect; only a read of a past
      // session is answered here.
      if (cmd.sessionId !== undefined)
        demoSessionRead(cmd.agentId, cmd.requestId, cmd.sessionId);
      break;
    case "terminal_open":
    case "terminal_status_request":
    case "terminal_input":
    case "terminal_resize":
    case "terminal_close":
    case "terminal_restart":
      // Silent no-ops
      break;
  }
}

export function sendInitialState() {
  ensureSeeded();
  const s = state.getState();
  shimEmit({
    type: "full_state",
    agents: s.agents,
    recentCwds: s.recentCwds,
    office: s.office,
    rooms: shortRoomNames
      ? s.rooms.map((r) =>
          r.name.startsWith(COMPANY)
            ? { ...r, name: r.name.slice(COMPANY.length) }
            : r,
        )
      : s.rooms,
    // The demo doesn't simulate kill/revive - the chip row in the spawn
    // menu just stays empty.
    killedAgents: [],
    interactions: [],
    // The demo viewer has read every chat (GET /api/rooms/:roomId/chat).
    roomChats: Object.fromEntries(
      [
        LOBBY_ROOM_ID,
        ...s.rooms.filter((room) => room.type !== "lobby").map((r) => r.id),
      ].map((roomId) => {
        const chat = demoRoomChat(roomId);
        return [
          roomId,
          {
            readPointer: chat.at(-1)?.id ?? null,
            unread: 0,
            pins: recentMembersChatPins(chat).length,
          },
        ];
      }),
    ),
    memberDms: demoDmSummaries(),
    ...(demoFloors ? { floors: demoFloors } : {}),
  });
  shimEmit({ type: "tasks", tasks: s.tasks });
  shimEmit({
    type: "cronjobs_state",
    cronjobs: cronjobs.map(demoCronjobWire),
    cronjobsPrompt,
  });
  // DEMO ONLY (non-production): the demo has a single simulated user and no ACL
  // boundary, so it sends FULL records on the public users_list. The live
  // server sends UserPublicWire here plus the subject's full record via
  // user_self_updated; the UI merge core tolerates both (a full record is
  // assignable to the public wire and simply hydrates as a full view).
  shimEmit({ type: "users_list", users: [...users.values()] });
  if (sessionContext) {
    shimEmit({ type: "session_context", context: sessionContext });
  }
  shimEmit({ type: "update_status", ...demoUpdateStatus });
  seedLogs();
  // The same fence the real server sends after its replay burst, so the demo
  // exercises the transcript swap instead of leaning on the client's fallback.
  shimEmit({ type: "log_replay_complete" });
  // Start the ghost cycle AFTER users_list + session_context
  // so the first presence_list emission lands with the user record
  // already in the client store (otherwise the ghost render would
  // briefly miss the username/color denormalization). Idempotent -
  // re-calls after the first are no-ops.
  startGhostCycle();
  startFlightCycle();
}
