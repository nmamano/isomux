import { describe, expect, it } from "bun:test";
import { demoAppMockContent } from "./demo-app.ts";

describe("demoAppMockContent", () => {
  it("carries each fixture's own kind of page", () => {
    expect(demoAppMockContent("cost-tracker").kind).toBe("bars");
    expect(demoAppMockContent("family-calendar").kind).toBe("month");
  });

  it("does not reflect an unknown name", () => {
    expect(demoAppMockContent("<script>alert(1)</script>")).toEqual({
      heading: "Demo app",
      kind: "tiles",
      tiles: [
        ["Preview", "Demo app"],
        ["Workspace", "Sample content"],
        ["Status", "Ready"],
      ],
    });
  });
});
