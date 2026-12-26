// The shape of a row of REQUESTS, and what rows of several groups share.
import type {
  Caller,
  CallerName,
  Kind,
  Parent,
  Person,
  World,
} from "../request-id-world.ts";

// What a request is built from: the caller, Bob's items in the path, and a
// maker of his other items.
export interface Build {
  w: World;
  bob: Person;
  caller: Caller;
  params: Record<string, string>;
  parent: Parent;
  make: (kind: Kind, parent?: Parent) => Promise<string>;
}

// An answer other than the usual one, and why it is right.
export interface Answer {
  status: number | readonly number[];
  why: string;
  // The id is kept in a record of Bob's.
  keeps?: true;
  // The answer holds text of Carol's that Bob may read.
  shows?: true;
  // The request may change Carol's item.
  changes?: true;
  // Only for these callers.
  callers?: readonly CallerName[];
}

export type Own = Partial<Record<CallerName | "any", Answer>>;
type MakeBody = (b: Build) => unknown;
type MakeQuery = (
  b: Build,
) => Record<string, string> | Promise<Record<string, string>>;
// By field: the test that sends another member's id. For a field where the
// walk cannot tell the ids apart: Bob's own gets the same answer as Carol's.
type ProvenBy = Record<string, string>;
// One body or query of several, with what holds for it alone.
export interface Variant<Make = MakeBody> {
  build: Make;
  // The kind of a field that names another item here, null for no item.
  kinds?: Record<string, Kind | null>;
  // Path parameters of this body alone.
  params?: (
    b: Build,
  ) => Record<string, string> | Promise<Record<string, string>>;
  own?: Own;
  provenBy?: ProvenBy;
}

export interface RequestRow {
  // Bodies (or query strings) that succeed. Each id field of the route is in
  // one of them, with an item of Bob's.
  body?: MakeBody;
  bodies?: (MakeBody | Variant)[];
  // Fields that no caller of Bob's may send: each body, with Bob's own items,
  // is refused.
  closed?: { fields: readonly string[]; body: MakeBody; why: string }[];
  // Names the handler reads only to refuse them or to pass them on.
  alsoReads?: Record<string, string>;
  // The parts of the body that the handler copies ("the body" for all of
  // it), and what keeps an undeclared name of the copy from being read.
  copies?: Record<string, string>;
  provenBy?: ProvenBy;
  query?: MakeQuery;
  queries?: (MakeQuery | Variant<MakeQuery>)[];
  // Path parameters that are not a new item of the kind.
  params?: (
    b: Build,
  ) => Record<string, string> | Promise<Record<string, string>>;
  // By field: the answer to the id of Carol's item, when it is not 403 or 404.
  // "every path id": all of them Carol's at once.
  theirs?: Record<string, Answer | readonly Answer[]>;
  // By field: the answer to an id of no valid shape, when it is not a 4xx.
  malformed?: Record<string, Answer | readonly Answer[]>;
  // By caller, or for every caller: the answer to the request with Bob's own
  // items, when it is not 2xx.
  own?: Own;
  // The fields where an empty id means "none".
  blank?: readonly string[];
  // The walk does not call the route: it holds no id, and why it cannot run.
  skip?: string;
  // Ends something of Bob's that later routes need: the walk opens a new office
  // after it.
  reopen?: true;
}
export const text = { text: "bob text" };
export const file = (filename: string) => ({
  filename,
  originalName: filename,
  mediaType: "text/plain",
  size: 8,
});
export const upload = () => {
  const form = new FormData();
  form.append("file", new File(["bob text"], "up.txt", { type: "text/plain" }));
  return form;
};
export const VERSION = async (b: Build, at: string, key = "version") => {
  const res = await b.w.srv.http(at, { rawSessionId: b.bob.session });
  return ((await res.json()) as Record<string, unknown>)[key];
};
