// The plain-text form of a route that carries one block of text (RouteDef
// plainText). A text/plain body is the `text` field and each declared query
// parameter is one more field, so a caller sends a message with a quoted
// heredoc and no JSON escaping:
//
//   curl ... "localhost:4000/api/agents/<id>/messages?steer=1" \
//     -H 'Content-Type: text/plain' --data-binary @- <<'EOF'
//
// readPlainTextForm builds the same body object a JSON caller sends, before
// authorization, so guards, preconditions and handlers see one shape and
// every field rule stays in the handler.

import type {
  AskCreateReq,
  AskEditReq,
  AskReplyReq,
  ApiTokenInboxSendReq,
  SendMessageReq,
} from "./contract-shapes.ts";
import type { MessagingEditReq, MessagingReplyReq } from "./messaging.ts";

// `single`: one value stays a string; only a repeat makes the list.
export type PlainTextParamKind =
  "flag" | "string" | { readonly list: string; readonly single?: true };

// The query parameters of a plain-text route, keyed by request field: "flag"
// fills a boolean field (steer=1), "string" a string field, and {list: name}
// a string[] field from every name=<value> in the query (option=a&option=b).
// A lone empty name= gives [], so an edit can remove the list. A field that
// takes one name or a list (string | string[]) is a single list; so may be a
// flag whose route checks the exact value itself, with its own refusal code.
export type PlainTextParams<Req> = {
  readonly [K in Exclude<keyof Req, "text">]?: NonNullable<
    Req[K]
  > extends boolean
    ? "flag" | { readonly list: string; readonly single: true }
    : NonNullable<Req[K]> extends string
      ? "string"
      : NonNullable<Req[K]> extends string[]
        ? { readonly list: string }
        : NonNullable<Req[K]> extends string | string[]
          ? { readonly list: string; readonly single: true }
          : never;
};

// The query parameters of the plain-text routes. The route table and the
// chat's curl card (ui/log-view/isomux-curl.ts) both read these.
export const MESSAGE_PLAIN_TEXT_PARAMS = {
  steer: "flag",
  deliverAt: "string",
  clientMessageId: "string",
} as const satisfies PlainTextParams<SendMessageReq>;
// A reply to a messaging route: the body is the text; its files (file=
// repeats), Discord's channel and the message it answers go in the query.
export const MESSAGING_REPLY_PLAIN_TEXT_PARAMS = {
  channelId: "string",
  replyTo: "string",
  files: { list: "file" },
} as const satisfies PlainTextParams<MessagingReplyReq>;
// An edit of a message on a messaging route: the body is the new text.
export const MESSAGING_EDIT_PLAIN_TEXT_PARAMS =
  {} as const satisfies PlainTextParams<MessagingEditReq>;
export const INBOX_PLAIN_TEXT_PARAMS =
  {} as const satisfies PlainTextParams<ApiTokenInboxSendReq>;
// member= repeats for several members, and room=1 is the room (task
// 9461c464); both are lists here so the route refuses a bad value with its
// own code.
export const ASK_CREATE_PLAIN_TEXT_PARAMS = {
  member: { list: "member", single: true },
  room: { list: "room", single: true },
  page: { list: "page", single: true },
  link: "string",
  options: { list: "option" },
  recommended: "string",
  recommendedTag: "string",
  recommendedText: "string",
  automateText: "string",
  automateScope: "string",
  priority: "string",
  commands: { list: "command" },
  editFiles: { list: "editFile" },
  readFiles: { list: "readFile" },
} as const satisfies PlainTextParams<AskCreateReq>;
export const ASK_EDIT_PLAIN_TEXT_PARAMS = {
  link: "string",
  options: { list: "option" },
  recommended: "string",
  recommendedTag: "string",
  recommendedText: "string",
  automateText: "string",
  automateScope: "string",
  priority: "string",
  commands: { list: "command" },
  editFiles: { list: "editFile" },
  readFiles: { list: "readFile" },
} as const satisfies PlainTextParams<AskEditReq>;
// device is set by the chat's JSON body only; a text/plain caller has none.
export const ASK_REPLY_PLAIN_TEXT_PARAMS =
  {} as const satisfies PlainTextParams<AskReplyReq>;

export type PlainTextForm =
  // Not the plain-text form: parse the body as JSON, as for any route.
  | { kind: "json" }
  | { kind: "text"; body: Record<string, unknown> }
  | { kind: "error"; status: 422; code: "invalid_request"; message: string };

const invalid = (message: string): PlainTextForm => ({
  kind: "error",
  status: 422,
  code: "invalid_request",
  message,
});

export function isTextPlain(contentType: string): boolean {
  return contentType.split(";", 1)[0].trim().toLowerCase() === "text/plain";
}

type QueryPair = { name: string | null; value: string | null; raw: string };

// URLSearchParams decodes "+" as a space, which turns deliverAt=...+02:00
// into an invalid time. Split the query by hand and decode with
// decodeURIComponent, which keeps "+" literal. `name` or `value` is null when
// its percent-encoding is malformed; `value` is also null when there is no
// "=" (a bare "?steer").
function splitQuery(search: string): QueryPair[] {
  const pairs: QueryPair[] = [];
  for (const raw of search.replace(/^\?/, "").split("&")) {
    if (raw === "") continue;
    const eq = raw.indexOf("=");
    const name = decode(eq === -1 ? raw : raw.slice(0, eq));
    const value = eq === -1 ? null : decode(raw.slice(eq + 1));
    pairs.push({ name, value, raw });
  }
  return pairs;
}

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

// Today a JSON body reaches the handler whatever its Content-Type, and fetch()
// with a string body and no headers sends text/plain;charset=UTF-8. A caller
// that sends JSON that way keeps working: with no declared option in the
// query, a body that parses to a plain object with a string `text` takes the
// JSON path.
function isJsonMessage(rawBody: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return false;
  }
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    typeof (parsed as { text?: unknown }).text === "string"
  );
}

export function readPlainTextForm(
  params: Readonly<Record<string, PlainTextParamKind>>,
  contentType: string,
  search: string,
  rawBody: string,
): PlainTextForm {
  // Query name to field: the same name except for a list.
  const declared = new Map<
    string,
    { field: string; kind: PlainTextParamKind }
  >();
  for (const [field, kind] of Object.entries(params))
    declared.set(typeof kind === "string" ? field : kind.list, {
      field,
      kind,
    });
  const pairs = splitQuery(search);
  const options = pairs.filter((p) => p.name !== null && declared.has(p.name));

  if (!isTextPlain(contentType)) {
    // Options in the query belong to the text/plain form only. On a JSON,
    // form-encoded or untyped request they are refused, never merged with the
    // body and never ignored. Other query parameters stay ignored, as before.
    if (options.length > 0)
      return invalid(
        `Query parameter ${options[0].name} needs Content-Type: text/plain. With a JSON body, send it as a field.`,
      );
    return { kind: "json" };
  }
  if (options.length === 0 && isJsonMessage(rawBody)) return { kind: "json" };

  const accepted = [...declared.keys()].join(", ");
  const fields: Record<string, string | boolean | string[]> = {};
  for (const pair of pairs) {
    if (pair.name === null)
      return invalid(
        `Query parameter ${pair.raw} has malformed percent-encoding.`,
      );
    if (!declared.has(pair.name))
      return invalid(
        accepted
          ? `Unknown query parameter ${pair.name}. This route accepts: ${accepted}.`
          : `Unknown query parameter ${pair.name}. This route accepts no query parameters.`,
      );
    const { field, kind } = declared.get(pair.name)!;
    const isList = typeof kind !== "string";
    if (!isList && field in fields)
      return invalid(`Query parameter ${pair.name} appears more than once.`);
    if (kind === "flag") {
      if (pair.value !== "1" && pair.value !== "true")
        return invalid(`Use ${pair.name}=1 or ${pair.name}=true.`);
      fields[field] = true;
      continue;
    }
    if (pair.value === null)
      return invalid(
        pair.raw.includes("=")
          ? `Query parameter ${pair.name} has malformed percent-encoding.`
          : `Query parameter ${pair.name} needs a value.`,
      );
    if (isList) ((fields[field] ??= []) as string[]).push(pair.value);
    else fields[field] = pair.value;
  }
  // A lone empty list value (option=) is the empty list; a lone value of a
  // single list is that value.
  for (const [field, value] of Object.entries(fields)) {
    if (!Array.isArray(value) || value.length !== 1) continue;
    const kind = params[field];
    if (typeof kind !== "string" && kind.single) fields[field] = value[0];
    else if (value[0] === "") fields[field] = [];
  }

  // A heredoc ends the body with one line break the sender did not type.
  const text = rawBody.replace(/\r?\n$/, "");
  // A fixed key order (text, then the declared order), so equal requests give
  // equal idempotency fingerprints.
  const body: Record<string, unknown> = { text };
  for (const field of Object.keys(params))
    if (field in fields) body[field] = fields[field];
  return { kind: "text", body };
}
