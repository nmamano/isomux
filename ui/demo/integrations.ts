// The demo's Integrations page: voice, browser, connections. The messaging
// apps are in messages.ts.
import browserExtensionManifest from "../../browser-extension/manifest.json";
import { CHROME_WEB_STORE_URL } from "../../shared/browser-extension-protocol.ts";
import type {
  MemberVoiceReq,
  OfficeVoiceReq,
} from "../../shared/contract-shapes.ts";
import {
  DEMO_VOICE_KEYS,
  demoMemberVoice,
  demoOfficeVoice,
  setDemoOfficeVoice,
  withDemoVoice,
} from "../demo-voice.ts";
import { shimEmit } from "../ws.ts";
import { demoMcpServerRows } from "../demo-mcp-servers.ts";
import { ApiError } from "../api.ts";
import { demoMemberSignedIn } from "./providers.ts";
import {
  DEMO_USERNAME,
  type DemoCall,
  NO_ROUTE,
  sessionContext,
  users,
} from "./state.ts";
import {
  demoEnvNotes,
  demoManagedEnv,
  demoManagedOfficeEnv,
} from "./variables.ts";

export function integrationRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    // The Computer Use tab: the demo has no paired computer.
    case "GET /api/me/computer":
      return { computers: [] };
    // The Voice tab: the demo has no voice key.
    case "GET /api/voice":
      return DEMO_VOICE_KEYS;
    case "GET /api/office/voice":
      return demoOfficeVoice();
    case "PATCH /api/office/voice":
      setDemoOfficeVoice(body as OfficeVoiceReq);
      return undefined;
    // "Changed for you": nobody changes the visitor's settings in the demo.
    case "GET /api/me/integration-changes":
      return { items: [] };
    // The integrations list: names only, office variables for owners only,
    // as the server builds it. The demo has no claude.ai connectors, so it
    // lists no sign-in or connector rows.
    case "GET /api/me/connections": {
      const selfId = sessionContext?.userId ?? null;
      const owner = sessionContext?.role === "owner";
      const names = (values: Record<string, string>) =>
        Object.keys(values).sort((a, b) => a.localeCompare(b));
      return {
        variables: [
          ...(owner
            ? names(demoManagedOfficeEnv).map((name) => ({
                scope: "office",
                name,
                note: demoEnvNotes.office?.[name] ?? null,
              }))
            : []),
          ...names((selfId && demoManagedEnv[selfId]) || {}).map((name) => ({
            scope: "personal",
            name,
            note: (selfId && demoEnvNotes[selfId]?.[name]) || null,
          })),
        ],
        signIns: [],
        claudeConnectors: [],
        mcpServers: demoMcpServerRows(selfId, owner),
        engineMcpServers: [],
      };
    }
    // OpenCode on the Model providers tab: no free limit met, and the key
    // from the demo variables, personal over office.
    case "GET /api/me/opencode": {
      const selfId = sessionContext?.userId ?? null;
      const key = "OPENCODE_API_KEY";
      return {
        freeLimitAt: null,
        keySource:
          selfId && demoManagedEnv[selfId]?.[key]
            ? "member_variable"
            : demoManagedOfficeEnv[key]
              ? "office_variable"
              : null,
      };
    }
    // The Browser Use tab: the demo has no paired browser.
    case "GET /api/me/browser":
      return {
        paired: false,
        online: false,
        member: { id: sessionContext?.userId ?? "", name: DEMO_USERNAME },
        version: browserExtensionManifest.version,
        browsers: [],
        ...(CHROME_WEB_STORE_URL ? { storeUrl: CHROME_WEB_STORE_URL } : {}),
      };
  }
  // memberVoice.* - a member's voice choices, which an owner sets too (task
  // 7a3b4114). They round-trip on the user record, as prefs.update does.
  const memberVoiceMatch = pathname.match(/^\/api\/users\/([^/]+)\/voice$/);
  if (memberVoiceMatch) {
    const key = decodeURIComponent(memberVoiceMatch[1]).toLowerCase();
    const existing = users.get(key);
    if (!existing) throw new ApiError(404, "not_found", "");
    if (method === "PATCH") {
      const b = (body ?? {}) as MemberVoiceReq;
      const updated = withDemoVoice(existing, b);
      users.set(key, updated);
      shimEmit({ type: "user_updated", user: updated });
      return undefined;
    }
    return demoMemberVoice(existing);
  }
  // memberConnections.list - an owner's read of a member's connections list,
  // sign-in accounts included (task b85f4051): the ones userEnv.names says
  // are signed in, with a made-up account.
  const memberConnectionsMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/connections$/,
  );
  if (memberConnectionsMatch && method === "GET") {
    if (sessionContext?.role !== "owner")
      throw new ApiError(403, "forbidden", "Forbidden");
    const uname = decodeURIComponent(memberConnectionsMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing)
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    return {
      variables: Object.keys(demoManagedEnv[existing.id] ?? {})
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({
          scope: "personal",
          name,
          note: demoEnvNotes[existing.id]?.[name] ?? null,
        })),
      signIns: demoMemberSignedIn(existing.name).map((engine) => ({
        scope: "personal",
        engine,
        account: `${existing.name.toLowerCase()}@example.com`,
      })),
      claudeConnectors: [],
      mcpServers: demoMcpServerRows(existing.id, false),
      engineMcpServers: [],
    };
  }
  return NO_ROUTE;
}
