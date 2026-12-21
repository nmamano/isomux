import { describe, expect, it } from "bun:test";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CLOUD_MODEL_DEFAULTS,
  FAMILY_TO_MODEL,
} from "../../shared/types.ts";
import {
  claudeFamilyModels,
  limitedClaudeFamilies,
  withCloudModelDefaults,
} from "./claude-install-check.ts";
import { CLAUDE_NATIVE_BIN } from "../engine-binaries.ts";

// The ids in `ids` that do not occur in the file at `path`. The CLI binary is
// hundreds of MB, so this reads it in chunks and stops at the first match of
// the last id instead of scanning the whole file. Each chunk keeps the tail of
// the one before it, so an id that spans two chunks is still found.
function idsMissingFrom(
  path: string,
  ids: string[],
  chunkBytes = 8 << 20,
): string[] {
  const missing = new Set(ids);
  const carryMax = Math.max(0, ...ids.map((id) => Buffer.byteLength(id) - 1));
  const buf = Buffer.alloc(carryMax + chunkBytes);
  const fd = openSync(path, "r");
  try {
    let pos = 0;
    let carry = 0;
    while (missing.size > 0) {
      const n = readSync(fd, buf, carry, chunkBytes, pos);
      if (n === 0) break;
      pos += n;
      const view = buf.subarray(0, carry + n);
      for (const id of missing) if (view.includes(id)) missing.delete(id);
      carry = Math.min(carryMax, view.length);
      view.copy(buf, 0, view.length - carry);
    }
  } finally {
    closeSync(fd);
  }
  return [...missing];
}

describe("Claude cloud defaults", () => {
  // A geo the cloud does not serve the picker model in yet keeps an older
  // model of the same family; the US profile and Vertex carry the picker
  // model, so a repoint without its row still fails here.
  it("keeps each cloud row aligned with the picker model", () => {
    for (const [family, row] of Object.entries(CLAUDE_CLOUD_MODEL_DEFAULTS)) {
      const model = FAMILY_TO_MODEL[family as keyof typeof FAMILY_TO_MODEL];
      expect(model).toBe(row.vertex);
      expect(row.bedrock.us).toContain(model);
      for (const id of Object.values(row.bedrock))
        expect(id).toContain(`.anthropic.claude-${family}-`);
      // The picker model itself is never a limited one.
      expect(model).toContain(row.effortModel);
    }
  });

  // A family repoint needs a CLI that knows the new id: an unknown id runs
  // with the 200k fallback window, and cloud aliases still resolve to the
  // old model (internal-docs/model-discovery-design.md).
  it("repoints only to ids the bundled CLI knows", () => {
    const ids = [...new Set(Object.values(FAMILY_TO_MODEL))];
    expect(idsMissingFrom(CLAUDE_NATIVE_BIN, ids)).toEqual([]);
  });

  // The case above is green for a helper that always returns [], so this one
  // proves the helper can report a miss and finds an id across chunk ends.
  it("reports only the ids a chunked scan cannot find", () => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-ids-missing-"));
    try {
      const path = join(dir, "bin");
      // With 8-byte chunks, the 16-byte id spans three chunks and its last
      // byte is the first byte of a chunk, so a carry one byte short misses it.
      const long = "0123456789abcdef";
      writeFileSync(path, `x${long}yyyyyyyshortzzzzzzzz`);
      expect(idsMissingFrom(path, ["short", long, "absent"], 8)).toEqual([
        "absent",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The pins per region, and the model a family runs where it has none: the
  // id the opus alias sends unpinned in offline captures of Claude Code
  // 2.1.354 (us-gov-west-1: us-gov.…opus-5-6, sa-east-1: global.…opus-5-6),
  // and the 4.5 default of the sonnet and haiku aliases. The label
  // (claudeFamilyModels) and the limits read the same model.
  const opusApac = "apac.anthropic.claude-opus-5-5";
  for (const [region, opus, sonnet, haiku] of [
    [
      "us-west-2",
      "us.anthropic.claude-opus-5-6",
      "us.anthropic.claude-sonnet-5-6",
      "us.anthropic.claude-haiku-5-5",
    ],
    [
      "ca-central-1",
      "us.anthropic.claude-opus-5-6",
      "us.anthropic.claude-sonnet-5-6",
      "us.anthropic.claude-haiku-5-5",
    ],
    [
      "eu-west-1",
      "eu.anthropic.claude-opus-5-5",
      "eu.anthropic.claude-sonnet-5-5",
      "eu.anthropic.claude-haiku-5-5",
    ],
    [
      "ap-southeast-2",
      opusApac,
      "au.anthropic.claude-sonnet-5-5",
      "au.anthropic.claude-haiku-5-5",
    ],
    ["ap-northeast-1", opusApac, undefined, "jp.anthropic.claude-haiku-5-5"],
    ["ap-south-1", opusApac, "in.anthropic.claude-sonnet-5-6", undefined],
    ["ap-southeast-1", opusApac, undefined, undefined],
    ["ap-northeast-2", opusApac, undefined, undefined],
    ["sa-east-1", undefined, undefined, undefined],
    ["us-gov-west-1", undefined, undefined, undefined],
    ["unlisted", undefined, undefined, undefined],
    [undefined, undefined, undefined, undefined],
  ] as const) {
    it(`resolves Bedrock defaults and metadata for ${region ?? "no region"}`, () => {
      const env = { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: region };
      const resolved = withCloudModelDefaults(env);
      expect(resolved.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(opus);
      expect(resolved.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(sonnet);
      expect(resolved.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(haiku);
      expect(resolved.ANTHROPIC_DEFAULT_FABLE_MODEL).toBeUndefined();
      // Unpinned, opus runs the picker model; sonnet and haiku run 4.5.
      expect(claudeFamilyModels(env)).toEqual({
        ...(opus ? { opus } : {}),
        sonnet: sonnet ?? "claude-sonnet-4-5",
        haiku: haiku ?? "claude-haiku-4-5",
      });
      expect(limitedClaudeFamilies(env)).toEqual([
        ...(sonnet ? [] : ["sonnet"]),
        ...(haiku ? [] : ["haiku"]),
      ]);
      expect(resolved.AWS_REGION).toBe(region);
      expect(env).toEqual({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: region });
    });
  }

  it("honors AWS_DEFAULT_REGION and AWS_REGION precedence", () => {
    for (const [primary, fallback, geo] of [
      [undefined, "eu-west-1", "eu"],
      ["us-east-1", "eu-west-1", "us"],
      ["  ", " eu-west-1 ", undefined],
      ["invalid_region", "eu-west-1", "eu"],
      [" eu-west-1 ", undefined, undefined],
      ["unlisted", "eu-west-1", undefined],
    ]) {
      const env = {
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_REGION: primary,
        AWS_DEFAULT_REGION: fallback,
      };
      expect(withCloudModelDefaults(env).ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
        geo
          ? `${geo}.anthropic.claude-sonnet-${geo === "us" ? "5-6" : "5-5"}`
          : undefined,
      );
    }
  });

  it("preserves an office's explicit Bedrock profile prefix", () => {
    for (const prefix of ["global", "eu", "custom"]) {
      const env = {
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_REGION: "us-east-1",
        ANTHROPIC_BEDROCK_REGION_PREFIX: prefix,
      };
      expect(withCloudModelDefaults(env)).toBe(env);
      // Unpinned opus runs the picker model: neither limited nor relabelled.
      expect(limitedClaudeFamilies(env)).toEqual(["sonnet", "haiku"]);
      expect(claudeFamilyModels(env)).toEqual({
        sonnet: "claude-sonnet-4-5",
        haiku: "claude-haiku-4-5",
      });
    }
  });

  it("does not inject a Haiku profile across the background model's geography", () => {
    for (const [region, covered] of [
      ["us-west-2", true],
      ["eu-west-1", false],
      ["unknown", false],
      [" eu-west-1 ", true],
      ["invalid_region", true],
      ["  ", true],
    ] as const) {
      const env = {
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_REGION: "us-east-1",
        ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION: region,
      };
      const resolved = withCloudModelDefaults(env);
      expect(resolved.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
        "us.anthropic.claude-sonnet-5-6",
      );
      expect(resolved.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(
        "us.anthropic.claude-opus-5-6",
      );
      expect(resolved.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
        covered ? "us.anthropic.claude-haiku-5-5" : undefined,
      );
      expect(resolved.ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION).toBe(region);
      expect(limitedClaudeFamilies(env)).toEqual(covered ? [] : ["haiku"]);
    }
  });

  for (const region of ["global", "us", "eu", "us-east5", undefined]) {
    it(`gates Vertex defaults on ${region ?? "no region"}`, () => {
      const env = { CLAUDE_CODE_USE_VERTEX: " on ", CLOUD_ML_REGION: region };
      const resolved = withCloudModelDefaults(env);
      const covered = ["global", "us", "eu"].includes(region ?? "");
      expect(resolved.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(
        covered ? "claude-opus-5-6" : undefined,
      );
      expect(resolved.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
        covered ? "claude-sonnet-5-6" : undefined,
      );
      expect(resolved.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
        covered ? "claude-haiku-5-5" : undefined,
      );
      // Unpinned on any Vertex region, the opus and sonnet aliases send the
      // picker models (Claude Code 2.1.354); the haiku alias sends 4.5.
      expect(limitedClaudeFamilies(env)).toEqual(covered ? [] : ["haiku"]);
      expect(claudeFamilyModels(env)).toEqual(
        covered ? {} : { haiku: "claude-haiku-4-5" },
      );
      expect(resolved.CLOUD_ML_REGION).toBe(region);
    });
  }

  it("uses each Vertex model region override without changing region variables", () => {
    for (const [base, override, covered] of [
      ["us-east5", "global", true],
      ["global", "us-east5", false],
    ] as const) {
      const env = {
        CLAUDE_CODE_USE_VERTEX: "1",
        CLOUD_ML_REGION: base,
        VERTEX_REGION_CLAUDE_5_6_OPUS: override,
        VERTEX_REGION_CLAUDE_5_6_SONNET: override,
        VERTEX_REGION_CLAUDE_HAIKU_5_5: override,
      };
      const resolved = withCloudModelDefaults(env);
      expect(resolved).toMatchObject(env);
      expect(resolved.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(
        covered ? "claude-opus-5-6" : undefined,
      );
      expect(resolved.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
        covered ? "claude-sonnet-5-6" : undefined,
      );
      expect(resolved.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
        covered ? "claude-haiku-5-5" : undefined,
      );
    }
  });

  it("keeps Vertex region overrides independent between families", () => {
    const env = {
      CLAUDE_CODE_USE_VERTEX: "1",
      CLOUD_ML_REGION: "us-east5",
      VERTEX_REGION_CLAUDE_5_6_SONNET: "global",
      VERTEX_REGION_CLAUDE_HAIKU_5_5: "us-east5",
    };
    const resolved = withCloudModelDefaults(env);
    expect(resolved.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
    expect(resolved.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("claude-sonnet-5-6");
    expect(resolved.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(limitedClaudeFamilies(env)).toEqual(["haiku"]);
    expect(claudeFamilyModels(env)).toEqual({ haiku: "claude-haiku-4-5" });
  });

  it("preserves explicit pins, including opaque IDs and old models", () => {
    const env = {
      CLAUDE_CODE_USE_BEDROCK: "yes",
      AWS_REGION: "us-east-1",
      ANTHROPIC_DEFAULT_SONNET_MODEL: " us.anthropic.claude-sonnet-4-6 ",
      ANTHROPIC_DEFAULT_HAIKU_MODEL:
        "arn:aws:bedrock:us-east-1:1:application-inference-profile/x",
    };
    expect(withCloudModelDefaults(env)).toEqual({
      ...env,
      ANTHROPIC_DEFAULT_OPUS_MODEL: "us.anthropic.claude-opus-5-6",
    });
    expect(limitedClaudeFamilies(env)).toEqual(["sonnet", "haiku"]);
    expect(claudeFamilyModels(env)).toEqual({
      opus: "us.anthropic.claude-opus-5-6",
      sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL.trim(),
      haiku: env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    });
  });

  for (const blank of [undefined, "", "  "]) {
    it(`fills an unset or blank pin (${JSON.stringify(blank)})`, () => {
      expect(
        withCloudModelDefaults({
          CLAUDE_CODE_USE_BEDROCK: " TRUE ",
          AWS_REGION: "eu-west-1",
          ANTHROPIC_DEFAULT_SONNET_MODEL: blank,
        }).ANTHROPIC_DEFAULT_SONNET_MODEL,
      ).toBe("eu.anthropic.claude-sonnet-5-5");
    });
  }

  // An explicit opus pin to an older model is limited like any other family;
  // a pin of the picker model is not.
  it("judges an explicit opus pin by the model it names", () => {
    for (const [pin, limited] of [
      ["us.anthropic.claude-opus-4-6", true],
      [" us.anthropic.claude-opus-5-6 ", false],
    ] as const) {
      const env = {
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_REGION: "us-east-1",
        ANTHROPIC_DEFAULT_OPUS_MODEL: pin,
      };
      expect(limitedClaudeFamilies(env).includes("opus")).toBe(limited);
    }
  });

  it("does not inject into first-party or an explicit personal opt-out", () => {
    for (const value of [undefined, "0", "false", "off"]) {
      const env = { CLAUDE_CODE_USE_BEDROCK: value, AWS_REGION: "us-east-1" };
      expect(withCloudModelDefaults(env)).toBe(env);
      expect(claudeFamilyModels(env)).toEqual({});
    }
  });
});
