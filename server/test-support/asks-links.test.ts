// Links in an ask's prompt, to an office page or to an agent, end to end on
// the real server. FakeBackend only.

import { describe, it, expect, afterEach } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { getUserByName, updateUserById } from "../users.ts";
import { type AskEntry } from "../../shared/types.ts";
import { ASK_LINK_PREFIX } from "../../shared/office-links.ts";
import { call, open, stopWorld, world } from "./asks-world-fixture.ts";

afterEach(stopWorld);

describe("a link to an office page", () => {
  // The stored entry, as the next boot reads it.
  const stored = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    (
      JSON.parse(
        readFileSync(join(w.srv.stateRoot, "asks.json"), "utf-8"),
      ) as AskEntry[]
    ).find((e) => e.id === id);

  it("takes a link on create and edit, keeps it when an edit omits it, and removes it on link=", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const made = await call(
      w.srv,
      "POST",
      `${base}?link=/integrations/mcp`,
      w.as(w.asker.id),
      { text: "Sign in to Linear?\n" },
    );
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    expect((made.body as AskEntry).link).toBe("/integrations/mcp");

    // An edit without a link keeps it.
    const kept = await call(w.srv, "PATCH", `${base}/${id}`, w.as(w.asker.id), {
      text: "Sign in to Linear, please?",
    });
    expect(kept.status).toBe(200);
    expect((kept.body as AskEntry).link).toBe("/integrations/mcp");

    // A JSON edit replaces it.
    const moved = await call(
      w.srv,
      "PATCH",
      `${base}/${id}`,
      w.as(w.asker.id),
      { json: { text: "Pair your Chrome?", link: "/integrations/browser" } },
    );
    expect((moved.body as AskEntry).link).toBe("/integrations/browser");
    expect(stored(w, id)?.link).toBe("/integrations/browser");

    // link= with no value removes the key: from the answer and the file
    // (the push carries the same entry), never an empty string.
    const cleared = await call(
      w.srv,
      "PATCH",
      `${base}/${id}?link=`,
      w.as(w.asker.id),
      { text: "Pair your Chrome now?" },
    );
    expect(cleared.status).toBe(200);
    expect("link" in (cleared.body as object)).toBe(false);
    expect(stored(w, id)).toBeDefined();
    expect("link" in stored(w, id)!).toBe(false);

    // A JSON create carries one too, and the member's list shows it.
    const json = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Sign in to Codex?", link: "/integrations/providers" },
    });
    expect(json.status).toBe(201);
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, e.link ?? null]),
    ).toEqual([
      ["Pair your Chrome now?", null],
      ["Sign in to Codex?", "/integrations/providers"],
    ]);
  });

  // An outside page (task 0355f4b7): an https URL, on create and on edit,
  // stored as sent. The full table is outsideLinkFor's, in
  // shared/office-links.test.ts; this proves both routes take it.
  it("takes an https page outside the office, on create and on edit, as sent", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const page = "https://GitHub.com/settings/tokens/new?scopes=repo";
    const made = await call(
      w.srv,
      "POST",
      `${base}?link=${encodeURIComponent(page)}`,
      w.as(w.asker.id),
      { text: "Make a token?" },
    );
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    expect([(made.body as AskEntry).link, stored(w, id)?.link]).toEqual([
      page,
      page,
    ]);
    const json = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: {
        text: "Make a key?",
        link: "https://platform.openai.com/api-keys",
      },
    });
    expect(json.status).toBe(201);
    expect(stored(w, (json.body as AskEntry).id)?.link).toBe(
      "https://platform.openai.com/api-keys",
    );
    // An edit moves it from an office page to an outside one and back.
    const office = await open(w, "Sign in to Linear?");
    const out = await call(
      w.srv,
      "PATCH",
      `${base}/${office.id}`,
      w.as(w.asker.id),
      { json: { link: "https://linear.app/settings/api" } },
    );
    expect(out.status).toBe(200);
    expect(stored(w, office.id)?.link).toBe("https://linear.app/settings/api");
    const back = await call(
      w.srv,
      "PATCH",
      `${base}/${office.id}?link=/integrations/mcp`,
      w.as(w.asker.id),
      { text: "Sign in to Linear?" },
    );
    expect(back.status).toBe(200);
    expect(stored(w, office.id)?.link).toBe("/integrations/mcp");
    // The refusal names the outside form, so an agent can correct its call.
    const refused = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Where?", link: "http://linear.app" },
    });
    expect(refused.code).toBe("invalid_link");
    expect(
      (refused.body as { error?: { message?: string } }).error?.message ?? "",
    ).toContain("https");
  });

  it("refuses an outside page on a step ask, which takes no link", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const step = { kind: "browser-pairing" };
    const withLink = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Pair Chrome?", step, link: "https://github.com/" },
    });
    expect(`${withLink.status} ${withLink.code}`).toBe("400 invalid_request");
    // The same step opens without the link.
    const plain = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Pair Chrome?", step },
    });
    expect(plain.status).toBe(201);
  });

  it("refuses a link that is not an office page, on create and on edit, and changes nothing", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const created = await open(w, "Sign in to Linear?");
    // The full table of refused paths is askLinkFor's, in
    // shared/office-links.test.ts; these prove both routes run it.
    const outside = [
      "http://linear.app",
      "javascript:alert(1)",
      "https://user@linear.app/",
      "/integrations/constructor",
    ];
    for (const link of outside) {
      const post = await call(
        w.srv,
        "POST",
        `${base}?link=${encodeURIComponent(link)}`,
        w.as(w.asker.id),
        { text: "Where?" },
      );
      expect(`${link} ${post.status} ${post.code}`).toBe(
        `${link} 422 invalid_link`,
      );
      const patch = await call(
        w.srv,
        "PATCH",
        `${base}/${created.id}?link=${encodeURIComponent(link)}`,
        w.as(w.asker.id),
        { text: "Where?" },
      );
      expect(`${link} ${patch.status} ${patch.code}`).toBe(
        `${link} 422 invalid_link`,
      );
    }
    // Not a string, or "" on a create (an edit reads "" as removal).
    for (const link of [42, null, ""]) {
      const post = await call(w.srv, "POST", base, w.as(w.asker.id), {
        json: { text: "Where?", link },
      });
      expect(`${link} ${post.status} ${post.code}`).toBe(
        `${link} 422 invalid_link`,
      );
    }
    const listed = await call(w.srv, "GET", base, w.as(w.asker.id));
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, e.link ?? null]),
    ).toEqual([["Sign in to Linear?", null]]);
  });

  // One ask as the link (task 84aadfab): /inbox/asks/<askId>, on create and
  // on edit. The ask need not exist, as for an agent; the form is
  // askLinkFor's (shared/office-links.test.ts). The refusal names the form,
  // so an agent can correct its call.
  it("accepts a link to one ask, and the refusal names that form", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const other = await open(w, "Which plan?");
    const post = await call(
      w.srv,
      "POST",
      `${base}?link=${encodeURIComponent(`${ASK_LINK_PREFIX}${other.id}`)}`,
      w.as(w.asker.id),
      { text: "See the other ask?" },
    );
    expect(post.status).toBe(201);
    const id = (post.body as AskEntry).id;
    expect(stored(w, id)?.link).toBe(`${ASK_LINK_PREFIX}${other.id}`);
    const patch = await call(
      w.srv,
      "PATCH",
      `${base}/${id}`,
      w.as(w.asker.id),
      { json: { link: `${ASK_LINK_PREFIX}0123456789abcdef` } },
    );
    expect(patch.status).toBe(200);
    expect(stored(w, id)?.link).toBe(`${ASK_LINK_PREFIX}0123456789abcdef`);

    const refused = await call(
      w.srv,
      "POST",
      `${base}?link=${encodeURIComponent(`${ASK_LINK_PREFIX}nope`)}`,
      w.as(w.asker.id),
      { text: "Where?" },
    );
    expect(refused.status).toBe(422);
    expect(refused.code).toBe("invalid_link");
    const message =
      (refused.body as { error?: { message?: string } }).error?.message ?? "";
    expect(message).toContain(ASK_LINK_PREFIX);
    expect(stored(w, id)?.link).toBe(`${ASK_LINK_PREFIX}0123456789abcdef`);
  });
});

// An ask's link to an agent's chat (task 9aaec0eb): the agent must exist
// and the ask's member must reach its room, on create and on edit.
describe("a link to an agent", () => {
  // Pat reaches the asker's room only; Far sits in a room Pat cannot reach.
  async function farWorld() {
    const w = await world();
    const elsewhere = w.srv.agentManager.createRoom("Elsewhere");
    const far = await w.srv.agentManager.spawn(
      "Far",
      w.srv.workDir,
      "default",
      undefined,
      undefined,
      elsewhere,
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      w.ownerId,
    );
    if (!far) throw new Error("spawn Far failed");
    const pat = await w.srv.seedMember("Pat");
    const patId = getUserByName(pat.username)!.id;
    expect(updateUserById(patId, { allowedRooms: [w.room.id] })).toBeTruthy();
    return { ...w, far, pat };
  }
  const links = async (w: Awaited<ReturnType<typeof farWorld>>) =>
    (
      (
        await call(
          w.srv,
          "GET",
          `/api/agents/${w.asker.id}/asks`,
          w.as(w.asker.id),
        )
      ).body as AskEntry[]
    ).map((e) => [e.prompt, e.link ?? null]);

  it("takes an agent the member reaches, in any room, refuses an unknown or unreachable one, on create and on edit", async () => {
    const w = await farWorld();
    const base = `/api/agents/${w.asker.id}/asks`;
    // The manager reaches every room, Far's too.
    const far = await call(
      w.srv,
      "POST",
      `${base}?link=/agents/${w.far.id}`,
      w.as(w.asker.id),
      { text: "Say go in Far's chat?" },
    );
    expect(`${far.status} ${far.code}`).toBe("201 undefined");
    expect((far.body as AskEntry).link).toBe(`/agents/${w.far.id}`);
    // An edit moves a page link to an agent the manager reaches.
    const paged = await call(
      w.srv,
      "POST",
      `${base}?link=/tasks`,
      w.as(w.asker.id),
      { text: "Look at the board?" },
    );
    const edited = await call(
      w.srv,
      "PATCH",
      `${base}/${(paged.body as AskEntry).id}?link=/agents/${w.far.id}`,
      w.as(w.asker.id),
      { text: "Look at Far's chat?" },
    );
    expect(`${edited.status} ${edited.code}`).toBe("200 undefined");
    // Pat's open ask, with a link to an agent Pat reaches.
    const pats = await call(
      w.srv,
      "POST",
      `${base}?member=${w.pat.username}&link=/agents/${w.other.id}`,
      w.as(w.asker.id),
      { text: "Say go in Other's chat?" },
    );
    expect(pats.status).toBe(201);
    const id = (pats.body as AskEntry).id;
    const refused: string[] = [];
    for (const [member, link] of [
      [w.owner.username, "/agents/agent-gone"],
      [w.pat.username, "/agents/agent-gone"],
      [w.pat.username, `/agents/${w.far.id}`],
    ]) {
      const post = await call(
        w.srv,
        "POST",
        `${base}?member=${member}&link=${encodeURIComponent(link)}`,
        w.as(w.asker.id),
        { text: "Where?" },
      );
      refused.push(`create ${member} ${link} ${post.status} ${post.code}`);
    }
    // The edit checks against the ask's member, Pat, not the manager.
    for (const link of ["/agents/agent-gone", `/agents/${w.far.id}`]) {
      const patch = await call(
        w.srv,
        "PATCH",
        `${base}/${id}`,
        w.as(w.asker.id),
        { json: { text: "Where?", link } },
      );
      refused.push(`edit ${link} ${patch.status} ${patch.code}`);
    }
    expect(refused).toEqual([
      `create ${w.owner.username} /agents/agent-gone 422 invalid_link`,
      `create ${w.pat.username} /agents/agent-gone 422 invalid_link`,
      `create ${w.pat.username} /agents/${w.far.id} 422 invalid_link`,
      `edit /agents/agent-gone 422 invalid_link`,
      `edit /agents/${w.far.id} 422 invalid_link`,
    ]);
    expect(await links(w)).toEqual([
      ["Say go in Far's chat?", `/agents/${w.far.id}`],
      ["Look at Far's chat?", `/agents/${w.far.id}`],
      ["Say go in Other's chat?", `/agents/${w.other.id}`],
    ]);
  });
});
