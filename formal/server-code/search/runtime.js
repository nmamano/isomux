// runtime.js: what the engine normally does out of sight, as plain code inside each copy: promises, the job queue, timers, weak collections.
// instrument.ts puts this text in front of a model's code, so the state of all this is as visible as the model's own.
/* eslint-disable no-undef, @typescript-eslint/no-unused-vars -- instrument.ts gives the other names, and models use these */
var __jobs = [],
  __soon = [],
  __zero = [],
  __lost = [];
var __state = Symbol("state"),
  __value = Symbol("value"),
  __react = Symbol("reactions"),
  __heard = Symbol("handled");
function __run() {
  var turns = 0;
  for (;;) {
    while (__jobs.length > 0) {
      var job = __jobs.shift();
      job();
      if (++turns > 200000) __refuse("a step does not end: 200,000 jobs");
    }
    if (__soon.length === 0 && __zero.length === 0) break;
    var timer = (__soon.length > 0 ? __soon : __zero).shift(); // setImmediate first, then the timers with no delay
    if (timer.live) {
      timer.live = false;
      timer.run.apply(undefined, timer.args);
    }
  }
  for (var i = 0; i < __lost.length; i++)
    if (!__lost[i][__heard]) __unheard(__lost[i][__value]);
  __lost = [];
}
function __resolvers(promise) {
  var done = false;
  return {
    resolve: function (value) {
      if (done) return;
      done = true;
      __resolve(promise, value);
    },
    reject: function (error) {
      if (done) return;
      done = true;
      __settle(promise, 2, error);
    },
  };
}
function __resolve(promise, value) {
  if (value === promise) {
    __settle(
      promise,
      2,
      new TypeError("A promise cannot be resolved with itself."),
    );
    return;
  }
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    __settle(promise, 1, value);
    return;
  }
  __native(value);
  var then;
  try {
    then = value.then;
  } catch (e) {
    __caught(e);
    __settle(promise, 2, e);
    return;
  }
  if (typeof then !== "function") {
    __settle(promise, 1, value);
    return;
  }
  __jobs.push(function () {
    var on = __resolvers(promise);
    try {
      then.call(value, on.resolve, on.reject);
    } catch (e) {
      __caught(e);
      on.reject(e);
    }
  });
}
function __settle(promise, state, value) {
  var list = promise[__react];
  if (state === 2) __caught(value); // also what an async function threw
  promise[__state] = state;
  promise[__value] = value;
  promise[__react] = null;
  if (state === 2 && !promise[__heard]) __lost.push(promise);
  for (var i = 0; i < list.length; i++) __later(list[i], state, value);
}
function __later(reaction, state, value) {
  __jobs.push(function () {
    var run = state === 1 ? reaction.good : reaction.bad,
      out;
    if (run === undefined) {
      if (state === 1) __resolve(reaction.next, value);
      else __settle(reaction.next, 2, value);
      return;
    }
    try {
      out = run(value);
    } catch (e) {
      __caught(e);
      __settle(reaction.next, 2, e);
      return;
    }
    __resolve(reaction.next, out);
  });
}
function __blank() {
  var p = Object.create(Promise.prototype);
  p[__state] = 0;
  p[__value] = undefined;
  p[__react] = [];
  p[__heard] = false;
  return p;
}
function Promise(run) {
  if (!(this instanceof Promise))
    throw new TypeError("calling Promise constructor without new is invalid");
  if (typeof run !== "function")
    throw new TypeError("Promise constructor takes a function argument");
  this[__state] = 0;
  this[__value] = undefined;
  this[__react] = [];
  this[__heard] = false;
  var on = __resolvers(this);
  try {
    run(on.resolve, on.reject);
  } catch (e) {
    __caught(e);
    on.reject(e);
  }
}
Promise.prototype.then = function (good, bad) {
  var next = __blank(),
    reaction = {
      next: next,
      good: typeof good === "function" ? good : undefined,
      bad: typeof bad === "function" ? bad : undefined,
    };
  if (this[__state] === 0) this[__react].push(reaction);
  else __later(reaction, this[__state], this[__value]);
  this[__heard] = true;
  return next;
};
Promise.prototype.catch = function (bad) {
  return this.then(undefined, bad);
};
Promise.prototype.finally = function (run) {
  if (typeof run !== "function") return this.then(run, run);
  return this.then(
    function (value) {
      return Promise.resolve(run()).then(function () {
        return value;
      });
    },
    function (error) {
      return Promise.resolve(run()).then(function () {
        throw error;
      });
    },
  );
};
Object.defineProperty(Promise.prototype, Symbol.toStringTag, {
  value: "Promise",
  configurable: true,
});
Promise.resolve = function (value) {
  if (value instanceof Promise) return value;
  var p = __blank();
  __resolve(p, value);
  return p;
};
Promise.reject = function (error) {
  var p = __blank();
  __settle(p, 2, error);
  return p;
};
Promise.withResolvers = function () {
  var p = __blank(),
    on = __resolvers(p);
  return { promise: p, resolve: on.resolve, reject: on.reject };
};
Promise.try = function (run) {
  var args = Array.prototype.slice.call(arguments, 1);
  return new Promise(function (go) {
    go(run.apply(undefined, args));
  });
};
function __together(list, one) {
  // one(slot, resolve, reject, got, left): what each member does; the answer is an array in the order of the list.
  return new Promise(function (go, no) {
    var all = Array.from(list),
      got = [],
      left = { n: all.length };
    if (left.n === 0) one(-1, go, no, got, left);
    all.forEach(function (member, i) {
      got[i] = undefined;
      one(i, go, no, got, left, Promise.resolve(member));
    });
  });
}
Promise.all = function (list) {
  return __together(list, function (i, go, no, got, left, member) {
    if (i < 0) return go(got);
    member.then(function (value) {
      got[i] = value;
      if (--left.n === 0) go(got);
    }, no);
  });
};
Promise.allSettled = function (list) {
  return __together(list, function (i, go, no, got, left, member) {
    if (i < 0) return go(got);
    member.then(
      function (value) {
        got[i] = { status: "fulfilled", value: value };
        if (--left.n === 0) go(got);
      },
      function (error) {
        got[i] = { status: "rejected", reason: error };
        if (--left.n === 0) go(got);
      },
    );
  });
};
Promise.race = function (list) {
  return __together(list, function (i, go, no, got, left, member) {
    if (i >= 0) member.then(go, no);
  });
};
Promise.any = function (list) {
  return __together(list, function (i, go, no, got, left, member) {
    if (i < 0) return no(new AggregateError(got, ""));
    member.then(go, function (error) {
      got[i] = error;
      if (--left.n === 0) no(new AggregateError(got, ""));
    });
  });
};
function queueMicrotask(run) {
  __jobs.push(function () {
    run();
  });
}
// A timer with no delay runs before the step ends. A longer one never comes by itself: a model that needs it makes a step for it.
function __Timer(run, args, live) {
  this.run = run;
  this.args = args;
  this.live = live;
}
__Timer.prototype.ref = function () {
  return this;
};
__Timer.prototype.unref = function () {
  return this;
};
__Timer.prototype.hasRef = function () {
  return this.live;
};
function setImmediate(run) {
  var t = new __Timer(run, Array.prototype.slice.call(arguments, 1), true);
  __soon.push(t);
  return t;
}
function setTimeout(run, ms) {
  if (ms > 0) {
    __note("delayed timers never fire");
    return new __Timer(null, null, false);
  }
  var t = new __Timer(run, Array.prototype.slice.call(arguments, 2), true);
  __zero.push(t);
  return t;
}
function setInterval() {
  __note("delayed timers never fire");
  return new __Timer(null, null, false);
}
function clearTimeout(timer) {
  if (timer) timer.live = false;
}
var clearInterval = clearTimeout,
  clearImmediate = clearTimeout;
// Weak collections: the key of a state counts an entry only while something else still reaches its key (copy.ts), as nobody can ask for the others.
var __in = Symbol("in");
function WeakMap(rows) {
  this[__in] = __weak(new Map(rows));
}
WeakMap.prototype.get = function (key) {
  return this[__in].get(key);
};
WeakMap.prototype.set = function (key, value) {
  this[__in].set(key, value);
  return this;
};
WeakMap.prototype.has = function (key) {
  return this[__in].has(key);
};
WeakMap.prototype.delete = function (key) {
  return this[__in].delete(key);
};
function WeakSet(rows) {
  this[__in] = __weak(new Set(rows));
}
WeakSet.prototype.add = function (key) {
  this[__in].add(key);
  return this;
};
WeakSet.prototype.has = function (key) {
  return this[__in].has(key);
};
WeakSet.prototype.delete = function (key) {
  return this[__in].delete(key);
};
function WeakRef(target) {
  this[__in] = target;
}
WeakRef.prototype.deref = function () {
  return this[__in];
};
function FinalizationRegistry() {}
FinalizationRegistry.prototype.register = function () {};
FinalizationRegistry.prototype.unregister = function () {};
function Proxy() {
  __refuse("Proxy");
}
// The engine would keep our functions and run them later, out of sight.
function MessageChannel() {
  __refuse("MessageChannel");
}
function BroadcastChannel() {
  __refuse("BroadcastChannel");
}
function Worker() {
  __refuse("Worker");
}
var global = globalThis,
  process = __process;
[
  ["Promise", Promise],
  ["queueMicrotask", queueMicrotask],
  ["setImmediate", setImmediate],
  ["setTimeout", setTimeout],
  ["setInterval", setInterval],
  ["clearTimeout", clearTimeout],
  ["clearInterval", clearTimeout],
  ["clearImmediate", clearTimeout],
  ["WeakMap", WeakMap],
  ["WeakSet", WeakSet],
  ["WeakRef", WeakRef],
  ["Proxy", Proxy],
  ["MessageChannel", MessageChannel],
  ["BroadcastChannel", BroadcastChannel],
  ["Worker", Worker],
  ["global", globalThis],
  ["globalThis", globalThis],
  ["process", process],
  ["console", console],
].forEach(function (row) {
  globalThis[row[0]] = row[1];
});
// The place of a loop over a Map or a Set is what it has taken so far; the engine keeps it out of sight, so it stands here too.
function __walk(inner, source) {
  this.inner = inner;
  this.source = source;
  this.taken = [];
  this.over = false;
}
__walk.prototype.next = function () {
  var r = this.inner().next();
  if (r.done) {
    if (__engineIterator(this.source)) __walking(this.source, null);
    this.over = true;
    this.source = null;
    this.taken = [];
  } else this.taken.push(this.source instanceof Map ? r.value[0] : r.value);
  return r;
};
var __lib = {
  __values: function (o) {
    if (Array.isArray(o) && o[Symbol.iterator] === Array.prototype.values) {
      var i = 0;
      return {
        next: function () {
          if (o && i >= o.length) o = undefined;
          return { value: o && o[i++], done: !o };
        },
      };
    }
    if (typeof o === "string") return __lib.__values(Array.from(o));
    if (__plainRows(o)) {
      var w = new __walk(__hide(o[Symbol.iterator]()), o);
      __walking(o, w);
      return w;
    }
    var m = o != null && o[Symbol.iterator];
    if (m) {
      var it = m.call(o);
      return __engineIterator(it) ? new __walk(__hide(it), it) : it;
    }
    if (o && typeof o.length === "number")
      return __lib.__values(Array.prototype.slice.call(o));
    throw new TypeError("Object is not iterable.");
  },
  __read: function (o, n) {
    var m = o[Symbol.iterator];
    if (!m) return o;
    var i = m.call(o),
      r,
      out = [];
    try {
      while ((n === void 0 || n-- > 0) && !(r = i.next()).done)
        out.push(r.value);
    } finally {
      if (r && !r.done && i.return) i.return();
    }
    if (r && r.done && __engineIterator(o)) __walking(o, null);
    return out;
  },
  __extends: function (d, b) {
    if (typeof b !== "function" && b !== null)
      throw new TypeError(
        "Class extends value " + String(b) + " is not a constructor or null",
      );
    Object.setPrototypeOf(d, b === null ? Function.prototype : b);
    d.prototype = Object.create(b === null ? null : b.prototype, {
      constructor: { value: d, writable: true, configurable: true },
    });
  },
};
// The parent's constructor on a new object: a class of the engine (Error, Map, Array) must make the object itself.
function __superCall(parent, self) {
  return __superApply(parent, self, Array.prototype.slice.call(arguments, 2));
}
function __superApply(parent, self, args) {
  return __made(parent)
    ? parent.apply(self, args)
    : Reflect.construct(
        parent,
        Array.prototype.slice.call(args),
        self.constructor,
      );
}
function __now() {
  if (typeof modelClock === "object" && modelClock) return modelClock.now;
  __note("still clock");
  return 1;
}
function __half() {
  __note("random fixed");
  return 0.5;
}
function __early(name) {
  throw new ReferenceError(
    "Cannot access '" + name + "' before initialization.",
  );
}
function __noNew(name) {
  throw new TypeError(
    "Cannot call a class constructor " + name + " without |new|",
  );
}
function __length(fn, n) {
  Reflect.defineProperty(fn, "length", { value: n, configurable: true });
  return fn;
}
