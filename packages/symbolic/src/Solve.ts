import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Rational from "effect/Rational";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Smt from "./Smt.ts";
import * as Symbolic from "./Symbolic.ts";
import type { Run, V } from "./Value.ts";

// Asking the solver for inputs that take a path, and holding the values the
// real code gives next to the ones the prover read.

/** The solver's answer: a value for each input and each term read back, by its text. */
export type Model = ReadonlyMap<string, number | bigint | string | boolean>;

const SAFE = Number.MAX_SAFE_INTEGER;

/** The function symbol of an application `(f argument)`. */
export const functionOf = (application: {
  readonly term: string;
  readonly argument: string;
}): string => application.term.slice(1, application.term.length - application.argument.length - 2);

/**
 * Whether some inputs take this path and make `condition` true. The prover
 * asks before it takes a side of a test: a side no inputs reach is not a
 * path. A question the solver cannot answer counts as one they reach, so a
 * path is only ever left out when it cannot occur.
 */
export const feasible = (solver: Smt.Solver) => {
  // A path is run again for each path that starts as it does: each question is asked once.
  // Paths share how they start, so a question is known by a number for the one before it and its last line.
  const lines = new Map<string, number>();
  const questions = new Map<string, number>();
  const numbered = (known: Map<string, number>, text: string): number => {
    const found = known.get(text);
    if (found !== undefined) return found;
    known.set(text, known.size + 1);
    return known.size;
  };
  const answers = new Map<number, boolean>();
  return (run: Run, condition: string): Effect.Effect<boolean> => {
    const declarations = [...run.declarations.values()];
    const assertions = [...run.conditions, condition, ...safe(run, declarations)];
    const question = [...declarations, "", ...assertions].reduce(
      (before, line) => numbered(questions, `${before} ${numbered(lines, line)}`),
      0,
    );
    const known = answers.get(question);
    if (known !== undefined) return Effect.succeed(known);
    return solver.check({ declarations, assertions, values: [] }).pipe(
      Effect.map((answer) => answer._tag !== "Unsat"),
      // The checks of the path say what went wrong with the solver.
      Effect.orElseSucceed(() => true),
      Effect.tap((answer) => Effect.sync(() => answers.set(question, answer))),
    );
  };
};

/** A number in JavaScript is exact only this far: what holds of each whole number an input holds. */
export const safe = (run: Run, declarations: ReadonlyArray<string>): ReadonlyArray<string> =>
  declarations.flatMap((declaration) => {
    const match = /^\(declare-const (.+) Int\)$/.exec(declaration);
    return match && !run.bigs.has(match[1]!) ? [`(<= (- ${SAFE}) ${match[1]} ${SAFE})`] : [];
  });

/**
 * Ask the solver for inputs on this path that make `condition` false: with an
 * invariant, inputs that break it; with `"false"`, any inputs that take the path. A function
 * the prover knows only by its implementation starts free; each answer that
 * disagrees with the real function is ruled out, and the question is asked again.
 */
export const solve = Effect.fn(function* (
  solver: Smt.Solver,
  run: Run,
  /** A formula, or what `Interpreter.truth` gave: a condition the code already knows is a boolean. */
  condition: string | boolean,
  /** Terms to read back with the inputs: the model then has each by its text. */
  reads: ReadonlyArray<Smt.Term> = [],
) {
  const applications = [...run.applications.values()];
  // What each tested result of an opaque function was called on: the real function is run on it.
  const tests = [...run.tests.values()].map((test) => {
    const terms = new Map<string, Smt.Term>();
    computed(test.applied, terms, run.lists);
    return { ...test, terms: [...terms.values()] };
  });
  const wanted = new Map<string, Smt.Term>(reads.map((term) => [term.text, term]));
  for (const test of tests)
    for (const term of test.terms)
      if (!run.declarations.has(term.text)) wanted.set(term.text, term);
  // What an opaque function is applied to may be a formula: it is read back by a name, as an output is.
  for (const application of applications)
    if (!run.declarations.has(application.argument))
      wanted.set(application.argument, { sort: application.sort, text: application.argument });
  const named = [...wanted.values()].map((term, index) => ({
    term,
    name: Smt.symbol(`$out.${index}`),
  }));
  const declarations = [...run.declarations.values()];
  const base = [
    ...run.conditions,
    Smt.not(String(condition)),
    ...safe(run, declarations),
    ...named.map((read) => `(= ${read.name} ${read.term.text})`),
  ];
  // Equal results of a function that never repeats one mean equal arguments.
  for (const [index, a] of applications.entries())
    for (const b of applications.slice(index + 1))
      if (a.injective && b.injective && functionOf(a) === functionOf(b))
        base.push(`(=> (= ${a.term} ${b.term}) (= ${a.argument} ${b.argument}))`);
  const values = [
    ...run.constants,
    ...applications.flatMap((a) =>
      run.declarations.has(a.argument) ? [a.term, a.argument] : [a.term],
    ),
    ...named.map((read) => read.name),
  ];
  const facts: Array<string> = [];

  const ask = Effect.fn(function* (extra: ReadonlyArray<string>) {
    const answer = yield* solver.check({
      declarations: [
        ...declarations,
        ...named.map((read) => `(declare-const ${read.name} ${read.term.sort})`),
      ],
      assertions: [...base, ...facts, ...extra],
      values,
    });
    if (answer._tag !== "Sat") return answer;
    const model = new Map<string, number | bigint | string | boolean>();
    const fractions = new Map<string, Smt.Fraction>();
    values.forEach((text, index) => {
      const value = answer.values[index];
      if (value !== undefined) model.set(text, value);
      const fraction = answer.fractions[index];
      if (fraction) fractions.set(text, fraction);
    });
    Smt.exact.set(model, fractions);
    // A term read back is known by its own text, as an input is.
    for (const read of named) {
      const value = model.get(read.name);
      if (value !== undefined) model.set(read.term.text, value);
      const fraction = fractions.get(read.name);
      if (fraction) fractions.set(read.term.text, fraction);
    }
    return { _tag: "Sat", model } as const;
  });

  /**
   * What the real functions say at the arguments the model chose. `pin` holds
   * the model to those arguments and the real result, and `fact` is what the
   * real function showed, true of every model.
   */
  const real = (
    model: Model,
  ): ReadonlyArray<{
    readonly agrees: boolean;
    readonly pin: ReadonlyArray<string>;
    readonly fact: string;
  }> => [
    ...applications.flatMap((application) => {
      const argument = model.get(application.argument);
      if (typeof argument !== "number") return [];
      const value = application.real(argument);
      const at = application.sort === "Real" ? Smt.real(argument) : Smt.int(argument);
      const point = `(= (${functionOf(application)} ${at.text}) ${Smt.string(value).text})`;
      return [
        {
          agrees: model.get(application.term) === value,
          pin: [`(= ${application.argument} ${at.text})`, point],
          fact: point,
        },
      ];
    }),
    // Whether an opaque function's result is truthy: the real function says, on these arguments.
    ...tests.flatMap((test) => {
      const built = Symbolic.concretize(test.applied, model, run.lists);
      if (!("value" in built)) return [];
      const observed = test.read(built.value);
      // The result is not of the kind the code took it for: the real code is what says so.
      if (observed === undefined) return [];
      const truthy = literalOf(test.term.sort, observed);
      const at = test.terms.flatMap((term) => {
        const value = model.get(term.text);
        return value === undefined ? [] : [`(= ${term.text} ${literalOf(term.sort, value)})`];
      });
      if (at.length < test.terms.length) return [];
      const result = `(= ${test.term.text} ${truthy})`;
      return [
        {
          agrees: model.get(test.term.text) === observed,
          pin: [...at, result],
          fact:
            at.length === 0
              ? result
              : `(=> ${at.length === 1 ? at[0]! : `(and ${at.join(" ")})`} ${result})`,
        },
      ];
    }),
  ];

  // The solver knows nothing of a check it is not told of, a pattern for one: values the real
  // code takes are asked for, where there are any that will do.
  const allowed = [...run.allowed].flatMap(([term, values]) =>
    values.length === 0
      ? []
      : [`(or false ${values.map((value) => `(= ${term} ${value})`).join(" ")})`],
  );
  for (let round = 0; round < 8; round++) {
    const answer = yield* ask([]);
    if (answer._tag !== "Sat") return answer;
    if (allowed.length > 0 && round === 0) {
      const taken = yield* ask(allowed);
      if (taken._tag === "Sat" && real(taken.model).every((p) => p.agrees)) return taken;
    }
    const points = real(answer.model);
    if (points.every((p) => p.agrees)) return answer;
    // Same arguments, with the functions' real values: often still a counterexample.
    const pinned = yield* ask(points.flatMap((p) => p.pin));
    if (pinned._tag === "Sat" && real(pinned.model).every((p) => p.agrees)) return pinned;
    facts.push(...points.map((p) => p.fact));
  }
  return {
    _tag: "Unknown",
    reason: `every counterexample the solver found needs ${[
      ...new Set([
        ...applications.map(functionOf),
        ...tests.map((test) => (test.applied._tag === "Applied" ? test.applied.name : "")),
      ]),
    ].join(", ")} to return something it does not`,
  } as const;
});

/**
 * Whether any input takes this path. What stopped a run on one that none does is never met, and
 * says nothing of the code: a schema's `make` is one, where its fields could not fail the schema.
 */
export const possible = (solver: Smt.Solver, run: Run) =>
  solve(solver, run, "false").pipe(Effect.map((answer) => answer._tag !== "Unsat"));

/** A value as text two values share only when they are the same data. */
export const canon = (value: unknown): string => {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null || typeof value !== "object") return String(value);
  if (DateTime.isDateTime(value)) return `@${DateTime.toEpochMillis(value)}`;
  if (Duration.isDuration(value)) return `~${Duration.toMillis(value)}`;
  if (Option.isOption(value)) return Option.isSome(value) ? `some(${canon(value.value)})` : "none";
  if (Result.isResult(value))
    return Result.isSuccess(value) ? `ok(${canon(value.success)})` : `err(${canon(value.failure)})`;
  if (BigDecimal.isBigDecimal(value))
    return `#${value.pipe(BigDecimal.normalize, BigDecimal.format)}`;
  if (Rational.isRational(value)) return `%${Rational.format(value)}`;
  if (Redacted.isRedacted(value)) return `hidden(${value.pipe(Redacted.value, canon)})`;
  // A hash set and a hash map are what they hold, in whatever order.
  if (HashSet.isHashSet(value)) return `set(${[...value].map(canon).sort().join(",")})`;
  if (HashMap.isHashMap(value))
    return `map(${[...value]
      .map(([key, held]) => `${canon(key)}=>${canon(held)}`)
      .sort()
      .join(",")})`;
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  return `{${Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, field]) => `${key}:${canon(field)}`)
    .join(",")}}`;
};

/** Whether a real event or rejection has every field the prover read, with the same value. */
export const carries = (real: unknown, read: unknown): boolean =>
  typeof real === "object" &&
  real !== null &&
  typeof read === "object" &&
  read !== null &&
  Object.entries(read).every(
    ([key, field]) =>
      field === undefined || canon((real as Record<string, unknown>)[key]) === canon(field),
  );

/** Every term a value is made of that is not an input: what the solver has to work out. */
export const computed = (
  value: V,
  into: Map<string, Smt.Term>,
  /** What the path chose for each field the code read. */
  lists?: ReadonlyMap<string, V>,
): void => {
  switch (value._tag) {
    case "Pending": {
      const chosen = lists?.get(`?${value.name}`);
      if (chosen) computed(chosen, into, lists);
      const held = chosen ? undefined : Symbolic.keptOf(value, lists);
      if (held) {
        into.set(held.present.text, held.present);
        computed(held.value, into, lists);
      }
      return;
    }
    case "Term":
      into.set(value.term.text, value.term);
      return;
    case "Time":
      into.set(value.millis.text, value.millis);
      return;
    case "Obj":
      for (const field of Object.values(value.fields)) computed(field, into, lists);
      return;
    case "Arr":
      for (const item of value.items) computed(item, into, lists);
      return;
    case "Applied":
      for (const argument of value.args) computed(argument, into, lists);
      return;
    default:
      return;
  }
};

/** A value the solver found, as the solver writes it. */
export const literalOf = (sort: Smt.Sort, value: number | bigint | string | boolean): string =>
  typeof value === "string"
    ? Smt.string(value).text
    : typeof value === "boolean"
      ? Smt.bool(value).text
      : typeof value === "bigint"
        ? Smt.big(value).text
        : sort === "Real"
          ? Smt.real(value).text
          : Smt.int(value).text;

/**
 * Whether the real hash sets and hash maps give their items in the order a
 * path read them in. Where one does not, the real code took another path,
 * which the prover read too.
 */
export const inOrder = <E>(
  run: Run,
  build: (value: V) => Effect.Effect<unknown, E>,
): Effect.Effect<boolean, E> =>
  Effect.gen(function* () {
    for (const order of run.orders) {
      const read: Array<unknown> = [];
      for (const item of order.items) read.push(yield* build(item));
      const real =
        order.kind === "HashSet"
          ? [...HashSet.fromIterable(read)]
          : [...HashMap.fromIterable(read as ReadonlyArray<readonly [unknown, unknown]>)];
      if (real.length !== read.length || real.some((item, i) => canon(item) !== canon(read[i])))
        return false;
    }
    return true;
  });
