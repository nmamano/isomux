import { describe, expect, test } from "bun:test";
import { AGENT_ROUTE_REFERENCE_TOPICS } from "../../server/agent-reference.ts";
import { ALL_ROUTES, API_ROUTES } from "../../server/routes/table.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { humanizeIsomuxRequest } from "./isomux-curl-humanize.ts";
import { describeIsomuxRoute } from "./isomux-curl-labels.ts";
import { parseIsomuxCurl } from "./isomux-curl.ts";

const EN = translatorFor("en");

// The path an agent really calls: a label row that holds a ":param" name
// matches the template and never a real request.
function realPath(template: string): string {
  return template.replace(/:\w+/g, "x1");
}

describe("office route labels", () => {
  test("every route on an agent reference page has text on its card", () => {
    const routes = API_ROUTES.filter(
      (route) => route.opId in AGENT_ROUTE_REFERENCE_TOPICS,
    );
    expect(routes.length).toBeGreaterThan(0);
    const bare: string[] = [];
    for (const { method, path, opId } of routes) {
      const req = parseIsomuxCurl(
        `curl -s -X ${method} "localhost:4000${realPath(path)}"`,
      );
      expect(req, `${method} ${path} (${opId}) gets no card`).not.toBeNull();
      // The card's own rule (IsomuxCurlHeader): the sentence, else the label.
      if (!humanizeIsomuxRequest(EN, req!) && !req!.actionKey)
        bare.push(`${method} ${path} (${opId})`);
    }
    expect(
      bare,
      "these cards show the raw path: add a row to ROUTE_LABELS (isomux-curl-labels.ts)",
    ).toEqual([]);
  });

  test("a label row that names a route also matches its real paths", () => {
    const dead = ALL_ROUTES.filter(
      ({ method, path }) =>
        describeIsomuxRoute(method, path) !==
        describeIsomuxRoute(method, realPath(path)),
    ).map(({ method, path }) => `${method} ${path}`);
    expect(
      dead,
      'a ROUTE_LABELS row holds a ":param" name: write "*" in its place',
    ).toEqual([]);
  });
});
