// homeScreenFileForClick (task dd755695): which clicks on the iPhone Home
// Screen office open a file in the office's own viewer. There, a link to a
// file on the office host opens as a page in the app's window, which has no
// back button.
//
// Pins: every file route of the server (each GET route that ends in
// :filename) counts, on the office host only; images stay with the lightbox;
// a download, a modified click and other devices keep the default. The shown
// name comes from the link's data-file-name, and the viewer decision from the
// stored name in the path, which is what the server picks the content type
// from. It reads the link's element, so it is tested in a DOM file.
//
// The DOM origin is http://localhost/ (ui/test-support/dom.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import type { SafariEnv } from "./safari-link.ts";

setUpDomTestFile();

const { homeScreenFileForClick } = await import("./home-screen-file.ts");
const { ALL_ROUTES } = await import("../server/routes/table.ts");

const BASE = "http://localhost/rooms/r1?agent=a1";
const HOME_SCREEN: SafariEnv = { ios: true, standalone: true, iosMajor: 17 };

afterEach(() => {
  document.body.innerHTML = "";
});

// A link in the page, and a plain left click on a span inside it.
function linkClick(
  href: string,
  attrs: Record<string, string> = {},
  click: Partial<{
    button: number;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    defaultPrevented: boolean;
  }> = {},
) {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  a.setAttribute("target", "_blank");
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  const span = document.createElement("span");
  span.textContent = "file";
  a.appendChild(span);
  document.body.appendChild(a);
  return {
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    target: span as EventTarget,
    ...click,
  };
}

function fileFor(
  href: string,
  attrs: Record<string, string> = {},
  env = HOME_SCREEN,
) {
  return homeScreenFileForClick(linkClick(href, attrs), env, BASE);
}

// The server's file routes, with their parameters filled in.
const FILE_ROUTES = ALL_ROUTES.filter(
  (r) => r.method === "GET" && r.path.endsWith("/:filename"),
).map((r) => r.path);
function fileUrl(route: string, filename: string): string {
  return route
    .replace(":filename", filename)
    .replace(/:[a-zA-Z]+/g, (p) => `${p.slice(1)}-1`);
}

describe("homeScreenFileForClick", () => {
  it("opens a file on each of the server's file routes", () => {
    // The enabling condition: the table has file routes to check.
    expect(FILE_ROUTES).toContain("/api/files/:id/:filename");
    expect(FILE_ROUTES).toContain("/api/members-chat/files/:filename");
    for (const route of FILE_ROUTES) {
      const src = fileUrl(route, "report.pdf");
      expect({ route, file: fileFor(src) }).toEqual({
        route,
        file: { src, name: "report.pdf", viewable: true },
      });
    }
  });

  it("opens the file path-relative, with its query and without its hash", () => {
    expect(fileFor("http://localhost/api/files/a1/r.pdf?v=2#page=3")).toEqual({
      src: "/api/files/a1/r.pdf?v=2",
      name: "r.pdf",
      viewable: true,
    });
  });

  it("acts only in the iPhone Home Screen app", () => {
    const pdf = "/api/files/a1/r.pdf";
    expect(fileFor(pdf)).not.toBeNull();
    // Older iOS has the same window with no back button.
    expect(fileFor(pdf, {}, { ...HOME_SCREEN, iosMajor: 15 })).not.toBeNull();
    for (const env of [
      { ios: true, standalone: false, iosMajor: 17 },
      { ios: false, standalone: true, iosMajor: null },
      { ios: false, standalone: false, iosMajor: null },
    ])
      expect({ env, file: fileFor(pdf, {}, env) }).toEqual({ env, file: null });
  });

  it("leaves a click with a modifier, another button or a handled click", () => {
    const pdf = "/api/files/a1/r.pdf";
    expect(homeScreenFileForClick(linkClick(pdf), HOME_SCREEN, BASE)).not.toBe(
      null,
    );
    for (const click of [
      { button: 1 },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { defaultPrevented: true },
    ])
      expect({
        click,
        file: homeScreenFileForClick(
          linkClick(pdf, {}, click),
          HOME_SCREEN,
          BASE,
        ),
      }).toEqual({ click, file: null });
  });

  it("leaves a download link to the share sheet's own handler", () => {
    expect(fileFor("/api/files/a1/r.pdf", { download: "r.pdf" })).toBeNull();
    expect(fileFor("/api/files/a1/r.pdf?download=r.pdf")).toBeNull();
  });

  it("leaves a link to another host", () => {
    for (const href of [
      "https://other.test/api/files/a1/r.pdf",
      "//other.test/api/files/a1/r.pdf",
      "http://localhost:8080/api/files/a1/r.pdf",
      "https://localhost/api/files/a1/r.pdf",
      "http://app.localhost/api/files/a1/r.pdf",
    ])
      expect({ href, file: fileFor(href) }).toEqual({ href, file: null });
  });

  it("leaves an office link that is not a file route", () => {
    for (const href of [
      "/api/agents/a1/file?path=r.pdf",
      "/api/files/a1",
      "/api/apps/hello",
      "/rooms/r1/r.pdf",
      "/tasks/abc",
      "/r.pdf",
      "/api/files/a1/sub/r.pdf",
    ])
      expect({ href, file: fileFor(href) }).toEqual({ href, file: null });
  });

  it("leaves an image to the lightbox", () => {
    for (const href of [
      "/api/files/a1/shot.png",
      "/api/images/a1/photo.JPG",
      "/api/members-chat/files/diagram.svg",
    ])
      expect({ href, file: fileFor(href) }).toEqual({ href, file: null });
  });

  it("leaves a click outside a link, or on a link with no href", () => {
    const span = document.createElement("span");
    document.body.appendChild(span);
    const bare = document.createElement("a");
    bare.textContent = "no href";
    document.body.appendChild(bare);
    for (const target of [span, bare])
      expect(
        homeScreenFileForClick(
          {
            button: 0,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            altKey: false,
            defaultPrevented: false,
            target,
          },
          HOME_SCREEN,
          BASE,
        ),
      ).toBeNull();
  });

  it("shows the link's data-file-name, else the name in the path", () => {
    expect(
      fileFor("/api/files/a1/1712-ab.pdf", {
        "data-file-name": "Q3 report.pdf",
      })?.name,
    ).toBe("Q3 report.pdf");
    expect(fileFor("/api/files/a1/my%20notes.txt")?.name).toBe("my notes.txt");
    // A broken escape does not throw: the raw name shows.
    expect(fileFor("/api/files/a1/100%25%zz.txt")?.name).toBeTruthy();
  });

  it("opens in the viewer only a type the server names, from the stored name", () => {
    for (const name of ["r.pdf", "n.txt", "page.html", "README.md", "clip.mp4"])
      expect({
        name,
        viewable: fileFor(`/api/files/a1/${name}`)?.viewable,
      }).toEqual({ name, viewable: true });
    for (const name of ["bundle.zip", "Makefile", "data.tar.gz", "x.docx"])
      expect({
        name,
        viewable: fileFor(`/api/files/a1/${name}`)?.viewable,
      }).toEqual({ name, viewable: false });
    // The server sends the content type of the stored name: the shown name
    // does not decide.
    expect(
      fileFor("/api/files/a1/abc.zip", { "data-file-name": "report.pdf" })
        ?.viewable,
    ).toBe(false);
    expect(
      fileFor("/api/files/a1/abc.pdf", { "data-file-name": "report" })
        ?.viewable,
    ).toBe(true);
  });
});
