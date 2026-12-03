import type { Interpreter } from "@alchemy.run/formal-effect/Interpreter";
import * as Smt from "@alchemy.run/formal-effect/Smt";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as Effect from "effect/Effect";

type V = Value.V;
type Eval<A> = Value.Eval<A>;

// A list of a model that a proof knows only part of: the items a step touches,
// and the rest. A rule that adds up, counts or asks something of every item is
// read on the known items, and what the rest comes to is one input: the same
// input before the step and after it, because the step did not touch the rest.

/**
 * The part of a list a proof does not look into, by what was done to it: the
 * other instances of an aggregate, the events an instance recorded before the
 * step, and each of those mapped, filtered and flattened by the code.
 */
export interface Tail {
  readonly key: string;
  /** The part holds events a rewrite has since changed: what it held, each as the rewrite leaves it. */
  readonly rewrite?: Rewriting;
  /**
   * Any one item of the part, under a name: its inputs are the run's, and
   * what is assumed of them is what holds of every item of the part. With it
   * a proof can speak of "some other item": the one a rule fails on, or the
   * one that makes a rule hold.
   */
  readonly sample?: (name: string) => Eval<Sample>;
}

/** One item of a part a proof does not look into, and what holds of it for being there. */
export interface Sample {
  readonly value: V;
  /** What is so of the item if there is one: a part that was filtered holds only what passed. */
  readonly facts: ReadonlyArray<string>;
}

/** A rewrite of events, as far as a proof needs to know what it does to a list of them. */
export interface Rewriting {
  readonly name: string;
  /** Whether a function gives for each event what it gives for the event rewritten. */
  readonly same: (fn: V, site: Value.Site) => Eval<boolean>;
  /** Whether it leaves one event for each event it found. */
  readonly keeps: boolean;
  /** The same, of the rows a projection holds of the events: each row with its event rewritten. */
  readonly rows: Rewriting | undefined;
}

/** What a list of the model holds: the items a proof knows, and the parts it does not. */
interface Held {
  readonly items: ReadonlyArray<V>;
  readonly tails: ReadonlyArray<Tail>;
}

const held = new WeakMap<object, Held>();

/** The list a value is, when it is one of these. */
const heldBy = (value: V): Held | undefined =>
  value._tag === "Obj" ? held.get(value.fields) : undefined;

/** The place of an item in a list of the model: the rest has places the proof does not know. */
export const PLACE: V = { _tag: "Opaque", what: "the place of an item in a list of the model" };

const identities = new WeakMap<object, number>();
let made = 0;
const identity = (value: object): string => {
  let known = identities.get(value);
  if (known === undefined) {
    known = made++;
    identities.set(value, known);
  }
  return `#${known}`;
};

/** Every name written under a node: more than the ones it reads from around it, never fewer. */
const namesIn = (node: unknown, into: Set<string>): void => {
  if (Array.isArray(node)) {
    for (const item of node) namesIn(item, into);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const typed = node as { readonly type?: unknown; readonly name?: unknown };
  if (typed.type === "Identifier" && typeof typed.name === "string") into.add(typed.name);
  for (const value of Object.values(node)) namesIn(value, into);
};

/**
 * A value as text: two values with the same text are the same to any code
 * that reads them. A function is where it is written and what it holds from
 * around it. Past a depth the text is its own, so that nothing unlike is
 * taken for the same.
 */
export const show = (value: V, depth: number): string => {
  if (depth > 8) return `?${made++}`;
  switch (value._tag) {
    case "Num":
      return `${value.value}`;
    case "Str":
      return JSON.stringify(value.value);
    case "Bool":
      return `${value.value}`;
    case "Null":
      return "null";
    case "Undef":
      return "undefined";
    case "Term":
      return `<${value.term.sort} ${value.term.text}>`;
    case "Arr":
      return `[${value.items.map((item) => show(item, depth + 1)).join(",")}]`;
    case "Obj": {
      const list = held.get(value.fields);
      if (list)
        return `list(${list.items.map((item) => show(item, depth + 1)).join(",")};${list.tails
          .map((tail) => tail.key)
          .join(";")})`;
      return `{${Object.keys(value.fields)
        .map((key) => `${key}:${show(value.fields[key]!, depth + 1)}`)
        .join(",")}}${value.brand ? identity(value.brand) : ""}`;
    }
    case "Fn":
      return fnKey(value, depth + 1);
    default:
      return identity(value);
  }
};

/** A function the code gave a list: where it is written, and each value it holds from around it. */
export const fnKey = (fn: V, depth = 0): string => {
  if (fn._tag !== "Fn") return identity(fn);
  const names = new Set<string>();
  namesIn(fn.node, names);
  const closed: Array<string> = [];
  for (const name of [...names].sort())
    for (let scope = fn.env.scope as Value.Scope | undefined; scope; scope = scope.parent) {
      const value = scope.variables.get(name);
      if (value === undefined) continue;
      closed.push(`${name}=${show(value, depth + 1)}`);
      break;
    }
  return `fn@${fn.env.module.path}:${String(fn.node.start)}(${closed.join(",")})`;
};

/** The inputs that stand for what the rest of a list comes to, by run and by what was asked of it. */
const summaries = new WeakMap<Value.Run, Map<string, Smt.Term>>();

/** What the rest of a list comes to under one question: one input, however often it is asked. */
const summary = (run: Value.Run, key: string, sort: Smt.Sort): Smt.Term => {
  let known = summaries.get(run);
  if (!known) {
    known = new Map();
    summaries.set(run, known);
  }
  let term = known.get(key);
  if (!term) {
    term = run.constant(`rest#${known.size}`, sort);
    known.set(key, term);
  }
  return term;
};

const native = (name: string, call: (args: ReadonlyArray<V>, site: Value.Site) => Eval<V>): V => ({
  _tag: "Native",
  name,
  call,
});

/** A number as the solver writes a real one: `undefined` for anything else. */
const number = (value: V): string | undefined =>
  value._tag === "Num" && Number.isFinite(value.value)
    ? Smt.real(value.value).text
    : value._tag === "Term" && value.term.sort === "Int"
      ? `(to_real ${value.term.text})`
      : value._tag === "Term" && value.term.sort === "Real"
        ? value.term.text
        : undefined;

/**
 * A list of the model with `items` the proof knows and `tails` it does not.
 * It has what a rule asks of a list: `map`, `filter`, `flatMap`, `concat`,
 * `every`, `some`, `reduce` that adds, and `length`. Anything else is code the prover
 * does not read.
 */
export const make = (
  interpreter: Interpreter,
  items: ReadonlyArray<V>,
  tails: ReadonlyArray<Tail>,
): V => {
  /** The part as it is read where the rewrite matters: other than it was. */
  const rewritten = (tail: Tail): string =>
    tail.rewrite ? `${tail.key}.rewritten(${tail.rewrite.name})` : tail.key;
  /**
   * Each part after `map`, `filter` or `flatMap`. Where the function gives for
   * a rewritten event what it gave for the event, the rewrite makes no
   * difference to what comes of it. A filter keeps the events themselves,
   * so what it keeps is still rewritten.
   */
  const over = (
    name: "map" | "filter" | "flatMap",
    fn: V,
    site: Value.Site,
  ): Eval<ReadonlyArray<Tail>> =>
    Effect.gen(function* () {
      const made: Array<Tail> = [];
      for (const tail of tails) {
        const same = tail.rewrite ? yield* tail.rewrite.same(fn, site) : true;
        const sample = tail.rewrite ? undefined : tail.sample;
        made.push({
          key: `${same ? tail.key : rewritten(tail)}.${name}(${fnKey(fn)})`,
          ...(same && name === "filter" && tail.rewrite ? { rewrite: tail.rewrite } : {}),
          // An item of what `map` gives is the function of an item; of what `filter`
          // keeps, an item the function holds of.
          ...(sample && name === "map"
            ? {
                sample: (label: string) =>
                  Effect.gen(function* () {
                    const item = yield* sample(label);
                    return {
                      value: yield* interpreter.call(fn, [item.value, PLACE], site),
                      facts: item.facts,
                    };
                  }),
              }
            : sample && name === "filter"
              ? {
                  sample: (label: string) =>
                    Effect.gen(function* () {
                      const item = yield* sample(label);
                      const truth = yield* interpreter.truth(
                        yield* interpreter.call(fn, [item.value, PLACE], site),
                        site,
                      );
                      return {
                        value: item.value,
                        facts: [...item.facts, typeof truth === "boolean" ? String(truth) : truth],
                      };
                    }),
                }
              : {}),
        });
      }
      return made;
    });
  const fields: Record<string, V> = {
    map: native("map", ([fn], site) =>
      Effect.gen(function* () {
        const out: Array<V> = [];
        for (const item of items) out.push(yield* interpreter.call(fn!, [item, PLACE], site));
        return make(interpreter, out, yield* over("map", fn!, site));
      }),
    ),
    filter: native("filter", ([fn], site) =>
      Effect.gen(function* () {
        const out: Array<V> = [];
        for (const item of items)
          if (yield* interpreter.decide(yield* interpreter.call(fn!, [item, PLACE], site), site))
            out.push(item);
        return make(interpreter, out, yield* over("filter", fn!, site));
      }),
    ),
    flatMap: native("flatMap", ([fn], site) =>
      Effect.gen(function* () {
        const out: Array<V> = [];
        const rest: Array<Tail> = [...(yield* over("flatMap", fn!, site))];
        for (const item of items) {
          const gave = yield* interpreter.call(fn!, [item, PLACE], site);
          const list = heldBy(gave);
          if (list) {
            out.push(...list.items);
            rest.push(...list.tails);
          } else if (gave._tag === "Arr") out.push(...gave.items);
          else
            return yield* Value.notTranslated(site, "flatMap is given something that is no list");
        }
        return make(interpreter, out, rest);
      }),
    ),
    // One list after another: what each holds, known and not.
    concat: native("concat", (others, site) =>
      Effect.gen(function* () {
        const out: Array<V> = [...items];
        const rest: Array<Tail> = [...tails];
        for (const other of others) {
          const list = heldBy(other);
          if (list) {
            out.push(...list.items);
            rest.push(...list.tails);
          } else if (other._tag === "Arr") out.push(...other.items);
          else return yield* Value.notTranslated(site, "concat is given something that is no list");
        }
        return make(interpreter, out, rest);
      }),
    ),
    every: native("every", ([fn], site) => all(fn!, site, "every")),
    some: native("some", ([fn], site) => all(fn!, site, "some")),
    reduce: native("reduce", ([fn, start], site) =>
      Effect.gen(function* () {
        let sum: V = start ?? Value.undef;
        for (const item of items) sum = yield* interpreter.call(fn!, [sum, item, PLACE], site);
        if (tails.length === 0) return sum;
        const run = interpreter.current.run;
        // What the function adds for an item of each part, where it adds something that
        // turns on the item: the part then comes to one number for each such function.
        const shares: Array<string> = [];
        const plain: Array<Tail> = [];
        for (const tail of tails) {
          const adds = tail.sample && !tail.rewrite ? yield* addedBy(tail, fn!, site) : undefined;
          if (adds === undefined) plain.push(tail);
          else {
            const answer = summary(run, `${tail.key}.sum{${adds}}`, "Real").text;
            note(run, { part: tail.key, kind: "sum", fn: fn!, site, answer, sample: tail.sample! });
            shares.push(answer);
          }
        }
        if (plain.length === 0) {
          const whole = number(sum);
          if (whole === undefined)
            return yield* Value.notTranslated(
              site,
              "reduce over a list of the model adds up something that is not a number",
            );
          return Value.term("Real", `(+ ${whole} ${shares.join(" ")})`);
        }
        // The rest adds up to one number only where the function adds each item on.
        // Whether it adds is asked on whole numbers, which the prover adds exactly.
        const so = summary(run, `adds:${fnKey(fn!)}:so far`, "Int");
        const one = summary(run, `adds:${fnKey(fn!)}:one`, "Int");
        const added = yield* interpreter.call(
          fn!,
          [{ _tag: "Term", term: so }, { _tag: "Term", term: one }, PLACE],
          site,
        );
        const total = number(sum);
        if (
          added._tag !== "Term" ||
          added.term.text !== `(+ ${so.text} ${one.text})` ||
          total === undefined
        )
          return yield* Value.notTranslated(
            site,
            "reduce over a list of the model does something other than add each item on",
          );
        // The rest may hold numbers that are not whole: what it adds up to is any number.
        return Value.term(
          "Real",
          `(+ ${[total, ...shares, ...plain.map((tail) => summary(run, `${rewritten(tail)}.sum`, "Real").text)].join(" ")})`,
        );
      }),
    ),
  };
  /**
   * What a function given to `reduce` adds for any one item of a part, as
   * text: for each way through it, what the item has to be and what is added.
   * Two functions with the same text add the same for every item, so the part
   * comes to the same under both. `undefined` where it does something other
   * than add, or the prover does not read it.
   */
  const addedBy = (tail: Tail, fn: V, site: Value.Site): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const outer = interpreter.current.run;
      const lines: Array<string> = [];
      try {
        let prefix: ReadonlyArray<number> | undefined = [];
        let paths = 0;
        while (prefix) {
          if (++paths > 64) return undefined;
          const run = new Value.Run(prefix);
          interpreter.current.run = run;
          const so = run.constant("so far", "Int");
          const line = yield* Effect.gen(function* () {
            const item = yield* tail.sample!("any");
            const gave = yield* interpreter.call(
              fn,
              [{ _tag: "Term", term: so }, item.value, PLACE],
              site,
            );
            if (gave._tag !== "Term" || misreads.has(run)) return undefined;
            const adds =
              gave.term.text === so.text
                ? "0"
                : gave.term.text.startsWith(`(+ ${so.text} `)
                  ? gave.term.text.slice(so.text.length + 4, -1)
                  : undefined;
            if (adds === undefined || adds.includes(so.text)) return undefined;
            return `${[...run.conditions, ...item.facts].join(" ")} => ${adds}`;
          }).pipe(
            Effect.catchTags({
              // No item takes this way through it.
              Infeasible: () => Effect.succeed(""),
              Rejected: () => Effect.succeed(undefined),
              NotTranslated: () => Effect.succeed(undefined),
            }),
          );
          if (line === undefined) return undefined;
          if (line !== "") lines.push(line);
          prefix = Value.nextPrefix(run.taken);
        }
        return lines.sort().join(" | ");
      } finally {
        interpreter.current.run = outer;
      }
    });
  /** Whether the function holds of every item, or of some: of the rest, one input says. */
  const all = (fn: V, site: Value.Site, name: "every" | "some"): Eval<V> =>
    Effect.gen(function* () {
      const run = interpreter.current.run;
      const parts: Array<string> = [];
      for (const item of items) {
        const truth = yield* interpreter.truth(
          yield* interpreter.call(fn, [item, PLACE], site),
          site,
        );
        parts.push(typeof truth === "boolean" ? String(truth) : truth);
      }
      for (const tail of tails) {
        const same = tail.rewrite ? yield* tail.rewrite.same(fn, site) : true;
        const answer = summary(
          run,
          `${same ? tail.key : rewritten(tail)}.${name}(${fnKey(fn)})`,
          "Bool",
        ).text;
        if (tail.sample && !tail.rewrite)
          note(run, { part: tail.key, kind: name, fn, site, answer, sample: tail.sample });
        parts.push(answer);
      }
      const [first] = parts;
      return Value.term(
        "Bool",
        first === undefined
          ? String(name === "every")
          : parts.length === 1
            ? first
            : `(${name === "every" ? "and" : "or"} ${parts.join(" ")})`,
      );
    });
  // How many it holds: the ones the proof knows, and however many the rest is.
  Object.defineProperty(fields, "length", {
    enumerable: true,
    get: (): V => {
      if (tails.length === 0) return Value.num(items.length);
      const run = interpreter.current.run;
      const counts = tails.map((tail) => {
        const count = summary(
          run,
          `${tail.rewrite && !tail.rewrite.keeps ? rewritten(tail) : tail.key}.length`,
          "Int",
        );
        run.assume(`(>= ${count.text} 0)`);
        return count.text;
      });
      return Value.term("Int", `(+ ${items.length} ${counts.join(" ")})`);
    },
  });
  // Anything else an array has, the rest would have a say in, and the proof does not
  // know what: reading it stops the proof. A name no array has is not there, as on one.
  const guarded = new Proxy(fields, {
    get: (target, key, receiver) => {
      if (typeof key === "string" && Object.hasOwn(target, key))
        return Reflect.get(target, key, receiver) as V;
      if (typeof key === "symbol" || key in Array.prototype || /^-?\d+$/.test(key))
        misreads.set(interpreter.current.run, `${String(key)} of a list of the model`);
      return undefined;
    },
    has: (target, key) => {
      if (typeof key === "string" && Object.hasOwn(target, key)) return true;
      if (typeof key === "symbol" || key in Array.prototype || /^-?\d+$/.test(key))
        misreads.set(interpreter.current.run, `${String(key)} of a list of the model`);
      return false;
    },
  });
  held.set(guarded, { items, tails });
  return Value.obj(guarded);
};

/** What a rule asked of a part it could not look into: whether a function holds of every item, or of some. */
interface Asked {
  readonly part: string;
  /** With `sum`: what the items come to under a function that adds something for each. */
  readonly kind: "every" | "some" | "sum";
  readonly fn: V;
  readonly site: Value.Site;
  /** The input that says: a boolean, or for a sum the number. */
  readonly answer: string;
  /** Where it was asked: in what a proof assumes, in what it has to show, or in both. */
  readonly sides: Set<Side>;
  readonly sample: (name: string) => Eval<Sample>;
}

const asked = new WeakMap<Value.Run, Array<Asked>>();

/** What a proof is reading the rules for: what it assumes, or what it has to show. */
export type Side = "assumed" | "shown";

const sides = new WeakMap<Value.Run, Side>();

/**
 * Say which a run is reading the rules for from here. An answer is tied to an
 * item only where that can help: "not every" in what is to be shown, "some"
 * in what is assumed. The others would only add ways through the proof.
 */
export const reading = (run: Value.Run, side: Side): void => void sides.set(run, side);

/** Note what a rule asked of a part, once for each answer, with the side it was asked on. */
const note = (run: Value.Run, one: Omit<Asked, "sides">): void => {
  const known = asked.get(run) ?? [];
  const side = sides.get(run) ?? "shown";
  const before = known.find((other) => other.answer === one.answer);
  if (before) before.sides.add(side);
  else known.push({ ...one, sides: new Set([side]) });
  asked.set(run, known);
};

/**
 * Say what follows from what the rules asked of the parts a proof does not
 * look into. Each answer is an input, and by itself says nothing. Here it is
 * tied to an item:
 *
 * - "not every item" means there is one the function fails on;
 * - "some item" means there is one it holds of;
 * - and each of those items is in the part, so whatever was said of every
 *   item, or of none, is so of it.
 *
 * Only consequences are assumed: a path stays one that can happen. It is
 * called once every rule has been read on the model before and after.
 */
export const close = (interpreter: Interpreter): Eval<void> =>
  Effect.gen(function* () {
    const run = interpreter.current.run;
    const known = [...(asked.get(run) ?? [])];
    const holds = (fn: V, item: V, site: Value.Site): Eval<string> =>
      Effect.gen(function* () {
        const made = yield* interpreter.truth(
          yield* interpreter.call(fn, [item, PLACE], site),
          site,
        );
        return typeof made === "boolean" ? String(made) : made;
      });
    const and = (parts: ReadonlyArray<string>): string =>
      parts.length === 0 ? "true" : parts.length === 1 ? parts[0]! : `(and ${parts.join(" ")})`;
    /** What a function given to `reduce` adds for an item: `undefined` where it does not add. */
    const adds = (fn: V, item: V, site: Value.Site, name: string): Eval<string | undefined> =>
      Effect.gen(function* () {
        const so = run.constant(`${name}.so far`, "Int");
        const gave = yield* interpreter.call(fn, [{ _tag: "Term", term: so }, item, PLACE], site);
        if (gave._tag !== "Term") return undefined;
        if (gave.term.text === so.text) return "0";
        const added = gave.term.text.startsWith(`(+ ${so.text} `)
          ? gave.term.text.slice(so.text.length + 4, -1)
          : undefined;
        return added === undefined || added.includes(so.text) ? undefined : added;
      });
    /** The item each answer speaks of, and the condition under which there is one. */
    const items: Array<{ readonly one: Asked; readonly item: Sample; readonly there: string }> = [];
    const tie = (ones: ReadonlyArray<Asked>): Eval<void> =>
      Effect.gen(function* () {
        for (const one of ones) {
          // "Every item" that is assumed, and "some item" that is to be shown, need no item of their own.
          if (one.kind === "every" && !one.sides.has("shown")) continue;
          if (one.kind === "some" && !one.sides.has("assumed")) continue;
          const name = `item#${items.length}`;
          const there =
            one.kind === "sum"
              ? `(not (= ${one.answer} 0.0))`
              : one.kind === "every"
                ? Smt.not(one.answer)
                : one.answer;
          // Whether there is such an item is a side of the path: where there is none, nothing
          // more is read, and where no input allows one, the path is not taken.
          if (!(yield* interpreter.branch(there))) continue;
          const item = yield* one.sample(name);
          if (one.kind === "sum") {
            // It comes to something: some item adds something.
            const added = yield* adds(one.fn, item.value, one.site, name);
            if (added === undefined) continue;
            run.assume(and([...item.facts, `(not (= ${added} 0))`]));
            items.push({ one, item, there: "true" });
            continue;
          }
          const said = yield* holds(one.fn, item.value, one.site);
          run.assume(and([...item.facts, one.kind === "every" ? Smt.not(said) : said]));
          items.push({ one, item, there: "true" });
        }
      });
    yield* tie(known);
    // What follows is said of what is assumed.
    sides.set(run, "assumed");
    for (const one of known)
      for (const other of items) {
        if (other.one === one || other.one.part !== one.part || one.kind === "sum") continue;
        // What was said of every item, where it is assumed; of none, where it is to be shown.
        if (one.kind === "every" && !one.sides.has("assumed")) continue;
        if (one.kind === "some" && !one.sides.has("shown")) continue;
        const said = yield* holds(one.fn, other.item.value, one.site);
        run.assume(
          one.kind === "every"
            ? `(=> (and ${other.there} ${one.answer}) ${said})`
            : `(=> (and ${other.there} ${Smt.not(one.answer)}) ${Smt.not(said)})`,
        );
      }
    // Saying those of each item asked more, of other parts: each new answer is tied to an
    // item of its own, once, and no further.
    yield* tie((asked.get(run) ?? []).filter((one) => !known.includes(one)));
  });

const misreads = new WeakMap<Value.Run, string>();

/**
 * What a run read of a list of the model that the proof has no answer for:
 * an item by its place, or a function of arrays other than the ones `make`
 * gives. `undefined` when it read nothing of the kind.
 */
export const misread = (run: Value.Run): string | undefined => misreads.get(run);

/** Take back what a run read that a proof has no answer for: what read it is left out of the proof. */
export const forget = (run: Value.Run): void => void misreads.delete(run);

/**
 * Something of the model a proof has no answer for, under `key` of `fields`:
 * reading it stops the proof, and `what` says what was read.
 */
export const unknown = (
  interpreter: Interpreter,
  fields: Record<string, V>,
  key: string,
  what: string,
): void => {
  Object.defineProperty(fields, key, {
    enumerable: true,
    get: (): V => {
      misreads.set(interpreter.current.run, what);
      return Value.undef;
    },
  });
};
