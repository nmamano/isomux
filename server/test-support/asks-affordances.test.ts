// The commands and files an ask carries, end to end on the real server: how
// they are stored, who may read them, and what is refused. FakeBackend only.

import { describe, it, expect, afterEach } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { getUserByName, updateUserById } from "../users.ts";
import { type AskEntry } from "../../shared/types.ts";
import type { AskAgentWire } from "../../shared/contract-shapes.ts";
import { agentOf, call, stopWorld, world } from "./asks-world-fixture.ts";

afterEach(stopWorld);

describe("chat affordances on an ask", () => {
  // The case that prompted the task: a git command with spaces, && and dashes.
  const CMD = "git branch -D t-a t-b && git push origin --delete t-a t-b";
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const stored = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    (
      JSON.parse(
        readFileSync(join(w.srv.stateRoot, "asks.json"), "utf-8"),
      ) as AskEntry[]
    ).find((e) => e.id === id);
  // Files in the agent's cwd, which is the temp state root.
  function seed(w: Awaited<ReturnType<typeof world>>) {
    const cwd = agentOf(w.srv, w.asker.id).cwd;
    writeFileSync(join(cwd, "plot.png"), PNG);
    writeFileSync(join(cwd, "notes.md"), "# notes\n");
    writeFileSync(join(cwd, "other.md"), "other\n");
    writeFileSync(join(cwd, "third.md"), "third\n");
    return cwd;
  }
  const filesDir = (w: Awaited<ReturnType<typeof world>>) => {
    const dir = join(w.srv.stateRoot, "logs", w.asker.id, "files");
    return existsSync(dir) ? readdirSync(dir).sort() : [];
  };
  const affordances = (e: AskEntry) => ({
    commands: e.commands ?? null,
    editFiles: e.editFiles ?? null,
    readFiles:
      e.readFiles?.map((a) => [a.originalName, a.mediaType, a.size]) ?? null,
  });

  it("takes a command, an editor file and a read file through the query, and the member sees them", async () => {
    const w = await world();
    const cwd = seed(w);
    const base = `/api/agents/${w.asker.id}/asks`;
    const made = await call(
      w.srv,
      "POST",
      `${base}?command=${encodeURIComponent(`${CMD}  `)}&editFile=notes.md&readFile=plot.png&readFile=${encodeURIComponent(join(cwd, "notes.md"))}`,
      w.as(w.asker.id),
      { text: "Delete the merged branches?\n" },
    );
    expect(made.status).toBe(201);
    const entry = made.body as AskEntry;
    // Trailing whitespace trimmed; a relative path resolves against the
    // agent's cwd; the list keeps its order.
    const want = {
      commands: [CMD],
      editFiles: [{ cwd, path: join(cwd, "notes.md") }],
      readFiles: [
        ["plot.png", "image/png", PNG.length],
        ["notes.md", expect.any(String), 8],
      ],
    };
    expect(affordances(entry)).toEqual(want);
    // The push carries the stored entry.
    expect(affordances(stored(w, entry.id)!)).toEqual(want);
    const [listed] = (
      await call(w.srv, "GET", "/api/asks", {
        rawSessionId: w.owner.rawSessionId,
      })
    ).body as AskEntry[];
    expect(affordances(listed)).toEqual(want);

    // The chip is a snapshot: the agent rewrites the file after the ask, and
    // the member still gets the bytes the agent meant.
    writeFileSync(join(cwd, "plot.png"), "changed");
    const res = await w.srv.http(
      `/api/files/${w.asker.id}/${entry.readFiles![0].filename}`,
      { method: "GET", rawSessionId: w.owner.rawSessionId },
    );
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  // Task 3f5b8f33: an .mp4 was stored as application/octet-stream, so the
  // card could not play it. iPhone browsers also need byte ranges to play.
  // Task 37a660e8: a video or audio file is referenced where it is, not
  // copied, so a large video costs no copy and has no size cap.
  const referenced = (e: AskEntry) =>
    (e.readFiles ?? []).map((a) => [
      a.originalName,
      a.mediaType,
      a.size,
      (a as { path?: string }).path ?? null,
    ]);
  const askFile = (
    w: Awaited<ReturnType<typeof world>>,
    askId: string,
    filename: string,
    rawSessionId: string,
    headers: Record<string, string> = {},
    query = "",
  ) =>
    w.srv.http(`/api/asks/${askId}/files/${filename}${query}`, {
      method: "GET",
      rawSessionId,
      headers,
    });

  it("references a video or an audio file where it is, with no copy and no size cap, and serves its current bytes in byte ranges", async () => {
    const w = await world();
    const cwd = seed(w);
    const VIDEO = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
    writeFileSync(join(cwd, "short.mp4"), VIDEO);
    writeFileSync(join(cwd, "voice.mp3"), Buffer.from([0xff, 0xfb, 0x90]));
    // Over read-file's 20 MB cap (sparse, so it costs no disk).
    const BIG = 20 * 1024 * 1024 + 1;
    writeFileSync(join(cwd, "long.mp4"), "");
    truncateSync(join(cwd, "long.mp4"), BIG);
    const made = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/asks`,
      w.as(w.asker.id),
      {
        json: {
          text: "Publish this Short?",
          readFiles: ["plot.png", "short.mp4", "voice.mp3", "long.mp4"],
        },
      },
    );
    expect(made.status).toBe(201);
    const entry = made.body as AskEntry;
    // The list keeps its order; only the image is a copy, the media files
    // carry the absolute path they are served from.
    const want = [
      ["plot.png", "image/png", PNG.length, null],
      ["short.mp4", "video/mp4", VIDEO.length, join(cwd, "short.mp4")],
      ["voice.mp3", "audio/mpeg", 3, join(cwd, "voice.mp3")],
      ["long.mp4", "video/mp4", BIG, join(cwd, "long.mp4")],
    ];
    expect(referenced(entry)).toEqual(want);
    expect(referenced(stored(w, entry.id)!)).toEqual(want);
    const [listed] = (
      await call(w.srv, "GET", "/api/asks", {
        rawSessionId: w.owner.rawSessionId,
      })
    ).body as AskEntry[];
    expect(referenced(listed)).toEqual(want);
    // Only the image was copied into the files dir.
    const [png, video, voice, long] = entry.readFiles!;
    expect(filesDir(w)).toEqual([png.filename]);
    // Each reference has its own name, with the original extension for the
    // served type.
    expect(new Set([video, voice, long].map((a) => a.filename)).size).toBe(3);
    expect(
      [video, voice, long].map((a) => a.filename.split(".").pop()),
    ).toEqual(["mp4", "mp3", "mp4"]);

    const owner = w.owner.rawSessionId;
    const res = await askFile(w, entry.id, video.filename, owner, {
      Range: "bytes=10-19",
    });
    expect({
      status: res.status,
      type: res.headers.get("content-type"),
      range: res.headers.get("content-range"),
      cache: res.headers.get("cache-control"),
      nosniff: res.headers.get("x-content-type-options"),
    }).toEqual({
      status: 206,
      type: "video/mp4",
      range: `bytes 10-19/${VIDEO.length}`,
      cache: "private, no-cache",
      nosniff: "nosniff",
    });
    expect(
      Buffer.from(await res.arrayBuffer()).equals(VIDEO.subarray(10, 20)),
    ).toBe(true);
    const audio = await askFile(w, entry.id, voice.filename, owner);
    expect([audio.status, audio.headers.get("content-type")]).toEqual([
      200,
      "audio/mpeg",
    ]);
    expect(Buffer.from(await audio.arrayBuffer())).toEqual(
      Buffer.from([0xff, 0xfb, 0x90]),
    );
    // The file over the cap is served too: its last byte, by range.
    const tail = await askFile(w, entry.id, long.filename, owner, {
      Range: `bytes=${BIG - 1}-${BIG - 1}`,
    });
    expect([tail.status, tail.headers.get("content-range")]).toEqual([
      206,
      `bytes ${BIG - 1}-${BIG - 1}/${BIG}`,
    ]);
    // A download carries the name it asks for.
    const download = await askFile(
      w,
      entry.id,
      video.filename,
      owner,
      {},
      "?download=short.mp4",
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("attachment");

    // Not a snapshot: the card plays the bytes at the path now.
    const NEW = Buffer.from("new cut");
    writeFileSync(join(cwd, "short.mp4"), NEW);
    const again = await askFile(w, entry.id, video.filename, owner);
    expect(again.status).toBe(200);
    expect(Buffer.from(await again.arrayBuffer()).equals(NEW)).toBe(true);
  });

  it("serves a reference only to the ask's member, while the ask is open and the path is a regular file outside the credential store", async () => {
    const w = await world();
    const cwd = seed(w);
    const CLIP = Buffer.from("clip bytes");
    const clipPath = join(cwd, "clip.mp4");
    writeFileSync(clipPath, CLIP);
    const made = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/asks`,
      w.as(w.asker.id),
      {
        json: {
          text: "Approve the clip?",
          readFiles: ["plot.png", "clip.mp4"],
        },
      },
    );
    expect(made.status).toBe(201);
    const entry = made.body as AskEntry;
    const [png, clip] = entry.readFiles!;
    const owner = w.owner.rawSessionId;
    const get = async (filename: string, session = owner) => {
      const r = await askFile(w, entry.id, filename, session);
      const body = Buffer.from(await r.arrayBuffer());
      if (r.status === 200) return body.equals(CLIP) ? "200 clip" : "200 other";
      const code = (
        JSON.parse(body.toString()) as { error?: { code?: string } }
      ).error?.code;
      return `${r.status} ${code}`;
    };
    // The enabling case, before and after each refusal below.
    expect(await get(clip.filename)).toBe("200 clip");

    // Pat reaches the agent's room, so only the ask's member refuses Pat.
    const pat = await w.srv.seedMember("Pat");
    const patId = getUserByName(pat.username)!.id;
    expect(updateUserById(patId, { allowedRooms: [w.room.id] })).toBeTruthy();
    expect(await get(clip.filename, pat.rawSessionId)).toBe("404 not_found");
    // A copy's name, and a name the ask does not hold.
    expect(await get(png.filename)).toBe("404 not_found");
    expect(await get("0000.mp4")).toBe("404 not_found");
    // A reference is not in the files dir.
    const viaFiles = await w.srv.http(
      `/api/files/${w.asker.id}/${clip.filename}`,
      { method: "GET", rawSessionId: owner },
    );
    expect(viaFiles.status).toBe(404);

    // The path turns into a link into the credential store after the ask.
    mkdirSync(join(w.srv.stateRoot, "secrets"), { recursive: true });
    const secretFile = join(w.srv.stateRoot, "secrets", "office.json");
    writeFileSync(secretFile, "{}");
    unlinkSync(clipPath);
    symlinkSync(secretFile, clipPath);
    expect(await get(clip.filename)).toBe("404 not_found");
    unlinkSync(clipPath);
    // A directory, then nothing.
    mkdirSync(clipPath);
    expect(await get(clip.filename)).toBe("404 not_found");
    rmSync(clipPath, { recursive: true });
    expect(await get(clip.filename)).toBe("404 not_found");
    writeFileSync(clipPath, CLIP);
    expect(await get(clip.filename)).toBe("200 clip");

    // A closed ask serves nothing.
    const dismissed = await call(
      w.srv,
      "POST",
      `/api/asks/${entry.id}/dismiss`,
      { rawSessionId: owner },
      { json: {} },
    );
    expect(dismissed.status).toBe(204);
    expect(await get(clip.filename)).toBe("404 not_found");
  });

  // Task a5fb19fa: the agent that opened an ask reads back the files it
  // holds, with the reach of agents.getAsk and no file the ask does not list.
  it("serves the agent its own ask's copies and references, open or closed, and no other file", async () => {
    const w = await world();
    const cwd = seed(w);
    const CLIP = Buffer.from("clip bytes");
    const clipPath = join(cwd, "clip.mp4");
    writeFileSync(clipPath, CLIP);
    const ask = async (agentId: string, readFiles: string[]) => {
      const r = await call(
        w.srv,
        "POST",
        `/api/agents/${agentId}/asks`,
        w.as(agentId),
        { json: { text: "Approve the cut?", readFiles } },
      );
      expect(r.status).toBe(201);
      return r.body as AskEntry;
    };
    const entry = await ask(w.asker.id, ["plot.png", "clip.mp4"]);
    const [png, clip] = entry.readFiles!;
    // The other agent's ask holds a copy of the same file; a second ask of
    // the asker holds a copy of another file.
    const theirs = await ask(w.other.id, ["plot.png"]);
    const second = await ask(w.asker.id, ["notes.md"]);
    // A file in the asker's files dir that no ask lists.
    const dir = join(w.srv.stateRoot, "logs", w.asker.id, "files");
    writeFileSync(join(dir, "stray.png"), PNG);

    const get = async (
      askId: string,
      filename: string,
      { agentId = w.asker.id, token = w.asker.id } = {},
    ) => {
      const r = await w.srv.http(
        `/api/agents/${agentId}/asks/${askId}/files/${filename}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${w.as(token).bearer}` },
        },
      );
      const body = Buffer.from(await r.arrayBuffer());
      if (r.status !== 200) {
        const code = (
          JSON.parse(body.toString()) as { error?: { code?: string } }
        ).error?.code;
        return `${r.status} ${code}`;
      }
      const which = body.equals(PNG)
        ? "png"
        : body.equals(CLIP)
          ? "clip"
          : `other(${body.length})`;
      // An agent's file is untrusted: the office serves it sandboxed.
      const csp = r.headers.get("content-security-policy") ?? "";
      return `200 ${which} ${r.headers.get("content-type")} ${csp.includes("sandbox") ? "sandboxed" : "unsandboxed"}`;
    };
    const servedPng = "200 png image/png sandboxed";
    const servedClip = "200 clip video/mp4 sandboxed";
    // The enabling cases, before and after each refusal below.
    expect(await get(entry.id, png.filename)).toBe(servedPng);
    expect(await get(entry.id, clip.filename)).toBe(servedClip);

    // The copy is the snapshot the ask holds; the reference is the file now.
    writeFileSync(join(cwd, "plot.png"), "changed");
    expect(await get(entry.id, png.filename)).toBe(servedPng);

    // Only a filename the ask lists: not a file of the files dir no ask
    // lists, not a copy another of the agent's asks holds, and not the
    // other agent's ask, through its own path or through the other's.
    expect(existsSync(join(dir, "stray.png"))).toBe(true);
    expect(await get(entry.id, "stray.png")).toBe("404 not_found");
    const notes = second.readFiles![0].filename;
    expect(await get(second.id, notes)).toMatch(/^200 /);
    expect(await get(entry.id, notes)).toBe("404 not_found");
    const theirPng = theirs.readFiles![0].filename;
    expect(
      await get(theirs.id, theirPng, {
        agentId: w.other.id,
        token: w.other.id,
      }),
    ).toBe(servedPng);
    expect(await get(theirs.id, theirPng)).toBe("404 not_found");
    expect(await get(theirs.id, theirPng, { agentId: w.other.id })).toBe(
      "403 forbidden",
    );
    expect(await get(entry.id, png.filename, { token: w.other.id })).toBe(
      "403 forbidden",
    );

    // A reference is probed on each read: a link into the credential store,
    // gone, then back.
    mkdirSync(join(w.srv.stateRoot, "secrets"), { recursive: true });
    const secretFile = join(w.srv.stateRoot, "secrets", "office.json");
    writeFileSync(secretFile, "{}");
    unlinkSync(clipPath);
    symlinkSync(secretFile, clipPath);
    expect(await get(entry.id, clip.filename)).toBe("404 not_found");
    unlinkSync(clipPath);
    expect(await get(entry.id, clip.filename)).toBe("404 not_found");
    writeFileSync(clipPath, CLIP);
    expect(await get(entry.id, clip.filename)).toBe(servedClip);

    // Closed: still served while the office keeps the file.
    const withdrawn = await call(
      w.srv,
      "DELETE",
      `/api/agents/${w.asker.id}/asks/${entry.id}`,
      w.as(w.asker.id),
    );
    expect(withdrawn.status).toBe(204);
    expect(await get(entry.id, png.filename)).toBe(servedPng);
    expect(await get(entry.id, clip.filename)).toBe(servedClip);
    // A copy the office no longer keeps.
    unlinkSync(join(dir, png.filename));
    expect(await get(entry.id, png.filename)).toBe("404 not_found");
  });

  it("keeps a reference through an edit that omits the list, and names it anew when the list is sent again", async () => {
    const w = await world();
    const cwd = seed(w);
    writeFileSync(join(cwd, "clip.mp4"), "clip");
    const base = `/api/agents/${w.asker.id}/asks`;
    const made = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Approve?", readFiles: ["clip.mp4"] },
    });
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    const [first] = (made.body as AskEntry).readFiles!;
    expect((first as { path?: string }).path).toBe(join(cwd, "clip.mp4"));
    const patch = (json: unknown) =>
      call(w.srv, "PATCH", `${base}/${id}`, w.as(w.asker.id), { json });
    const owner = w.owner.rawSessionId;

    const kept = await patch({ text: "Approve now?" });
    expect(kept.status).toBe(200);
    expect((kept.body as AskEntry).readFiles).toEqual([first]);
    expect((await askFile(w, id, first.filename, owner)).status).toBe(200);

    const resent = await patch({ text: "Approve?", readFiles: ["clip.mp4"] });
    expect(resent.status).toBe(200);
    const [second] = (resent.body as AskEntry).readFiles!;
    expect((second as { path?: string }).path).toBe(join(cwd, "clip.mp4"));
    expect(second.filename).not.toBe(first.filename);
    expect((await askFile(w, id, second.filename, owner)).status).toBe(200);
    expect((await askFile(w, id, first.filename, owner)).status).toBe(404);
    expect(filesDir(w)).toEqual([]);
  });

  it("takes them as JSON, and an edit keeps a list it omits, replaces one it sends, and removes one with [] or a lone empty value", async () => {
    const w = await world();
    const cwd = seed(w);
    const base = `/api/agents/${w.asker.id}/asks`;
    // A JSON create: a command's trailing whitespace trimmed, an absolute
    // path as it is.
    const made = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: {
        text: "Look?",
        commands: [`${CMD}\t`],
        editFiles: [join(cwd, "notes.md")],
        readFiles: [join(cwd, "plot.png")],
      },
    });
    expect(made.status).toBe(201);
    const full = affordances(made.body as AskEntry);
    expect(full).toEqual({
      commands: [CMD],
      editFiles: [{ cwd, path: join(cwd, "notes.md") }],
      readFiles: [["plot.png", "image/png", PNG.length]],
    });
    const id = (made.body as AskEntry).id;
    const patch = (path: string, body: { json?: unknown; text?: string }) =>
      call(w.srv, "PATCH", `${base}/${id}${path}`, w.as(w.asker.id), body);

    // Text only, and a link change: all three stay.
    expect(
      affordances((await patch("", { text: "Look now?" })).body as AskEntry),
    ).toEqual(full);
    expect(
      affordances(
        (await patch("?link=/tasks", { text: "Look?" })).body as AskEntry,
      ),
    ).toEqual(full);

    // A list replaces that list only. A new read file is a new snapshot.
    writeFileSync(join(cwd, "plot.png"), Buffer.concat([PNG, PNG]));
    const replaced = await patch("", {
      json: {
        text: "Look?",
        commands: ["bun test"],
        readFiles: ["plot.png"],
      },
    });
    expect(replaced.status).toBe(200);
    expect(affordances(replaced.body as AskEntry)).toEqual({
      commands: ["bun test"],
      editFiles: full.editFiles,
      readFiles: [["plot.png", "image/png", PNG.length * 2]],
    });
    const query = await patch(`?editFile=other.md&editFile=notes.md`, {
      text: "Look?",
    });
    expect((query.body as AskEntry).editFiles).toEqual([
      { cwd, path: join(cwd, "other.md") },
      { cwd, path: join(cwd, "notes.md") },
    ]);

    // Removal deletes the key, from the answer and from the file.
    const noCommands = await patch("?command=", { text: "Look?" });
    expect(noCommands.status).toBe(200);
    expect("commands" in (noCommands.body as object)).toBe(false);
    expect("commands" in stored(w, id)!).toBe(false);
    const noEdit = await patch("", { json: { text: "Look?", editFiles: [] } });
    expect("editFiles" in (noEdit.body as object)).toBe(false);
    const noRead = await patch("?readFile=", { text: "Look?" });
    expect("readFiles" in (noRead.body as object)).toBe(false);
    expect(stored(w, id)).toBeDefined();
    expect(
      ["commands", "editFiles", "readFiles"].filter((k) => k in stored(w, id)!),
    ).toEqual([]);
  });

  it("refuses a bad affordance with its own code, on create and on edit, and changes nothing", async () => {
    const w = await world();
    const cwd = seed(w);
    mkdirSync(join(cwd, "adir"), { recursive: true });
    writeFileSync(join(cwd, "blob.bin"), Buffer.from([0, 1, 0, 2, 0, 3]));
    // One byte over the editor's 1 MB cap, and over read-file's 20 MB cap
    // (sparse, so it costs no disk).
    writeFileSync(join(cwd, "big.txt"), "x".repeat(1_000_001));
    writeFileSync(join(cwd, "huge.bin"), "");
    truncateSync(join(cwd, "huge.bin"), 20 * 1024 * 1024 + 1);
    mkdirSync(join(w.srv.stateRoot, "secrets"), { recursive: true });
    const secretFile = join(w.srv.stateRoot, "secrets", "office.json");
    writeFileSync(secretFile, "{}");
    // A video is referenced, not copied, but takes the same path checks.
    const secretVideo = join(w.srv.stateRoot, "secrets", "clip.mp4");
    writeFileSync(secretVideo, "v");
    mkdirSync(join(cwd, "adir.mp4"), { recursive: true });

    const base = `/api/agents/${w.asker.id}/asks`;
    const created = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: {
        text: "Look?",
        commands: ["bun test"],
        editFiles: ["notes.md"],
        readFiles: ["plot.png"],
      },
    });
    expect(created.status).toBe(201);
    const before = created.body as AskAgentWire;
    const copiesBefore = filesDir(w);

    const bad: [string, Record<string, unknown>, string][] = [
      ["blank command", { commands: ["  "] }, "422 invalid_command"],
      ["empty command", { commands: [""] }, "422 invalid_command"],
      ["two lines", { commands: ["ls\nrm -rf x"] }, "422 invalid_command"],
      ["a CR", { commands: ["ls\rpwd"] }, "422 invalid_command"],
      ["4097 chars", { commands: ["x".repeat(4097)] }, "422 invalid_command"],
      ["missing edit", { editFiles: ["missing.md"] }, "422 invalid_edit_file"],
      ["empty edit path", { editFiles: [""] }, "422 invalid_edit_file"],
      ["edit a directory", { editFiles: ["adir"] }, "422 invalid_edit_file"],
      ["edit a binary", { editFiles: ["blob.bin"] }, "422 invalid_edit_file"],
      ["edit over 1 MB", { editFiles: ["big.txt"] }, "422 invalid_edit_file"],
      ["missing read", { readFiles: ["missing.png"] }, "422 invalid_read_file"],
      ["empty read path", { readFiles: [""] }, "422 invalid_read_file"],
      ["read a directory", { readFiles: ["adir"] }, "422 invalid_read_file"],
      ["read over 20 MB", { readFiles: ["huge.bin"] }, "422 invalid_read_file"],
      ["edit a credential", { editFiles: [secretFile] }, "403 forbidden_path"],
      ["read a credential", { readFiles: [secretFile] }, "403 forbidden_path"],
      [
        "read a credential video",
        { readFiles: [secretVideo] },
        "403 forbidden_path",
      ],
      ["missing video", { readFiles: ["gone.mp4"] }, "422 invalid_read_file"],
      ["video directory", { readFiles: ["adir.mp4"] }, "422 invalid_read_file"],
      // A good copy before a bad reference: every path is checked before
      // any copy.
      [
        "good copy, missing video",
        { readFiles: ["notes.md", "gone.mp4"] },
        "422 invalid_read_file",
      ],
      ["not a list", { commands: "ls" }, "422 invalid_affordances"],
      ["not strings", { readFiles: [1] }, "422 invalid_affordances"],
      ["null", { editFiles: null }, "422 invalid_affordances"],
      // A good read file next to a bad command: the command's check runs
      // before any copy.
      [
        "good file, bad command",
        { readFiles: ["plot.png", "notes.md"], commands: ["a\nb"] },
        "422 invalid_command",
      ],
    ];
    for (const [label, extra, want] of bad) {
      const post = await call(w.srv, "POST", base, w.as(w.asker.id), {
        json: { text: "Which?", ...extra },
      });
      expect(`${label}: ${post.status} ${post.code}`).toBe(`${label}: ${want}`);
      const patch = await call(
        w.srv,
        "PATCH",
        `${base}/${before.id}`,
        w.as(w.asker.id),
        { json: { text: "Changed?", ...extra } },
      );
      expect(`${label}: ${patch.status} ${patch.code}`).toBe(
        `${label}: ${want}`,
      );
    }
    // The query form refuses the same way.
    const viaQuery = await call(
      w.srv,
      "POST",
      `${base}?editFile=missing.md`,
      w.as(w.asker.id),
      { text: "Which?" },
    );
    expect(`${viaQuery.status} ${viaQuery.code}`).toBe("422 invalid_edit_file");
    // Nothing changed: one ask, as it was, and no file was copied.
    const listed = (await call(w.srv, "GET", base, w.as(w.asker.id)))
      .body as AskAgentWire[];
    expect(listed).toEqual([before]);
    // The file holds the entry; `member` and `members` are added on the
    // wire only.
    const {
      member: _member,
      members: _members,
      ...entry
    } = before as AskAgentWire;
    expect<unknown>(stored(w, before.id)).toEqual(entry);
    expect(filesDir(w)).toEqual(copiesBefore);
  });

  it("takes 10 in total and refuses 11, and a create has nothing to remove", async () => {
    const w = await world();
    seed(w);
    const base = `/api/agents/${w.asker.id}/asks`;
    const ten = {
      commands: ["a", "b", "c", "d"],
      editFiles: ["notes.md", "other.md", "third.md"],
      readFiles: ["plot.png", "notes.md", "other.md"],
    };
    const ok = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Ten?", ...ten },
    });
    expect(ok.status).toBe(201);
    const id = (ok.body as AskEntry).id;
    const eleven = { ...ten, commands: [...ten.commands, "e"] };
    const post = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Eleven?", ...eleven },
    });
    expect(`${post.status} ${post.code}`).toBe("422 invalid_affordances");
    // On an edit the total counts the lists the edit keeps.
    const patch = await call(
      w.srv,
      "PATCH",
      `${base}/${id}`,
      w.as(w.asker.id),
      { json: { text: "Eleven?", commands: eleven.commands } },
    );
    expect(`${patch.status} ${patch.code}`).toBe("422 invalid_affordances");
    for (const [path, body] of [
      [`${base}?command=`, { text: "Which?" }],
      [base, { json: { text: "Which?", readFiles: [] } }],
    ] as const) {
      const r = await call(w.srv, "POST", path, w.as(w.asker.id), body);
      expect(`${path} ${r.status} ${r.code}`).toBe(
        `${path} 422 invalid_affordances`,
      );
    }
    const listed = (await call(w.srv, "GET", base, w.as(w.asker.id)))
      .body as AskEntry[];
    expect(listed.map((e) => [e.prompt, e.commands])).toEqual([
      ["Ten?", ten.commands],
    ]);
  });
});
