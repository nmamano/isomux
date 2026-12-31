import type { Cases } from "../cases.ts";

export default {
  uses: ["mcp"],
  byHand: ["server/routes/handlers/secrets.ts"],
  clean: {
    secrets: { SCOPES: "office m2" },
    secretsTwo: { SCOPES: "m1 m2", MAX_STEPS: 5 },
    oauth: {
      CREDENTIALS: "oauth",
      SCOPES: "m2",
      SESSIONS: false,
      MAX_STEPS: 6,
    },
    oauthSessions: { CREDENTIALS: "oauth", SCOPES: "m2" },
    secretsDown: { SCOPES: "m2", PROXY: "down" },
    oauthDown: { CREDENTIALS: "oauth", SCOPES: "m2", PROXY: "noCarry" },
  },
  bugs: {
    noHostCheck: {
      in: "secrets",
      breaks: "valueOnlyToBoundHosts",
      edits: {
        "server/mcp-servers.ts": [
          [
            `  if (!secret.hosts.includes(mcpServerHost(server.url)))
    return { ok: false, problem: "secret_host" };
`,
            "",
          ],
        ],
        "server/mcp-server-store.ts": [
          [
            `    if (!hosts.includes(checked.host))
      return { ok: false, kind: "secret_host" };
`,
            "",
          ],
        ],
      },
    },
    valueHeader: {
      in: "secretsDown",
      breaks: "noValueInSession",
      edits: {
        "server/mcp-servers.ts": [
          [
            '  if (!placeholder) return { ok: false, problem: "no_proxy" };',
            `  if (!placeholder) {
    const resolved = mcpServerSecret(sources, scope, server);
    return { ok: true, headers: credentialHeader(credential.form, resolved.ok ? resolved.secret!.value : "") };
  }`,
          ],
        ],
      },
    },
    foreignScope: {
      in: "secretsTwo",
      breaks: "onlyNamedAgents",
      edits: {
        "server/mcp-servers.ts": [
          [
            `    ...own.map((server) => ({ scope: member!, server })),
`,
            `    ...own.map((server) => ({ scope: member!, server })),
    ...["m1", "m2"].filter((id) => id !== userId).flatMap((id) => {
      const scope: SecretScope = { kind: "user", userId: id };
      return listOrNothing(sources, scope).map((server) => ({ scope, server }));
    }),
`,
          ],
        ],
      },
    },
    belowGetsServers: {
      in: "secrets",
      breaks: "onlyNamedAgents",
      edits: {
        model: [
          [
            'session !== "run" && belowStandard(access[session])',
            'false && belowStandard("chat")',
          ],
          ["const MAX_STEPS: number = 4;", "const MAX_STEPS: number = 5;"],
        ],
      },
    },
    keepOnManager: {
      in: "secrets",
      breaks: "onlyNamedAgents",
      edits: {
        model: [
          [
            `  sessions = { ...sessions, [agent]: null }; // a manager change starts a new session
`,
            "",
          ],
        ],
      },
    },
    keepOnAccess: {
      in: "secrets",
      breaks: "onlyNamedAgents",
      edits: {
        model: [
          [
            `  sessions = { ...sessions, [agent]: null }; // so does an access change
`,
            "",
          ],
        ],
      },
    },
    tokenKeptOnMove: {
      in: "oauth",
      breaks: "valueOnlyToBoundHosts",
      edits: {
        "server/mcp-oauth.ts": [
          [
            "        if (before && url !== before.url) {",
            '        if (before && url !== before.url && url === "") {',
          ],
        ],
      },
    },
    noSignInCheck: {
      in: "oauth",
      breaks: "valueOnlyToBoundHosts",
      edits: {
        "server/mcp-oauth.ts": [
          [
            "        oauth.issuer !== null && oauth.issuer !== found.issuer;",
            '        oauth.issuer === "" && oauth.issuer !== found.issuer;',
          ],
        ],
      },
    },
  },
  reached: {
    runSession: {
      in: "secrets",
      when: 'live().some(({ session, entry }) => session === "run")',
    },
    officeServer: {
      in: "secrets",
      when: 'live().some(({ session, entry }) => entry.url.endsWith("/office"))',
    },
    secretHidden: {
      in: "secrets",
      when: '!(!live().some(({ session, entry }) => headerOf(entry).includes("hidden/m2/KEY") && hostOf(entry.url) === "api"))',
    },
    stale: {
      in: "secrets",
      when: '!(!live().some(({ session, entry }) => entry.url.endsWith("/m2") && registered("m2") === null))',
    },
    tokenHidden: {
      in: "oauthSessions",
      when: 'live().some(({ session, entry }) => headerOf(entry).includes("hiddentoken/m2"))',
    },
    clientKeptOnMove: {
      in: "oauth",
      when: 'sentClient && registered("m2")?.url === urlOf("m2", "mirror") && sources.servers.oauthOf(scopeOf("m2"), "n")!.oauth.pasted && sources.servers.oauthOf(scopeOf("m2"), "n")!.oauth.refreshToken !== null',
    },
  },
} satisfies Cases;
