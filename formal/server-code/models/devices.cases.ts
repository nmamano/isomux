import type { Cases } from "../cases.ts";

export default {
  clean: {
    pair: { MAX_STEPS: 5, MAX_DEVICES: 1 },
    delete: { MAX_CODES: 2, MAX_DEVICES: 1 },
    expire: { MAX_STEPS: 4, MAX_CODES: 2, MAX_DEVICES: 1, EXPIRE: true },
  },
  bugs: {
    redeemKeepsCode: {
      in: "delete",
      breaks: "codeSingleUse",
      edits: {
        "server/device-pairing.ts": [
          [
            `    this.codes.delete(hash);
    return { member: entry.member, meta: entry.meta };`,
            "    return { member: entry.member, meta: entry.meta };",
          ],
        ],
        model: [
          ["const MAX_DEVICES: number = 1;", "const MAX_DEVICES: number = 2;"],
        ],
      },
    },
    issueKeepsOlder: {
      in: "pair",
      breaks: "replacedCodeDead",
      edits: {
        "server/device-pairing.ts": [
          [
            "      if (entry.member === member || entry.expiresAt <= this.now())",
            "      if (entry.expiresAt <= this.now())",
          ],
        ],
      },
    },
    deleteKeepsCodes: {
      in: "delete",
      breaks: "deletedCodesDead",
      edits: {
        "server/device-pairing.ts": [
          [
            "      if (entry.member === member) this.codes.delete(hash);",
            '      if (entry.member === "") this.codes.delete(hash);',
          ],
        ],
      },
    },
    deleteKeepsCreds: {
      in: "delete",
      breaks: "deletedDevicesDead",
      edits: {
        "server/computer-store.ts": [
          [
            `    if (this.records[member]) this.write(member, []);
`,
            "",
          ],
        ],
      },
    },
    redeemBindsOther: {
      in: "pair",
      breaks: "pairingBindsMinter",
      edits: {
        "server/computer-store.ts": [
          [
            "    const member = redeemed.member;",
            '    const member = redeemed.member === "max" ? "olga" : "max";',
          ],
        ],
      },
    },
    agentMintsAny: {
      in: "pair",
      breaks: "agentMintsForManager",
      edits: {
        model: [
          [
            `    const member = agentManager;
    if (asked !== member || !live[member]) return false;`,
            `    const member = asked;
    if (!live[member]) return false;`,
          ],
        ],
      },
    },
  },
  reached: {
    paired: {
      in: "pair",
      when: "devices.some((device) => holderOf(device) === device.of)",
    },
    bothKinds: {
      in: "pair",
      when: "codes.length === 2 && codes[0].kind !== codes[1].kind && spent.includes(codes[0].code)",
    },
    restored: { in: "delete", when: "live.max && dead.length > 0" },
    pairedAgain: {
      in: "delete",
      when: "dead.length > 0 && devices.some((device) => !dead.includes(device.credential) && holderOf(device) !== undefined && dead.includes(codes[0].code))",
    },
    unpaired: {
      in: "pair",
      when: "devices.length === 1 && holderOf(devices[0]) === undefined && live.olga && live.max",
    },
  },
} satisfies Cases;
