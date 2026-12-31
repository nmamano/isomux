import type { Cases } from "../cases.ts";

export default {
  uses: ["proxy"],
  byHand: ["server/member-hosts.ts"],
  clean: {
    plain: { SLOTS: "sM" },
    exchange: { SLOTS: "sX", BUDGET: 1 },
    scrub: { BUDGET: 1, REFLECT_VOUCHED: "raw", REFLECT_OTHER: "raw" },
    split: { SLOTS: "sM s1", BUDGET: 1, SPLIT: true },
  },
  bugs: {
    formSwitch: {
      in: "plain",
      breaks: "noValueToAttacker",
      edits: {
        "server/secret-store.ts": [
          [
            "if (!options.changeForm && !sameForm(nextForm, secret.form))",
            'if (!options.changeForm && name === "" && !sameForm(nextForm, secret.form))',
          ],
        ],
      },
    },
    agentChangesExchange: {
      in: "exchange",
      breaks: "valueOnlyToBoundHosts",
      edits: {
        "server/secret-store.ts": [
          [
            "if (!options.changeExchange && !sameExchange(exchange, secret.exchange))",
            'if (!options.changeExchange && name === "" && !sameExchange(exchange, secret.exchange))',
          ],
        ],
      },
    },
    agentAddsApps: {
      in: "plain",
      breaks: "appOnlyGranted",
      edits: {
        "server/secret-store.ts": [
          [
            `        !options.addApps &&
`,
            `        !options.addApps && name === "" &&
`,
          ],
        ],
      },
    },
    noHostCheck: {
      in: "scrub",
      breaks: "valueOnlyToBoundHosts",
      edits: {
        "server/secret-proxy/proxy.ts": [
          [
            `    if (!secret.hosts.includes(host)) return { kind: "forbidden", secret };
    if (!inject) return null;`,
            "    if (!inject) return null;",
          ],
        ],
      },
    },
    noScrub: {
      in: "scrub",
      breaks: "noValueToAttacker",
      edits: {
        "server/secret-proxy/scrub.ts": [
          [
            "return patterns.length ? replaceAll(text, patterns).text : text;",
            "return text;",
          ],
        ],
      },
    },
    hex: {
      in: "scrub",
      breaks: "noValueToAttacker",
      edits: {
        model: [
          [
            'const REFLECT_VOUCHED: string = "raw";',
            'const REFLECT_VOUCHED: string = "hex";',
          ],
        ],
      },
    },
    noTieWait: {
      in: "split",
      breaks: "noForeignUse",
      edits: {
        model: [
          [
            `  if (member && !state.memberUids.has(2)) return;
`,
            "",
          ],
        ],
      },
    },
  },
  reached: {
    valueReachesApi: { in: "plain", when: "seen.valueAtApi" },
    tokenReachesApi: { in: "exchange", when: "seen.tokenAtApi" },
    splitConnection: { in: "split", when: "seen.memberSet" },
    appGranted: { in: "plain", when: "rights.sM.app" },
    refused: { in: "exchange", when: "seen.refused" },
  },
} satisfies Cases;
