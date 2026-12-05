import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/** The sorts the prover gives a TypeScript value. */
export type Sort = "Int" | "Real" | "Bool" | "String";

/** A formula or value in the solver's language (SMT-LIB text) and its sort. */
export interface Term {
  readonly sort: Sort;
  readonly text: string;
}

/** A symbol, quoted so any TypeScript name is one. */
export const symbol = (name: string): string =>
  `|${name.replaceAll("|", "_").replaceAll("\\", "_")}|`;

/** Each number that is not whole, as it was written out: the same few come again and again. */
const written = new Map<number, string>();

const digits = (n: number): string => {
  // A whole number a `number` holds exactly prints as its digits.
  if (Number.isSafeInteger(n)) return String(n);
  if (Number.isInteger(n)) return BigInt(n).toString();
  let text = written.get(n);
  if (text === undefined) {
    text = n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
    if (written.size >= REMEMBERED) written.clear();
    written.set(n, text);
  }
  return text;
};

export const int = (n: number): Term => ({
  sort: "Int",
  text: n < 0 ? `(- ${digits(-n)})` : digits(n),
});

/** A `bigint`, which is a whole number of any size. */
export const big = (n: bigint): Term => ({
  sort: "Int",
  text: n < 0n ? `(- ${(-n).toString()})` : n.toString(),
});

export const real = (n: number): Term => {
  const body = Number.isInteger(n) ? `${digits(Math.abs(n))}.0` : digits(Math.abs(n));
  return { sort: "Real", text: n < 0 ? `(- ${body})` : body };
};

export const string = (value: string): Term => {
  let text = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    text +=
      char === '"'
        ? '""'
        : code < 0x20 || code > 0x7e || char === "\\"
          ? `\\u{${code.toString(16)}}`
          : char;
  }
  return { sort: "String", text: `"${text}"` };
};

export const bool = (value: boolean): Term => ({ sort: "Bool", text: value ? "true" : "false" });

export const not = (term: string): string =>
  term === "true" ? "false" : term === "false" ? "true" : `(not ${term})`;

/** The solver could not be loaded, or answered with an error. */
export class SolverError extends Data.TaggedError("SolverError")<{
  readonly message: string;
}> {}

/** A parsed piece of the solver's output. */
export type Sexp =
  | { readonly _tag: "Atom"; readonly text: string }
  | { readonly _tag: "Text"; readonly value: string }
  | { readonly _tag: "List"; readonly items: ReadonlyArray<Sexp> };

/** Parse the solver's output: a sequence of S-expressions. */
export const parse = (input: string): ReadonlyArray<Sexp> => {
  let at = 0;
  const read = (): Sexp | undefined => {
    while (at < input.length && /\s/.test(input[at]!)) at++;
    if (at >= input.length) return undefined;
    const char = input[at]!;
    if (char === "(") {
      at++;
      const items: Array<Sexp> = [];
      for (;;) {
        while (at < input.length && /\s/.test(input[at]!)) at++;
        if (at >= input.length) break;
        if (input[at] === ")") {
          at++;
          break;
        }
        const item = read();
        if (item === undefined) break;
        items.push(item);
      }
      return { _tag: "List", items };
    }
    if (char === '"') {
      at++;
      let value = "";
      while (at < input.length) {
        if (input[at] === '"') {
          if (input[at + 1] === '"') {
            value += '"';
            at += 2;
            continue;
          }
          at++;
          break;
        }
        const escape = /^\\u\{([0-9a-fA-F]+)\}/.exec(input.slice(at, at + 12));
        if (escape) {
          value += String.fromCodePoint(Number.parseInt(escape[1]!, 16));
          at += escape[0].length;
          continue;
        }
        value += input[at];
        at++;
      }
      return { _tag: "Text", value };
    }
    if (char === "|") {
      const end = input.indexOf("|", at + 1);
      const text = input.slice(at, end < 0 ? input.length : end + 1);
      at += text.length;
      return { _tag: "Atom", text };
    }
    const start = at;
    while (at < input.length && !/[\s()]/.test(input[at]!)) at++;
    return { _tag: "Atom", text: input.slice(start, at) };
  };
  const out: Array<Sexp> = [];
  for (let item = read(); item !== undefined; item = read()) out.push(item);
  return out;
};

/** The JavaScript value of a value the solver printed, or `undefined` when it is not one. */
export const valueOf = (sexp: Sexp): number | bigint | string | boolean | undefined => {
  if (sexp._tag === "Text") return sexp.value;
  if (sexp._tag === "Atom") {
    if (sexp.text === "true") return true;
    if (sexp.text === "false") return false;
    const n = Number(sexp.text);
    // A whole number a `number` cannot hold exactly is a `bigint`'s.
    if (/^\d+$/.test(sexp.text) && !Number.isSafeInteger(n)) return BigInt(sexp.text);
    return Number.isNaN(n) ? undefined : n;
  }
  const [head, ...rest] = sexp.items;
  if (head?._tag !== "Atom") return undefined;
  const numbers = rest.map(valueOf);
  if (head.text === "-" && numbers.length === 1 && typeof numbers[0] === "bigint")
    return -numbers[0];
  if (!numbers.every((n) => typeof n === "number")) return undefined;
  const [a, b] = numbers as Array<number>;
  if (head.text === "-" && a !== undefined) return b === undefined ? -a : a - b;
  if (head.text === "/" && a !== undefined && b !== undefined) return a / b;
  return undefined;
};

/** One whole number over another: a number the solver found, exactly. */
export interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

/** A number the solver printed, exactly: `undefined` when it is not a number. */
export const fractionOf = (sexp: Sexp): Fraction | undefined => {
  if (sexp._tag === "Atom") {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(sexp.text);
    if (!match) return undefined;
    const decimals = match[2] ?? "";
    return { numerator: BigInt(match[1]! + decimals), denominator: 10n ** BigInt(decimals.length) };
  }
  if (sexp._tag !== "List") return undefined;
  const [head, ...rest] = sexp.items;
  if (head?._tag !== "Atom") return undefined;
  const [a, b] = rest.map(fractionOf);
  if (!a) return undefined;
  if (head.text === "-" && rest.length === 1)
    return { numerator: -a.numerator, denominator: a.denominator };
  if (head.text === "/" && b && b.numerator !== 0n)
    return {
      numerator: a.numerator * b.denominator,
      denominator: a.denominator * b.numerator,
    };
  return undefined;
};

/**
 * The numbers of a model, exactly. A model gives each as a `number`, which
 * rounds a third; a decimal and a fraction are built from these instead.
 */
export const exact = new WeakMap<object, ReadonlyMap<string, Fraction>>();

/** One question for the solver: can every assertion hold at once? */
export interface Query {
  readonly declarations: ReadonlyArray<string>;
  readonly assertions: ReadonlyArray<string>;
  /** Terms to read back when the answer is `Sat`. */
  readonly values: ReadonlyArray<string>;
}

export type Answer =
  | { readonly _tag: "Unsat" }
  | {
      readonly _tag: "Sat";
      readonly values: ReadonlyArray<number | bigint | string | boolean | undefined>;
      /** Each value that is a number, exactly. */
      readonly fractions: ReadonlyArray<Fraction | undefined>;
    }
  | { readonly _tag: "Unknown"; readonly reason: string };

export interface Solver {
  readonly check: (query: Query) => Effect.Effect<Answer, SolverError>;
}

/** What the solvers made under it were asked, for whoever measures a run. */
export interface Meter {
  /** The questions asked. */
  asked: number;
  /** The ones asked before, and answered from memory. */
  remembered: number;
  /** The time the solver took over the rest, in milliseconds. */
  millis: number;
  /** The times the solver itself ran: once for each part of a question no earlier question had. */
  solved: number;
}

/** A meter with nothing counted. */
export const meter = (): Meter => ({ asked: 0, remembered: 0, millis: 0, solved: 0 });

/** A string, or a quoted symbol: a `|` inside a string is not the start of a symbol. */
const TOKEN = /"(?:[^"]|"")*"|\|[^|]+\|/g;

/** The symbol a declaration declares. */
const DECLARED = /^\(declare-(?:const|fun) (\|[^|]+\|) /;

/** How many pieces of text are remembered before the memory starts again. */
const REMEMBERED = 50_000;

/**
 * A formula as the text between its symbols and the symbols themselves, in turn: it starts
 * and ends with text. A path asks about the same formulas in question after question, so
 * each is taken apart once.
 */
const taken = new Map<string, ReadonlyArray<string>>();

const apart = (text: string): ReadonlyArray<string> => {
  const known = taken.get(text);
  if (known !== undefined) return known;
  const pieces: Array<string> = [];
  let from = 0;
  for (const match of text.matchAll(TOKEN)) {
    // A string is text like any other: only a quoted symbol is a piece of its own.
    if (!match[0].startsWith("|")) continue;
    pieces.push(text.slice(from, match.index), match[0]);
    from = match.index + match[0].length;
  }
  pieces.push(text.slice(from));
  if (taken.size >= REMEMBERED) taken.clear();
  taken.set(text, pieces);
  return pieces;
};

/** What a declaration declares, where it is of one quoted symbol: its name, and its sort where it is an input. */
const declared = new Map<
  string,
  { readonly name: string; readonly sort: string | undefined } | null
>();

const declaring = (declaration: string) => {
  const known = declared.get(declaration);
  if (known !== undefined) return known;
  const name = DECLARED.exec(declaration)?.[1];
  const made = name === undefined ? null : { name, sort: INPUT.exec(declaration)?.[2] };
  if (declared.size >= REMEMBERED) declared.clear();
  declared.set(declaration, made);
  return made;
};

/** A part of a question, and where each value it reads back stands in the whole. */
interface Part {
  readonly query: Query;
  readonly values: ReadonlyArray<number>;
}

/**
 * A question as the parts that share no symbol. Every assertion can hold at
 * once exactly when those of each part can, and a part is a far smaller
 * question, which many other questions have too: a path asks about its newest
 * condition beside all it has already been asked about.
 *
 * The parts come newest first: a question that cannot hold usually fails on
 * what was added last. One part, the whole, when a declaration is not of one
 * quoted symbol.
 */
export const split = (query: Query): ReadonlyArray<Part> => {
  const whole = [{ query, values: query.values.map((_, index) => index) }];
  const parent = new Map<string, string>();
  const find = (name: string): string => {
    let root = name;
    for (let up = parent.get(root); up !== undefined && up !== root; up = parent.get(root))
      root = up;
    for (let at = name; at !== root;) {
      const up = parent.get(at) ?? root;
      parent.set(at, root);
      at = up;
    }
    return root;
  };
  /** The symbols of a formula as one, named by the first. Text with none shares the empty name. */
  const join = (text: string): string => {
    let first: string | undefined;
    const pieces = apart(text);
    for (let at = 1; at < pieces.length; at += 2) {
      const token = pieces[at]!;
      if (first === undefined) first = find(token);
      else parent.set(find(token), first);
    }
    return first ?? "";
  };
  const names: Array<string> = [];
  for (const declaration of query.declarations) {
    const name = declaring(declaration)?.name;
    if (name === undefined) return whole;
    names.push(name);
  }
  const asserted = query.assertions.map(join);
  const read = query.values.map(join);
  interface Building {
    readonly declarations: Array<string>;
    readonly assertions: Array<string>;
    readonly values: Array<string>;
    readonly at: Array<number>;
  }
  const parts = new Map<string, Building>();
  const part = (name: string): Building => {
    const root = find(name);
    let found = parts.get(root);
    if (!found) {
      found = { declarations: [], assertions: [], values: [], at: [] };
      parts.set(root, found);
    }
    return found;
  };
  // In the order of the newest assertion, then of the values.
  for (let index = asserted.length - 1; index >= 0; index--) part(asserted[index]!);
  for (const name of read) part(name);
  for (const [index, name] of asserted.entries())
    part(name).assertions.push(query.assertions[index]!);
  for (const [index, name] of read.entries()) {
    const into = part(name);
    into.values.push(query.values[index]!);
    into.at.push(index);
  }
  // A symbol nothing asserts about and nothing reads is in no part.
  for (const [index, name] of names.entries())
    parts.get(find(name))?.declarations.push(query.declarations[index]!);
  return [...parts.values()].map((each) => ({
    query: renamed({
      declarations: each.declarations,
      assertions: each.assertions,
      values: each.values,
    }),
    values: each.at,
  }));
};

/** A declaration of one input: its name, and its sort. */
const INPUT = /^\(declare-const (\|[^|]+\|) ([A-Za-z]+)\)$/;

/**
 * A question with each input named by where it first stands. The third
 * command of one sequence asks of its inputs what the fifth of another asks
 * of its own: under these names the two are one question, asked once. As it
 * is, when something it declares is not an input.
 */
const renamed = (query: Query): Query => {
  const sorts = new Map<string, string>();
  for (const declaration of query.declarations) {
    const input = declaring(declaration);
    if (!input || input.sort === undefined) return query;
    sorts.set(input.name, input.sort);
  }
  const names = new Map<string, string>();
  const rename = (text: string): string => {
    const pieces = apart(text);
    if (pieces.length === 1) return text;
    let out = pieces[0]!;
    for (let at = 1; at < pieces.length; at += 2) {
      const token = pieces[at]!;
      let name = names.get(token);
      if (name === undefined) {
        name = `|$${names.size}|`;
        names.set(token, name);
      }
      out += name + pieces[at + 1]!;
    }
    return out;
  };
  const assertions = query.assertions.map(rename);
  const values = query.values.map(rename);
  const declarations: Array<string> = [];
  for (const [name, to] of names) {
    const sort = sorts.get(name);
    // An input nothing declares: the solver says so of the question as it was written.
    if (sort === undefined) return query;
    declarations.push(`(declare-const ${to} ${sort})`);
  }
  return { declarations, assertions, values };
};

/** The meter a solver counts on: none, unless one is provided. */
export const Metered = Context.Reference<Meter | undefined>(
  "@alchemy.run/formal-effect/Smt/Metered",
  { defaultValue: () => undefined },
);

/** A symbol without its quotes. */
const bare = (text: string): string =>
  text.startsWith("|") && text.endsWith("|") ? text.slice(1, -1) : text;

/** The sort each declaration gives its symbol: the last item of `declare-const` and `declare-fun`. */
const sortsOf = (declarations: ReadonlyArray<string>): ReadonlyMap<string, string> => {
  const sorts = new Map<string, string>();
  for (const declaration of declarations) {
    const [list] = parse(declaration);
    if (list?._tag !== "List") continue;
    const name = list.items[1];
    const sort = list.items.at(-1);
    if (name?._tag === "Atom" && sort?._tag === "Atom") sorts.set(bare(name.text), sort.text);
  }
  return sorts;
};

/** The symbol that decides a term's sort: the constant, or the function applied. */
const headOf = (text: string): string | undefined => {
  const [term] = parse(text);
  const head = term?._tag === "List" ? term.items[0] : term;
  return head?._tag === "Atom" ? bare(head.text) : undefined;
};

/** A name no TypeScript value is given: the constant a value is read back through. */
const READ = "$read.";

/** How many answers one solver keeps before it starts again. */
const ANSWERED = 10_000;

/** The most work the solver does on one question, in its own units: a few seconds of it. */
const RLIMIT = 40_000_000;

/**
 * Z3, compiled to WebAssembly. One instance serves every query, each in a
 * solver of its own; it is torn down with the scope.
 *
 * A query is loaded with `solver_from_string`, which reads the text before it
 * returns. Z3's `eval_smtlib2_string` hands the text to another thread and
 * frees it first, so now and then the solver reads garbage.
 */
export const solver: Effect.Effect<Solver, SolverError, Scope.Scope> = Effect.gen(function* () {
  const failed = (step: string) => (cause: unknown) =>
    new SolverError({ message: `${step}: ${String(cause)}` });
  const z3 = yield* Effect.tryPromise({
    try: () => import("z3-solver"),
    catch: failed("z3-solver, a dependency of @alchemy.run/formal-effect, did not load"),
  });
  const { Z3, em, context } = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => z3.init(),
      catch: failed("z3-solver did not start (it runs under Node, not Bun)"),
    }).pipe(
      Effect.map((started) => {
        // The same question gets the same answer on every machine: the solver stops
        // after a fixed amount of work, not of time, and starts from fixed seeds. The
        // timeout is only for a question that hangs.
        started.Z3.global_param_set("smt.random_seed", "0");
        started.Z3.global_param_set("sat.random_seed", "0");
        const config = started.Z3.mk_config();
        started.Z3.set_param_value(config, "rlimit", String(RLIMIT));
        started.Z3.set_param_value(config, "timeout", "60000");
        const context = started.Z3.mk_context(config);
        // Models print as `(define-fun name () Sort value)`, which `parse` reads.
        started.Z3.set_ast_print_mode(context, z3.Z3_ast_print_mode.Z3_PRINT_SMTLIB2_COMPLIANT);
        return {
          Z3: started.Z3,
          em: started.em as {
            readonly PThread?: { readonly terminateAllThreads?: () => void };
            readonly _Z3_solver_check?: (context: unknown, solver: unknown) => number;
          },
          context,
        };
      }),
    ),
    (started) =>
      Effect.sync(() => {
        started.Z3.del_context(started.context);
        started.em.PThread?.terminateAllThreads?.();
      }),
  );

  /** A call into Z3 that returns at once. Z3 records an error instead of throwing. */
  const call = <A>(step: string, text: string, run: () => A): Effect.Effect<A, SolverError> =>
    Effect.try({ try: run, catch: failed(step) }).pipe(
      Effect.flatMap((result) => {
        const code = Z3.get_error_code(context);
        return Number(code) === 0
          ? Effect.succeed(result)
          : Effect.fail(
              new SolverError({ message: `${step}: ${Z3.get_error_msg(context, code)}\n${text}` }),
            );
      }),
    );

  // A fresh solver, fixed seeds and a limit of work, not time: the same text gets the same
  // answer. Paths ask the same question many times over, so it is asked once.
  const answered = new Map<string, Answer>();
  const metered = yield* Effect.service(Metered);

  const one = Effect.fn(function* (query: Query) {
    // Only a value read back needs the sort of what it reads.
    const sorts =
      query.values.length === 0 ? new Map<string, string>() : sortsOf(query.declarations);
    const reads: Array<string> = [];
    for (const [index, value] of query.values.entries()) {
      const sort = sorts.get(headOf(value) ?? "");
      if (sort === undefined)
        return yield* new SolverError({
          message: `z3 cannot read back ${value}: nothing declares it`,
        });
      reads.push(
        `(declare-const ${READ}${index} ${sort})`,
        `(assert (= ${READ}${index} ${value}))`,
      );
    }
    const text = [
      ...query.declarations,
      ...query.assertions.map((a) => `(assert ${a})`),
      ...reads,
    ].join("\n");

    const ask = Effect.fn(function* (handle: ReturnType<typeof Z3.mk_solver>) {
      yield* call("z3 rejected a query", text, () => Z3.solver_from_string(context, handle, text));
      // Z3's own check, on this thread. The package's `solver_check` hands each question to
      // another thread and waits for it, which takes longer than most questions do to answer.
      const direct = em._Z3_solver_check;
      const verdict = direct
        ? yield* call("z3 failed", text, () => direct(context, handle))
        : yield* Effect.tryPromise({
            try: () => Z3.solver_check(context, handle),
            catch: failed("z3 failed"),
          });
      if (Number(verdict) < 0) return { _tag: "Unsat" } as const;
      if (Number(verdict) === 0)
        return {
          _tag: "Unknown",
          reason: yield* call("z3 gave no reason", text, () =>
            Z3.solver_get_reason_unknown(context, handle),
          ),
        } as const;
      const printed = yield* call("z3 gave no model", text, () => {
        const model = Z3.solver_get_model(context, handle);
        Z3.model_inc_ref(context, model);
        const out = Z3.model_to_string(context, model);
        Z3.model_dec_ref(context, model);
        return out;
      });
      const found = new Map<string, number | bigint | string | boolean | undefined>();
      const fractions = new Map<string, Fraction | undefined>();
      for (const item of parse(printed)) {
        if (item._tag !== "List") continue;
        const [head, name, , , value] = item.items;
        if (head?._tag === "Atom" && head.text === "define-fun" && name?._tag === "Atom" && value) {
          found.set(bare(name.text), valueOf(value));
          fractions.set(bare(name.text), fractionOf(value));
        }
      }
      return {
        _tag: "Sat",
        values: query.values.map((_, index) => found.get(`${READ}${index}`)),
        fractions: query.values.map((_, index) => fractions.get(`${READ}${index}`)),
      } as const;
    });

    const known = answered.get(text);
    if (known) return known;
    if (metered) metered.solved++;
    const began = metered ? performance.now() : 0;
    // A solver remembers what it was told to declare, so each query gets its own.
    const answer: Answer = yield* Effect.acquireUseRelease(
      call("z3 failed", text, () => {
        const handle = Z3.mk_solver(context);
        Z3.solver_inc_ref(context, handle);
        return handle;
      }),
      ask,
      (handle) => Effect.sync(() => Z3.solver_dec_ref(context, handle)),
    );
    if (metered) metered.millis += performance.now() - began;
    if (answered.size >= ANSWERED) answered.clear();
    answered.set(text, answer);
    return answer;
  });

  // The parts of a question are asked one at a time, and each is remembered by itself.
  const check = Effect.fn(function* (query: Query) {
    if (metered) metered.asked++;
    const before = metered?.solved ?? 0;
    const values: Array<number | bigint | string | boolean | undefined> = [];
    const fractions: Array<Fraction | undefined> = [];
    let unknown: string | undefined;
    for (const part of split(query)) {
      const answer = yield* one(part.query);
      if (answer._tag === "Unsat") {
        if (metered && metered.solved === before) metered.remembered++;
        return answer;
      }
      if (answer._tag === "Unknown") unknown ??= answer.reason;
      else
        for (const [index, at] of part.values.entries()) {
          values[at] = answer.values[index];
          fractions[at] = answer.fractions[index];
        }
    }
    if (metered && metered.solved === before) metered.remembered++;
    if (unknown !== undefined) return { _tag: "Unknown", reason: unknown } as const;
    return {
      _tag: "Sat",
      values: query.values.map((_, index) => values[index]),
      fractions: query.values.map((_, index) => fractions[index]),
    } as const;
  });
  return { check };
});
