// The rooms an invite grants are named in the viewer's own room order, not in
// the order the invite stores (task 609eb394).

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { InvitesTable } = await import("./access-shared.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
type RoomWire = import("../../shared/types.ts").RoomWire;

const room = (id: string, name: string): RoomWire => ({
  id,
  name,
  type: "office",
  prompt: null,
  canCloseWhenEmpty: true,
});

it("names an owner's visible rooms in their order, then a hidden room, then the id of a deleted one", () => {
  const [a, b, c, h] = [
    room("r1", "Alpha"),
    room("r2", "Beta"),
    room("r3", "Gamma"),
    room("r4", "Hidden"),
  ];
  const view = render(
    onLanguage(
      "en",
      <InvitesTable
        invites={[
          {
            tokenPrefix: "aaaa1111",
            kind: "owner",
            username: null,
            label: "Pat",
            role: "member",
            createdBy: "u1",
            createdAt: 1,
            expiresAt: Date.now() + 86_400_000,
            allowedRooms: ["r-deleted", "r4", "r1", "r2", "r3"],
          },
        ]}
      />,
      { rooms: [c, a, b], allRooms: [h, a, b, c] },
    ),
  );
  const cell = [...view.container.querySelectorAll("td")].find((td) =>
    td.textContent?.includes("Alpha"),
  );
  expect(cell?.textContent?.split(", ")).toEqual([
    "Gamma",
    "Alpha",
    "Beta",
    "Hidden",
    "r-deleted",
  ]);
});
