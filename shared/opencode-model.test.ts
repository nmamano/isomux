import { describe, expect, it } from "bun:test";
import {
  openCodeDefaultModel,
  openCodePaidFallback,
  preferredFreeOpenCodeModel,
} from "./opencode-model.ts";
import { OPENCODE_DEFAULT_MODEL } from "./types.ts";

// Task eecaaedc: the server fills an agent with no model from this rule, and
// marks the pick as the office's only when it is the preferred free model.
// The order itself is pinned through the UI picker (defaultBackendModel in
// ui/backend-model-selection.test.ts).
describe("openCodeDefaultModel", () => {
  const free = { id: OPENCODE_DEFAULT_MODEL, isFree: true };
  const reported = { id: "prov/reported", isDefault: true };
  const first = { id: "prov/first" };

  it("marks only the preferred free model as the office's pick", () => {
    expect(openCodeDefaultModel([first, reported, free])).toEqual({
      model: free,
      officeFree: true,
    });
    expect(openCodeDefaultModel([first, reported])).toEqual({
      model: reported,
      officeFree: false,
    });
    expect(openCodeDefaultModel([first])).toEqual({
      model: first,
      officeFree: false,
    });
  });

  it("never picks a hidden model, and gives nothing for a list with no visible model", () => {
    const hiddenDefault = { ...reported, hidden: true };
    expect(openCodeDefaultModel([hiddenDefault, first])?.model).toBe(first);
    expect(openCodeDefaultModel([hiddenDefault])).toBeUndefined();
    expect(openCodeDefaultModel([])).toBeUndefined();
  });
});

describe("preferredFreeOpenCodeModel", () => {
  const preferred = "opencode/preferred-free";

  it("uses the preferred id only when it remains an available free model", () => {
    const models = [
      { id: "opencode/other-free", isFree: true },
      { id: preferred, isFree: true },
    ];
    expect(preferredFreeOpenCodeModel(models, preferred)?.id).toBe(preferred);
  });

  it("falls back to the id-smallest free model when the pin is retired", () => {
    const models = [
      { id: "paid/default" },
      { id: "opencode/replacement-free", isFree: true },
      { id: "opencode/later-free", isFree: true },
    ];
    expect(preferredFreeOpenCodeModel(models, preferred)?.id).toBe(
      "opencode/later-free",
    );
  });

  it("ignores the caller's list order, so display-label sorting cannot steer selection", () => {
    const a = { id: "opencode/a-model", isFree: true };
    const b = { id: "opencode/big-pickle", isFree: true };
    expect(preferredFreeOpenCodeModel([a, b], preferred)?.id).toBe(a.id);
    expect(preferredFreeOpenCodeModel([b, a], preferred)?.id).toBe(a.id);
  });

  it("falls back only inside the preferred model's provider", () => {
    const models = [
      { id: "opencode-go/sorts-first-free", isFree: true },
      { id: "gate/gate-model", isFree: true },
      { id: "opencode/replacement-free", isFree: true },
    ];
    expect(preferredFreeOpenCodeModel(models, preferred)?.id).toBe(
      "opencode/replacement-free",
    );
    expect(
      preferredFreeOpenCodeModel(models.slice(0, 2), preferred),
    ).toBeUndefined();
  });

  it("refuses hidden and paid candidates", () => {
    expect(
      preferredFreeOpenCodeModel(
        [{ id: preferred, isFree: true, hidden: true }, { id: "paid/default" }],
        preferred,
      ),
    ).toBeUndefined();
  });
});

// Paid-lane fallback (2026-12-08). No model wire carries a price, so the order
// is the fixed OPENCODE_MODEL_FAMILY_ORDER: same family first, then cheaper.
describe("openCodePaidFallback", () => {
  const refused = "opencode-go/deepseek-v4.1-flash";

  it("stays in the refused model's provider and never returns the refused model", () => {
    const models = [
      { id: refused },
      { id: "other-go/mimo-v2.6" },
      { id: "opencode-go/deepseek-v4.1" },
    ];
    expect(openCodePaidFallback(models, refused)?.id).toBe(
      "opencode-go/deepseek-v4.1",
    );
  });

  it("prefers the same family over a cheaper one", () => {
    const models = [
      { id: refused },
      { id: "opencode-go/nemotron-3.5" },
      { id: "opencode-go/deepseek-v4.1" },
    ];
    expect(openCodePaidFallback(models, refused)?.id).toBe(
      "opencode-go/deepseek-v4.1",
    );
  });

  it("never moves to a dearer family than the refused one", () => {
    const models = [
      { id: refused },
      { id: "opencode-go/gpt-5.1" },
      { id: "opencode-go/claude-sonnet-4-5" },
    ];
    expect(openCodePaidFallback(models, refused)).toBeUndefined();
    // A cheaper family is fine.
    expect(
      openCodePaidFallback(
        [{ id: "opencode-go/mimo-v2.6" }, ...models],
        refused,
      )?.id,
    ).toBe("opencode-go/mimo-v2.6");
  });

  it("never crosses the free boundary: a paid lane skips free candidates and a free lane skips paid ones", () => {
    // Paid refused: the free sibling is not a move, the hidden one is out.
    expect(
      openCodePaidFallback(
        [
          { id: "opencode-go/deepseek-v4.1-hidden", hidden: true },
          { id: "opencode-go/mimo-v2.6" },
          { id: "opencode-go/nemotron-3.5-free", isFree: true },
          { id: refused },
        ],
        refused,
      )?.id,
    ).toBe("opencode-go/mimo-v2.6");
    // Free refused: only another free model of the provider.
    const free = "opencode-go/deepseek-v4.1-flash-free";
    expect(
      openCodePaidFallback(
        [
          { id: free, isFree: true },
          { id: "opencode-go/mimo-v2.6" },
          { id: "opencode-go/nemotron-3.5-free", isFree: true },
        ],
        free,
      )?.id,
    ).toBe("opencode-go/nemotron-3.5-free");
    expect(
      openCodePaidFallback([{ id: free, isFree: true }], free),
    ).toBeUndefined();
  });

  it("never picks a model that already refused on this run", () => {
    const models = [
      { id: refused },
      { id: "opencode-go/mimo-v2.6" },
      { id: "opencode-go/nemotron-3.5" },
    ];
    expect(
      openCodePaidFallback(models, refused, ["opencode-go/mimo-v2.6"])?.id,
    ).toBe("opencode-go/nemotron-3.5");
    expect(
      openCodePaidFallback(models, refused, [
        "opencode-go/mimo-v2.6",
        "opencode-go/nemotron-3.5",
      ]),
    ).toBeUndefined();
  });

  it("makes no move it cannot rank: an unknown refused family, an unlisted refused model, or an id with no provider", () => {
    expect(
      openCodePaidFallback(
        [{ id: "opencode-go/mystery-1" }],
        "opencode-go/mystery-2",
      ),
    ).toBeUndefined();
    expect(
      openCodePaidFallback(
        [{ id: "opencode-go/deepseek-v4.1" }],
        "opencode-go/deepseek-v4.2",
      ),
    ).toBeUndefined();
    expect(openCodePaidFallback([{ id: "deepseek-v4.1" }], refused)).toBe(
      undefined,
    );
  });
});
