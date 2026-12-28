import { expect, test } from "bun:test";
import { aboveCeiling } from "./ceilings.ts";

const found = (...agents: [access: string, managerUserId: string | null][]) =>
  aboveCeiling({
    agents: agents.map(([access, managerUserId], at) => ({
      id: `agent-${at}`,
      access,
      managerUserId,
    })),
    ceilings: [
      { role: "low", item: "ceiling-low", userId: "u-low", stop: "chat" },
      { role: "high", item: "ceiling-high", userId: "u-high", stop: "folder" },
    ],
    stops: ["chat", "office", "folder", "web", "standard"],
    marks: [
      { role: "low", mark: "mark-low" },
      { role: "high", mark: "mark-high" },
    ],
  });

test("an agent above its manager's ceiling marks that ceiling's item", () => {
  expect(found(["office", "u-low"], ["office", "u-high"])).toEqual([
    { mark: "mark-low", item: "ceiling-low" },
  ]);
  expect(found(["chat", "u-low"], ["web", "u-high"])).toEqual([
    { mark: "mark-high", item: "ceiling-high" },
  ]);
});

test("an agent at its manager's ceiling, or of a manager with none, is nothing", () => {
  expect(
    found(
      ["chat", "u-low"],
      ["folder", "u-high"],
      ["standard", "u-other"],
      ["standard", null],
    ),
  ).toEqual([]);
});
