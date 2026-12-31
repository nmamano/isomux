// The secret proxy: the rules of one request, without its connections, its certificates and its bytes.
import type { Changes } from "../code.ts";
import { all, between, edit, exported, replaceFunction } from "../text.ts";
import { secrets } from "./secrets.ts";

/** One request on a terminated connection: the real text of its swap, its token fetch and its scrub patterns, out of serveTerminated. */
const request = (text: string) => {
  const swap = between(
    text,
    "      let swap = swapPlaceholders(",
    "      // The forwarded head: the client",
  ).replace("      // The forwarded head: the client", "");
  const patterns = between(
    text,
    "      const patterns =\n        tokens.size === 0",
    "      let response = await readHead(up.reader);",
  ).replace("      let response = await readHead(up.reader);", "");
  return `${text}
export async function modelRequest(state: State, exchanges: TokenCache, patternsOf: (state: State) => string[], host: string, method: string, headers: HeaderList, path: string, set: ConnectionSet): Promise<any> {
  const head = { headers };
  const where = { path };
  const fail = (status: number, _text: string) => ({ status });
  const events: ProxyEvents = { use: () => {} };
  const client = { end: (_response: unknown) => {} };
  const closeUpstream = () => {};
${swap.replace("        return;\n", "        return { status: 403 };\n")}${patterns}
  return { status: 200, headers: swap.headers, path: swap.path, patterns };
}
`;
};

export const proxy: Changes = {
  files: {
    ...secrets.files,
    "server/secret-proxy/proxy.ts": all(
      request,
      exported("deriveState", "terminates", "connectionSet"),
      // No certificates.
      edit([
        "    issuer: createLeafIssuer(\n      { certPem: snapshot.caCertPem, keyPem: snapshot.caKeyPem },\n      isTerminable,\n    ),\n",
        "    issuer: { isTerminable } as any,\n",
      ]),
    ),
    // A placeholder that names its input.
    "server/secret-proxy/placeholders.ts": replaceFunction(
      "base62",
      'function base62(_key: Buffer, input: string, _body: number): string {\n  return "PH." + input.replaceAll("\\0", ".").replace(":", ".");\n}',
    ),
    "server/routes/handlers/secrets.ts": edit([
      "\nconst mayWiden = (",
      "\nexport const mayWiden = (",
    ]),
  },
};
