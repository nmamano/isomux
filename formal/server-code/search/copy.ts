// copy.ts: one running copy of a model, and its whole state as one text: each value that the top level reaches, what each function holds, promises and
// jobs. The text says only what it can read: anything else ends in a Refusal, never in a guess.
import { createRequire } from "node:module";
import type { Built } from "./instrument.ts";
export class Refusal extends Error {}
type Rec = {
  site: number;
  get?: () => unknown[];
  maker: boolean;
  tag?: string;
};
const refuse = (what: string): never => {
  throw new Refusal(what);
};
const recs = new WeakMap<object, Rec>(),
  odd = new WeakSet<object>(),
  hidden = new WeakMap<object, string>();
export const notes = new Set<string>();
let frozenWrite = false,
  plainRun = false,
  unheard: string | null = null;
const plainProto = Object.prototype,
  arrayProto = Array.prototype;
// The functions and prototypes of the engine: they hold nothing of a model.
const engine = new Map<unknown, string>();
const NativePromise = globalThis.Promise,
  nativeThen = NativePromise.prototype.then;
const learn = (o: any, name: string, deep: number) => {
  if (
    (typeof o !== "object" && typeof o !== "function") ||
    o === null ||
    engine.has(o)
  )
    return;
  if (o === globalThis || (typeof o === "function" && recs.has(o))) return;
  engine.set(o, name);
  if (deep === 0) return;
  for (const k of Reflect.ownKeys(o)) {
    let d;
    try {
      d = Object.getOwnPropertyDescriptor(o, k)!;
    } catch {
      continue;
    }
    for (const v of [d.value, d.get, d.set])
      if (
        typeof v === "function" ||
        (typeof v === "object" && v !== null && (k === "prototype" || deep > 2))
      )
        learn(v, name + "." + String(k), deep - 1);
  }
};
for (const k of Object.getOwnPropertyNames(globalThis)) {
  let v;
  try {
    v = (globalThis as any)[k];
  } catch {
    continue;
  }
  learn(v, k, 3);
}
const strictArgs = (function () {
    "use strict";
    // eslint-disable-next-line prefer-rest-params -- the engine's own object is what this looks at
    return arguments;
  })(),
  thrower = Object.getOwnPropertyDescriptor(strictArgs, "callee")?.get;
if (thrower) engine.set(thrower, "thrower");
const AsyncIter = (globalThis as any).AsyncIterator?.prototype;
if (AsyncIter) engine.set(AsyncIter, "AsyncIterator.prototype");
// The kinds of the engine whose inside the text can say.
const readable = new Map<object, string>([
  [Object.prototype, ""],
  [Array.prototype, "A"],
  [Map.prototype, "M"],
  [Set.prototype, "S"],
  [Date.prototype, "D"],
  [RegExp.prototype, "R"],
  [ArrayBuffer.prototype, "b"],
  [DataView.prototype, "v"],
  [Buffer.prototype, "B"],
  [Function.prototype, "f"],
]);
for (const E of [
  Error,
  TypeError,
  RangeError,
  SyntaxError,
  ReferenceError,
  EvalError,
  URIError,
  AggregateError,
])
  readable.set(E.prototype, "E" + E.name);
for (const T of [
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
])
  readable.set(T.prototype, "t" + T.name);
if ((globalThis as any).Iterator)
  readable.set((globalThis as any).Iterator.prototype, "I");
if (AsyncIter) readable.set(AsyncIter, "a");
const weak = new WeakSet<object>(),
  iterators = new Set<unknown>(
    [
      [].values(),
      new Map().entries(),
      new Set().values(),
      ""[Symbol.iterator](),
      "a".matchAll(/a/g),
      ...(([] as any).values().map ? [[].values().map((x: unknown) => x)] : []),
    ].map((x) => Object.getPrototypeOf(x)),
  );
for (const p of iterators) engine.set(p, "an iterator");
const held = (
  fn: any,
  site: number,
  get?: () => unknown[],
  name?: string,
  maker = false,
) => {
  recs.set(fn, { site, get, maker });
  if (name)
    Object.defineProperty(fn, "name", { value: name, configurable: true });
  return fn;
};
const accessors = (
  o: any,
  list: [string, "get" | "set", number, (() => unknown[])?][],
) => {
  odd.add(o);
  for (const [k, kind, site, get] of list)
    recs.set(Object.getOwnPropertyDescriptor(o, k)![kind]!, {
      site,
      get,
      maker: false,
    });
  return o;
};
const define = (o: any, k: PropertyKey, d: PropertyDescriptor) => {
  if (privates.has(k))
    return Object.defineProperty(o, k, { ...d, enumerable: false });
  if (!(d.enumerable && d.configurable && d.writable && !odd.has(o)))
    odd.add(o);
  return Object.defineProperty(o, k, d);
};
const defineAll = (o: any, d: any) => {
  odd.add(o);
  return Object.defineProperties(o, d);
};
// A write to a frozen constant: the engine throws; a catch of the code could hide it, so each catch asks here.
const wrote = (e: unknown) =>
  e instanceof TypeError &&
  /readonly property|a constant changes|not extensible|unconfigurable|[Uu]nable to delete|Cannot (assign|define|delete|add|redefine)|non-?configurable|frozen/i.test(
    e.message,
  );
// The server catches many errors and only logs them. An error that says that the world of the model misses something must not stay unseen.
const MISSING =
  /is not in the model|is not a function|is not a constructor|is not defined|(undefined|null) is not an object/;
let unmet: string | null = null;
const caught = (e: unknown) => {
  if (e instanceof Refusal) throw e;
  if (e instanceof Error && MISSING.test(e.message)) unmet ??= e.message;
  if (!plainRun && wrote(e)) frozenWrite = true;
};
// Calls that fail or answer without an error: on an object that only this search froze, the answer would be wrong.
const mineFrozen = (o: any) =>
  !plainRun &&
  o !== null &&
  (typeof o === "object" || typeof o === "function") &&
  ours.has(o);
const ours = new WeakSet<object>();
const asks = (name: string) => {
  const [a, f] = name.split("."),
    real = (globalThis as any)[a][f];
  const ask = (o: any, ...rest: any[]) => {
    if (mineFrozen(o)) frozenWrite = true;
    if (f === "defineProperty") odd.add(o);
    return real(o, ...rest);
  };
  engine.set(ask, name);
  return ask;
};
engine.set(define, "define");
engine.set(defineAll, "defineAll"); // the code can keep them in a variable
const createWith = (p: any, d?: any) => {
  const o = d === undefined ? Object.create(p) : Object.create(p, d);
  if (d !== undefined) odd.add(o);
  return o;
};
engine.set(createWith, "createWith");
// Private fields: a symbol that no list of enumerable names shows, and an error where the object has no such field.
const privates = new Set<PropertyKey>(),
  privateName = (label: string) => {
    const s = Symbol(label);
    privates.add(s);
    return s;
  };
const own = (o: any, k: symbol) => {
  if (
    o === null ||
    (typeof o !== "object" && typeof o !== "function") ||
    !(k in o)
  )
    throw new TypeError("Cannot access invalid private field");
  return o;
};
const bind = Function.prototype.bind;
Function.prototype.bind = function (this: any, self: any, ...args: any[]) {
  // eslint-disable-next-line @typescript-eslint/no-this-alias -- the bound function keeps it
  const target = this,
    out = bind.apply(target, [self, ...args] as any);
  recs.set(out, {
    site: -1,
    get: () => [target, self, ...args],
    maker: false,
    tag: "bind",
  });
  return out;
} as any;
let inside = false; // a copy runs: the engine must not keep its functions
const keeps = (o: any, name: string, what: string) => {
  const old = o?.[name];
  if (typeof old !== "function") return;
  o[name] = function (this: any, ...args: any[]) {
    if (inside && args.some((x) => typeof x === "function" && recs.has(x)))
      refuse(what + " keeps a function of the model");
    return old.apply(this, args);
  };
};
for (const k of ["finally", "catch"])
  keeps(NativePromise.prototype, k, "a promise of the engine");
for (const k of ["on", "once", "addListener", "prependListener", "nextTick"])
  keeps(process, k, "process." + k);
keeps(EventTarget.prototype, "addEventListener", "an event of the engine");
keeps(Array, "fromAsync", "Array.fromAsync");
keeps(globalThis, "reportError", "reportError");
NativePromise.prototype.then = function (this: any, a: any, b: any) {
  if (
    inside &&
    ((typeof a === "function" && recs.has(a)) ||
      (typeof b === "function" && recs.has(b)))
  )
    refuse("a promise of the engine carries the model's code");
  return nativeThen.call(this, a, b);
} as any;
// A loop over a Map or a Set stands after the members that it took and that nobody deleted since: a member that is deleted and added again comes again.
const walks = new WeakMap<object, Set<any>>();
// An iterator of the engine that came to its end stays there: nothing of it can come back. One that did not end is refused, as its place cannot be read.
const ended = new WeakSet<object>();
const walking = (source: object, walk: any) => {
  if (!walk) {
    ended.add(source);
    return;
  }
  let s = walks.get(source);
  if (!s) walks.set(source, (s = new Set()));
  for (const w of s) if (w.over) s.delete(w);
  s.add(walk);
};
for (const C of [Map, Set]) {
  const del = C.prototype.delete,
    clear = C.prototype.clear;
  C.prototype.delete = function (this: any, k: any) {
    const s = walks.get(this);
    if (s)
      for (const w of s) {
        const i = w.taken.findIndex(
          (x: any) => Object.is(x, k) || (x === 0 && k === 0),
        );
        if (i >= 0) w.taken.splice(i, 1);
      }
    return del.call(this, k);
  } as any;
  C.prototype.clear = function (this: any) {
    const s = walks.get(this);
    if (s) for (const w of s) w.taken.length = 0;
    clear.call(this);
  } as any;
  engine.set(C.prototype.delete, C.name + ".delete");
  engine.set(C.prototype.clear, C.name + ".clear");
}
const locked = () => {
  throw new TypeError("a constant changes");
};
const sharedIds = new Map<object, number>();
const lock = (v: any) => {
  if (v instanceof Map)
    for (const k of ["set", "delete", "clear"])
      Object.defineProperty(v, k, { value: locked });
  else
    for (const k of ["add", "delete", "clear"])
      Object.defineProperty(v, k, { value: locked });
};
const frozen = (v: any): any => {
  if (v === null || typeof v !== "object" || sharedIds.has(v)) return v;
  sharedIds.set(v, sharedIds.size);
  if (v instanceof Map || v instanceof Set) {
    for (const [k, x] of v.entries()) {
      frozen(k);
      frozen(x);
    }
    lock(v);
  } else for (const k of Object.keys(v)) frozen(v[k]);
  ours.add(v);
  return Object.freeze(v);
};
const quoted = new Map<string, string>();
const q = (s: string) => {
  let t = quoted.get(s);
  if (t === undefined) {
    t = JSON.stringify(s);
    if (quoted.size < 50000) quoted.set(s, t);
  }
  return t;
};
const known = new Map<symbol, string>(
  Reflect.ownKeys(Symbol).flatMap((k) =>
    typeof (Symbol as any)[k] === "symbol"
      ? [[(Symbol as any)[k], String(k)] as [symbol, string]]
      : [],
  ),
);
const NOT_STATE = new Set<PropertyKey>([
  "stack",
  "line",
  "column",
  "sourceURL",
  "originalLine",
  "originalColumn",
]);
const FN = new Set<PropertyKey>([
  "length",
  "name",
  "prototype",
  "arguments",
  "caller",
]);
type Fixed = Map<unknown, string>;
const write = (
  roots: [string, () => unknown][],
  fixed: Fixed | null,
  lines: boolean,
): string => {
  const ids = new Map<unknown, number>(),
    later: any[] = [];
  let out = "";
  const props = (v: any, keys: readonly PropertyKey[], slow: boolean) => {
    out += "{";
    for (const k of keys) {
      if (typeof k === "symbol") {
        see(k);
      } else out += q(k as string);
      out += ":";
      if (!slow) {
        see(v[k]);
        out += ",";
        continue;
      }
      const d = Object.getOwnPropertyDescriptor(v, k)!;
      out += (d.enumerable ? "" : "h") + (d.configurable ? "" : "c");
      if (d.get || d.set) {
        out += "get";
        see(d.get);
        out += "set";
        see(d.set);
      } else {
        out += d.writable ? "" : "w";
        see(d.value);
      }
      out += ",";
    }
    out += "}";
  };
  const rest = (v: any, keys: readonly PropertyKey[]) => {
    if (keys.length > 0) props(v, keys, true);
  };
  // What an object is: its parent object, unless it is the common one of its kind.
  const parent = (v: any, common: object | null) => {
    const p = Object.getPrototypeOf(v);
    if (p === common) return;
    if (p === null) {
      out += "n";
      return;
    }
    const kind = readable.get(p);
    if (kind !== undefined) {
      out += "^" + kind;
      return;
    }
    if (ended.has(v)) {
      out += "^end";
      return;
    }
    if (engine.has(p)) refuse("an object of the engine: " + engine.get(p));
    out += "^";
    see(p);
  };
  const see = (v: any): void => {
    switch (typeof v) {
      case "string":
        out += q(v);
        return;
      case "number":
        out += Object.is(v, -0) ? "-0" : v;
        return;
      case "boolean":
        out += v ? "t" : "f";
        return;
      case "undefined":
        out += "u";
        return;
      case "bigint":
        out += v + "n";
        return;
      case "symbol": {
        const w = known.get(v) ?? Symbol.keyFor(v);
        if (w !== undefined) {
          out += (known.has(v) ? "s=" : "s") + q(w);
          return;
        }
        const id = ids.get(v);
        if (id !== undefined) {
          out += "@" + id;
          return;
        }
        ids.set(v, ids.size);
        out += "s*" + q(v.description ?? "");
        return;
      }
    }
    if (v === null) {
      out += "N";
      return;
    }
    if (fixed !== null) {
      const mark = sharedIds.get(v);
      if (mark !== undefined) {
        out += "C" + mark;
        return;
      }
      const name = fixed.get(v);
      if (name !== undefined) {
        out += "T" + name;
        return;
      }
    }
    const id = ids.get(v);
    if (id !== undefined) {
      out += "@" + id;
      return;
    }
    if (typeof v === "function") {
      const r = recs.get(v);
      if (!r) {
        const e = engine.get(v);
        if (e === undefined) {
          const h = hidden.get(v);
          if (h === undefined)
            refuse(
              "a function that the search did not make: " +
                (v.name || "no name"),
            );
          out += h;
          return;
        }
        out += "e" + q(e);
        return;
      }
      ids.set(v, ids.size);
      out += "F" + (r.tag ?? r.site);
      if (r.get) {
        out += "(";
        for (const x of r.get()) {
          see(x);
          out += ",";
        }
        out += ")";
      }
      const own = Reflect.ownKeys(v).filter(
        (k) => !FN.has(k) || (odd.has(v) && (k === "name" || k === "length")),
      );
      if (own.length > 0) props(v, own, true);
      if (r.maker || Object.hasOwn(v, "prototype")) {
        const p = v.prototype;
        if (
          p &&
          !fixed?.has(p) &&
          (Reflect.ownKeys(p).length !== 1 ||
            Object.getPrototypeOf(p) !== plainProto ||
            !Object.isExtensible(p) ||
            p.constructor !== v ||
            odd.has(p))
        ) {
          out += "~";
          see(p);
        }
        if (Object.getPrototypeOf(v) !== Function.prototype) {
          out += "<";
          see(Object.getPrototypeOf(v));
        }
      }
      if (!Object.isExtensible(v)) out += "z";
      return;
    }
    ids.set(v, ids.size);
    if (hidden.has(v)) {
      out += hidden.get(v);
      return;
    }
    if (weak.has(v)) {
      out += "W";
      later.push(v);
      return;
    }
    const keys = Reflect.ownKeys(v);
    if (!Object.isExtensible(v)) out += Object.isFrozen(v) ? "zz" : "z";
    if (Array.isArray(v)) {
      out += "[";
      parent(v, arrayProto);
      if (
        keys.length === v.length + 1 &&
        (v.length === 0 || keys[v.length - 1] === String(v.length - 1)) &&
        !odd.has(v)
      ) {
        for (let i = 0; i < v.length; i++) {
          see(v[i]);
          out += ",";
        }
        out += "]";
        return;
      }
      out += v.length + ";";
      props(
        v,
        keys.filter((k) => k !== "length"),
        true,
      );
      out += "]";
      return;
    }
    if (v instanceof Map) {
      out += "M" + v.size;
      parent(v, Map.prototype);
      out += "{";
      for (const [k, x] of Map.prototype.entries.call(v)) {
        see(k);
        out += ":";
        see(x);
        out += ",";
      }
      out += "}";
      rest(v, keys);
      return;
    }
    if (v instanceof Set) {
      out += "S" + v.size;
      parent(v, Set.prototype);
      out += "{";
      for (const x of Set.prototype.values.call(v)) {
        see(x);
        out += ",";
      }
      out += "}";
      rest(v, keys);
      return;
    }
    if (ArrayBuffer.isView(v)) {
      out += "V";
      parent(v, null);
      out += `${v.byteOffset},${v.byteLength},`;
      if (v.buffer.byteLength > 4096 && v.byteLength < v.buffer.byteLength)
        refuse("a part of a large shared buffer");
      see(v.buffer);
      rest(
        v,
        v instanceof DataView
          ? keys
          : keys.filter(
              (k) =>
                typeof k === "symbol" ||
                String(Number(k)) !== k ||
                !(Number(k) < (v as any).length),
            ),
      );
      return;
    }
    if (v instanceof ArrayBuffer) {
      parent(v, ArrayBuffer.prototype);
      const bytes = Buffer.from(v).toString("base64");
      out += `b${v.byteLength}:${bytes};`;
      rest(v, keys);
      return;
    }
    if (v instanceof Date) {
      out += "D" + v.getTime();
      parent(v, Date.prototype);
      rest(v, keys);
      return;
    }
    if (v instanceof RegExp) {
      out += "R" + q(v.source) + v.flags + "," + v.lastIndex;
      parent(v, RegExp.prototype);
      rest(
        v,
        keys.filter((k) => k !== "lastIndex"),
      );
      return;
    }
    if (v instanceof Error) {
      out += "E";
      parent(v, null);
      rest(
        v,
        keys.filter((k) => !NOT_STATE.has(k)),
      );
      return;
    }
    parent(v, plainProto);
    let listed = Object.keys(v).length;
    for (const k of keys) if (typeof k === "symbol") listed++;
    props(
      v,
      keys,
      odd.has(v) ||
        listed !== keys.length ||
        (!Object.isExtensible(v) && !Object.isFrozen(v)),
    );
  };
  for (const [name, get] of roots) {
    out += lines ? "\n" + name + "=" : ";";
    see(get());
  }
  // Entries of weak collections: only those whose key is reached, in the order in which the keys were; a value can reach more keys.
  const told = new Map<any, Set<unknown>>();
  for (let more = later.length > 0; more;) {
    more = false;
    for (let i = 0; i < later.length; i++) {
      const m = later[i],
        done = told.get(m) ?? new Set();
      told.set(m, done);
      const rows = [...m.keys()]
        .filter((k: unknown) => !done.has(k))
        .map(
          (k: any) =>
            [
              ids.get(k) ??
                (typeof k === "symbol" ||
                (fixed !== null && (sharedIds.has(k) || fixed.has(k))) ||
                engine.has(k)
                  ? -1
                  : NaN),
              k,
            ] as [number, any],
        )
        .filter((r) => !Number.isNaN(r[0]))
        .sort((x, y) => x[0] - y[0]);
      for (const [, k] of rows) {
        done.add(k);
        more = true;
        out += (lines ? "\nweak" : "|") + i + ":";
        see(k);
        if (m instanceof Map) {
          out += ">";
          see(m.get(k));
        }
      }
    }
  }
  return out;
};
const quiet: any = {
  log() {},
  warn() {},
  error() {},
  info() {},
  debug() {},
  trace() {},
  table() {},
  dir() {},
  assert() {},
  time() {},
  timeEnd() {},
  group() {},
  groupEnd() {},
  count() {},
};
/** For trace.ts: what the code writes to the console. */
export const speak = () => {
  for (const k of ["log", "warn", "error", "info"]) {
    const say = (...words: unknown[]) =>
      console.log(
        `  console.${k}:`,
        ...words.map((word) => (word instanceof Error ? word.message : word)),
      );
    quiet[k] = say;
    hidden.set(say, "console." + k);
  }
};
hidden.set(quiet, "console");
for (const k in quiet) hidden.set(quiet[k], "console." + k);
const require = createRequire(import.meta.url),
  asked = (name: string) => {
    const m = require(name);
    learn(m, "module " + name, 3);
    return m;
  };
engine.set(asked, "require");
export type Copy = {
  model: any;
  take: (name: string, args: unknown[]) => string;
  key: () => string;
  dump: () => string;
};
export const flags = {
  reset: () => {
    frozenWrite = false;
    unheard = null;
    unmet = null;
  },
  frozenWrite: () => frozenWrite,
  unheard: () => unheard,
  unmet: () => unmet,
};
export const loader = (b: Built, plain = false) => {
  plainRun = plain;
  const main = new Function(
    "__frozen",
    "__held",
    "__accessors",
    "__define",
    "__defineAll",
    "__caught",
    "__refuse",
    "__note",
    "__unheard",
    "__native",
    "__hide",
    "__plainRows",
    "__made",
    "__weak",
    "__walking",
    "__engineIterator",
    "__asks",
    "__createWith",
    "__private",
    "__own",
    `"use strict";\n${b.shared}\nreturn function (exports, require, module, globalThis, __process, console) {\n${b.code}\n};`,
  );
  const shown = (e: unknown) => {
    unheard ??= e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  };
  const native = (v: any) => {
    if (v instanceof NativePromise) refuse("a promise of the engine");
  };
  const hide = (inner: any) => {
    const f = () => inner;
    hidden.set(f, "inner");
    return f;
  };
  const rows = (o: any) =>
    (o instanceof Map && o[Symbol.iterator] === Map.prototype.entries) ||
    (o instanceof Set && o[Symbol.iterator] === Set.prototype.values);
  const made = main(
    frozen,
    held,
    accessors,
    define,
    defineAll,
    caught,
    refuse,
    (n: string) => {
      notes.add(n);
    },
    shown,
    native,
    hide,
    rows,
    (f: any) => recs.has(f),
    (m: object) => {
      weak.add(m);
      return m;
    },
    walking,
    (it: any) => {
      const p = it && Object.getPrototypeOf(it);
      return iterators.has(p);
    },
    asks,
    createWith,
    privateName,
    own,
  );
  const fixable = new Set<string>();
  let first = true;
  // Does this function hold a name that changes? By its place in the text, so asked once.
  const soft = new Map<number, boolean>();
  const changes = (r: Rec) => {
    let x = soft.get(r.site);
    if (x === undefined) {
      x = /__call\d+[\],]/.test(r.get?.toString() ?? "");
      soft.set(r.site, x);
    }
    return x;
  };
  return (): Copy => {
    const module: any = { exports: {} },
      own = Object.create(globalThis),
      con: any = { ...quiet },
      proc: any = Object.create(process);
    proc.env = {}; // nothing of this shell in a state
    inside = true;
    try {
      made(module.exports, asked, module, own, proc, con);
      module.__run();
    } finally {
      inside = false;
    }
    const all = Object.entries(module.__roots as Record<string, () => unknown>),
      fixed: Fixed = new Map();
    // Freeze the constants of this copy, all that they reach. The first copy decides which names can be constants at all.
    const freeze = (
      v: any,
      name: string,
      seen: Map<unknown, string>,
    ): boolean => {
      if (
        v === null ||
        (typeof v !== "object" && typeof v !== "function") ||
        sharedIds.has(v) ||
        engine.has(v) ||
        hidden.has(v) ||
        fixed.has(v) ||
        seen.has(v)
      )
        return true;
      const r = typeof v === "function" ? recs.get(v) : undefined;
      if (typeof v === "function") {
        if (!r || changes(r)) return false;
      } else if (!(
        v instanceof Map ||
        v instanceof Set ||
        v instanceof RegExp ||
        Array.isArray(v) ||
        [plainProto, null].includes(Object.getPrototypeOf(v))
      ))
        return false;
      if (v instanceof RegExp && (v.global || v.sticky)) return false;
      if ((v instanceof Map || v instanceof Set) && v.size === 0) return false;
      seen.set(v, name + "." + seen.size);
      if (v instanceof Map)
        for (const [k, x] of v) {
          if (!freeze(k, name, seen) || !freeze(x, name, seen)) return false;
        }
      else if (v instanceof Set)
        for (const x of v) {
          if (!freeze(x, name, seen)) return false;
        }
      if (r?.get)
        for (const x of r.get()) if (!freeze(x, name, seen)) return false;
      for (const k of Reflect.ownKeys(v)) {
        if (typeof v === "function" && FN.has(k)) continue;
        const d = Object.getOwnPropertyDescriptor(v, k)!;
        if (d.get || d.set || !d.enumerable) return false;
        if (!freeze(d.value, name, seen)) return false;
      }
      return true;
    };
    // The same walk for the later copies: what the first one allowed is allowed (the text is the same, and nothing ran but the text).
    const again = (v: any, name: string, seen: Map<unknown, string>): void => {
      if (
        v === null ||
        (typeof v !== "object" && typeof v !== "function") ||
        sharedIds.has(v) ||
        seen.has(v) ||
        fixed.has(v) ||
        engine.has(v) ||
        hidden.has(v)
      )
        return;
      seen.set(v, name + "." + seen.size);
      if (typeof v === "function") {
        const r = recs.get(v);
        if (r?.get) for (const x of r.get()) again(x, name, seen);
        for (const k of Object.keys(v)) again(v[k], name, seen);
        return;
      }
      if (v instanceof Map)
        for (const [k, x] of v) {
          again(k, name, seen);
          again(x, name, seen);
        }
      else if (v instanceof Set) for (const x of v) again(x, name, seen);
      for (const k of Object.keys(v)) again(v[k], name, seen);
      for (const k of Object.getOwnPropertySymbols(v)) again(v[k], name, seen);
    };
    // Does a method hold something that the key would not show? Its own class, the parents of that and constants are shown.
    const holds = (x: any, f: any): boolean => {
      const r = recs.get(x);
      if (!r) return !engine.has(x);
      if (!r.get) return false;
      if (changes(r)) return true;
      return r.get().some((y) => {
        if (
          y === null ||
          (typeof y !== "object" && typeof y !== "function") ||
          fixed.has(y) ||
          sharedIds.has(y) ||
          engine.has(y)
        )
          return false;
        for (let p = f; p; p = Object.getPrototypeOf(p))
          if (p === y) return false;
        return true;
      });
    };
    const live: [string, () => unknown][] = [];
    if (plain) live.push(...all);
    else
      for (const [name, get] of all) {
        const may =
            (module.__fixed as Set<string>).has(name) &&
            (first || fixable.has(name)),
          seen = new Map<unknown, string>();
        if (
          may &&
          (first ? freeze(get(), name, seen) : (again(get(), name, seen), true))
        ) {
          for (const [v, n] of seen) {
            fixed.set(v, n);
            if (v instanceof Map || v instanceof Set) lock(v);
            ours.add(v as object);
            Object.freeze(v);
          }
          if (first) fixable.add(name);
        } else {
          if (may && !first)
            refuse("a constant that is not the same in each copy: " + name);
          live.push([name, get]);
        }
      }
    first = false;
    // The methods of the classes at the top: made once, then frozen.
    if (!plain)
      for (const [name, get] of live) {
        const f = get() as any;
        if (typeof f !== "function" || !recs.get(f)?.maker) continue;
        const p = f.prototype;
        if (!p || fixed.has(p)) continue;
        let good = true;
        for (const k of Reflect.ownKeys(p)) {
          const d = Object.getOwnPropertyDescriptor(p, k)!;
          for (const x of [d.value, d.get, d.set])
            if (
              x !== undefined &&
              x !== null &&
              (typeof x === "object" ||
                (typeof x === "function" && holds(x, f)))
            )
              good = false;
        }
        if (!good) continue;
        fixed.set(p, name + ".prototype");
      }
    const protos = plain
      ? []
      : [...fixed]
          .filter(([, n]) => n.endsWith(".prototype"))
          .map(([p]) => p as any);
    // Frozen last: a class can still be extended while the text loads.
    for (const p of protos) {
      for (const k of Reflect.ownKeys(p)) {
        const d = Object.getOwnPropertyDescriptor(p, k)!;
        for (const x of [d.value, d.get, d.set])
          if (typeof x === "function" && k !== "constructor") {
            ours.add(x);
            Object.freeze(x);
          }
      }
      ours.add(p);
      Object.freeze(p);
    }
    live.push(
      ["console", () => con],
      [
        "process",
        () => {
          const o: any = {};
          for (const k of Reflect.ownKeys(proc)) o[k] = proc[k];
          return o;
        },
      ],
    );
    live.push([
      "globalThis",
      () => {
        const o: any = {};
        for (const k of Reflect.ownKeys(own)) {
          const v = own[k];
          if (
            v !== own &&
            v !== proc &&
            v !== con &&
            !(typeof v === "function" && recs.has(v) && STAND_INS.has(k))
          )
            o[k] = v;
        }
        return o;
      },
    ]);
    const text = (lines: boolean) => {
      if (!module.__idle()) refuse("jobs are left after a step");
      return write(live, plain ? null : fixed, lines);
    };
    return {
      model: module.exports,
      take: (name, args) => {
        let e = "";
        inside = true;
        try {
          module.exports[name](...args);
        } catch (x) {
          if (x instanceof Refusal) throw x;
          caught(x);
          e = String(x).replaceAll("\n", " ").slice(0, 200);
        } finally {
          inside = false;
        }
        inside = true;
        try {
          module.__run();
        } finally {
          inside = false;
        }
        return e;
      },
      key: () => {
        const h = text(false);
        return (
          Bun.hash.wyhash(h, 1n).toString(36) +
          "." +
          Bun.hash.wyhash(h, 7n).toString(36)
        );
      },
      dump: () => text(true),
    };
  };
};
const STAND_INS = new Set<PropertyKey>([
  "MessageChannel",
  "BroadcastChannel",
  "Worker",
  "process",
  "console",
  "Promise",
  "queueMicrotask",
  "setImmediate",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "clearImmediate",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "Proxy",
  "global",
  "globalThis",
]);

// A function with no parameter and no clear type: a rule when it answers true or false on a fresh copy and changes nothing. Else the author must say.
export const settle = (b: Built, plain = false): Built => {
  if (b.unsure.length === 0 || b.refused.length > 0) return b;
  const fresh = loader(b, plain);
  for (const name of b.unsure) {
    const c = fresh(),
      before = c.key();
    let v;
    try {
      v = c.model[name]();
    } catch (e) {
      v = e;
    }
    if (typeof v === "boolean" && c.key() === before) b.rules.push(name);
    else
      b.refused.push(
        `${name} is a step or a rule? Write its return type, boolean or void`,
      );
  }
  b.unsure = [];
  return b;
};
