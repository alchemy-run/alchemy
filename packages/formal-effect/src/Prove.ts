import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as FilePath from "effect/Path";
import * as Schema from "effect/Schema";
import { runInstantly } from "./Instant.ts";
import * as Interpreter from "./Interpreter.ts";
import * as Smt from "./Smt.ts";
import * as Solve from "./Solve.ts";
import * as Source from "./Source.ts";
import * as Symbolic from "./Symbolic.ts";
import * as Timeline from "./Timeline.ts";
import * as Value from "./Value.ts";
import type { V } from "./Value.ts";

/**
 * What the code declares that the library does not: classes it constructs,
 * contexts it reads, and how to know them in a second load of a file.
 */
export interface Declares {
  readonly classes?: Interpreter.Hooks["classes"];
  readonly contexts?: Interpreter.Hooks["contexts"];
  readonly identify?: Source.Identify;
}

export interface Options extends Source.Reading {
  /** The file the functions are exported from. */
  readonly source: URL | string;
  /** Each exported function to read, with the schema of its one argument. */
  readonly functions: Readonly<Record<string, Schema.Top>>;
  /**
   * Whether the clock is an input: the time it reads is any the solver
   * picks, and the real function is run at that time. Without it, code that
   * reads the clock is not read.
   */
  readonly clock?: boolean;
  readonly declares?: Declares;
}

/** Code a path some input takes, which the prover does not read. */
export interface Unread {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

/** What reading one function, and running it on inputs of each path, found. */
export interface Report {
  readonly name: string;
  /** The paths through the function that were taken. */
  readonly paths: number;
  /** Whether every path was taken: a function of more than `MAX_PATHS` paths is not. */
  readonly complete: boolean;
  readonly unread: ReadonlyArray<Unread>;
  /** The lists a path gave only a few items: what it found says nothing of longer ones. */
  readonly bounded: ReadonlyArray<string>;
  /** The paths whose inputs were run on the real function, and agreed or not. */
  readonly compared: number;
  /** The paths inputs take whose inputs could not be built or run. */
  readonly uncompared: number;
  /** How many of those take the items of a hash set or map in an order the real one does not give. */
  readonly unordered: number;
  /** Each path where the real function does other than what the prover read. */
  readonly differs: ReadonlyArray<string>;
  /** Inputs the function dies on, as the prover read it to, each with what the real one threw. */
  readonly dies: ReadonlyArray<Death>;
}

/** An input a function dies on, and the first line of what the real one threw. */
export interface Death {
  readonly input: unknown;
  readonly defect: string;
}

/** A function to read is not exported from its file. */
export class ProveError extends Data.TaggedError("ProveError")<{ readonly message: string }> {}

export const MAX_PATHS = 4096;

/** The most paths of one function run on the real code. */
export const MAX_COMPARED = 256;

/** The latest time the clock reads: 2100, which keeps a date within what `DateTime` formats. */
const LATEST = 4_102_444_800_000;

/** What the prover read a function to do on one path. */
type Read =
  | { readonly _tag: "Succeeded"; readonly value: V }
  | { readonly _tag: "Failed"; readonly error: V }
  | { readonly _tag: "Died" };

interface Taken {
  readonly run: Value.Run;
  readonly input: V | undefined;
  readonly now: V | undefined;
  readonly outcome:
    | Read
    | { readonly _tag: "Infeasible" }
    | { readonly _tag: "Stopped"; readonly error: Value.NotTranslated };
}

/** What comparing a path with the real code gave. */
type Agreement =
  | { readonly _tag: "Agreed" }
  /** Nothing was compared: with `taken`, the path's inputs could not be built or run. */
  | { readonly _tag: "Skipped"; readonly taken: boolean; readonly order?: boolean }
  | { readonly _tag: "Differs"; readonly reason: string }
  /** The real function dies on the path's inputs, as the prover read it to. */
  | ({ readonly _tag: "Dies" } & Death);

/**
 * Read each function, take every path through it on any input its schema
 * allows, and run the real function on inputs of each path: a reading
 * counts only where the real code does what it says.
 */
export const functions = (
  options: Options,
): Effect.Effect<
  ReadonlyArray<Report>,
  Source.LoadError | Smt.SolverError | ProveError,
  FileSystem.FileSystem | FilePath.Path
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* FilePath.Path;
      const file =
        typeof options.source === "string"
          ? path.resolve(options.source)
          : yield* path
              .fromFileUrl(options.source)
              .pipe(
                Effect.mapError(
                  (error) =>
                    new Source.LoadError({ file: String(options.source), message: error.message }),
                ),
              );
      const loader = yield* Source.loader(options, options.declares?.identify);
      const module = yield* loader.load(file);
      const solver = yield* Smt.solver;
      const interpreter = Interpreter.make(loader, new Value.Run([]));
      interpreter.hooks.classes = options.declares?.classes;
      interpreter.hooks.contexts = options.declares?.contexts;
      interpreter.current.feasible = Solve.feasible(solver);
      const reports: Array<Report> = [];
      for (const [name, input] of Object.entries(options.functions)) {
        const declaration = module.declarations.get(name);
        const real = module.exports[name] as ((input: unknown) => unknown) | undefined;
        if (declaration === undefined || typeof real !== "function")
          return yield* new ProveError({ message: `${file} exports no function ${name}` });
        const node =
          declaration._tag === "Function"
            ? declaration.node
            : declaration._tag === "Const"
              ? declaration.init
              : undefined;
        if (node === undefined)
          return yield* new ProveError({
            message: `${file} declares ${name} in a way the prover does not read: write it as a function or a constant`,
          });
        const at: Value.Site = { module, node };
        reports.push(
          yield* functionReport(solver, interpreter, at, name, input, options.clock === true, real),
        );
      }
      return reports;
    }),
  );

const functionReport = Effect.fn(function* (
  solver: Smt.Solver,
  interpreter: Interpreter.Interpreter,
  at: Value.Site,
  name: string,
  input: Schema.Top,
  clock: boolean,
  real: (input: unknown) => unknown,
) {
  const unread: Array<Unread> = [];
  const bounded = new Set<string>();
  const differs: Array<string> = [];
  const dies: Array<Death> = [];
  let paths = 0;
  let compared = 0;
  let uncompared = 0;
  let unordered = 0;
  let complete = true;
  let prefix: ReadonlyArray<number> | undefined = [];
  while (prefix) {
    if (++paths > MAX_PATHS) {
      complete = false;
      paths--;
      break;
    }
    const taken = yield* path(interpreter, at, input, clock, prefix);
    prefix = Value.nextPrefix(taken.run.taken);
    for (const [list, most] of taken.run.bounds)
      bounded.add(`${list} was tried with up to ${most} items`);
    const outcome = taken.outcome;
    if (outcome._tag === "Infeasible") continue;
    if (outcome._tag === "Stopped") {
      // A path no input takes says nothing of the code: what stopped the prover on it is never met.
      const reached = yield* Solve.solve(solver, taken.run, "false");
      if (reached._tag === "Unsat") continue;
      unread.push({
        file: outcome.error.file,
        line: outcome.error.line,
        reason: outcome.error.reason,
      });
      continue;
    }
    if (compared >= MAX_COMPARED || taken.input === undefined) continue;
    const agreement = yield* agree(
      solver,
      taken,
      outcome,
      input,
      interpreter.hooks.classes?.(input) !== undefined,
      real,
      name,
    );
    if (agreement._tag !== "Skipped") compared++;
    else if (agreement.taken) {
      uncompared++;
      if (agreement.order) unordered++;
    }
    if (agreement._tag === "Differs") differs.push(agreement.reason);
    if (agreement._tag === "Dies") dies.push({ input: agreement.input, defect: agreement.defect });
  }
  return {
    name,
    paths,
    complete,
    unread,
    bounded: [...bounded],
    compared,
    uncompared,
    unordered,
    differs,
    dies,
  } satisfies Report;
});

/** An instance of a declared class whose every field is an input. */
const instanceOf = (declared: Interpreter.Declared, cls: unknown, run: Value.Run): V => {
  const fields: Record<string, V> = { _tag: Value.str(declared.tag) };
  for (const [key, schema] of Object.entries(declared.fields)) {
    const ast = Symbolic.typeOf(schema);
    if (key !== "_tag" && ast) fields[key] = Symbolic.field(ast, `input.${key}`, key, run);
  }
  return Value.obj(fields, {
    kind: declared.kind,
    cls,
    ...(declared.fails ? { fails: true as const } : {}),
  });
};

/** Run the function along one path, on an input any value its schema allows. */
const path = (
  interpreter: Interpreter.Interpreter,
  at: Value.Site,
  schema: Schema.Top,
  clock: boolean,
  prefix: ReadonlyArray<number>,
): Effect.Effect<Taken> => {
  const run = new Value.Run(prefix);
  interpreter.current.run = run;
  let input: V | undefined;
  let now: V | undefined;
  const body: Value.Eval<Read> = Effect.gen(function* () {
    const ast = Symbolic.typeOf(schema);
    if (!ast) return yield* Value.notTranslated(at, "the input is not a schema");
    // An input whose schema is a class the caller declares is one of its instances: each
    // field an input of its own schema, left as it is until the code reads it.
    const declared = interpreter.hooks.classes?.(schema);
    input = declared ? instanceOf(declared, schema, run) : Symbolic.symbolic(ast, "input", run);
    if (clock) {
      const millis = run.constant("now", "Int");
      run.assume(`(>= ${millis.text} 0)`);
      run.assume(`(<= ${millis.text} ${LATEST})`);
      now = { _tag: "Time", millis };
    }
    // The function's own source, read: not the function as its file exports it, which a call
    // the prover cannot read falls back to.
    const env = interpreter.moduleEnv(at.module);
    const fn: V =
      at.node.type === "FunctionDeclaration"
        ? { _tag: "Fn", node: at.node, env, effectful: false }
        : yield* interpreter.evaluate(at.node, env);
    const called = interpreter
      .call(fn, [input], at)
      .pipe(Effect.flatMap((made) => (made._tag === "Effect" ? made.run : Effect.succeed(made))));
    // The function's sleeps, time limits and fibers run on a timeline of its own.
    const before = interpreter.hooks.now;
    interpreter.hooks.now = now;
    const value = yield* Timeline.run(() => interpreter.current.run, at, called).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          interpreter.hooks.now = before;
        }),
      ),
    );
    return { _tag: "Succeeded", value } as const;
  });
  return body.pipe(
    Effect.catchTags({
      Rejected: (stop) =>
        Effect.succeed<Taken["outcome"]>(
          stop.defect === true ? { _tag: "Died" } : { _tag: "Failed", error: stop.rejection },
        ),
      Infeasible: () => Effect.succeed<Taken["outcome"]>({ _tag: "Infeasible" }),
      NotTranslated: (error) => Effect.succeed<Taken["outcome"]>({ _tag: "Stopped", error }),
    }),
    Effect.map((outcome) => ({ run, input, now, outcome })),
  );
};

/** Run an effect the real function returned, at the path's time and with its contexts. */
const settle = (
  made: unknown,
  now: DateTime.Utc | undefined,
  context: Context.Context<unknown>,
): Exit.Exit<unknown, unknown> | undefined => {
  if (!Effect.isEffect(made)) return Exit.succeed(made);
  const timed =
    now === undefined
      ? made
      : Clock.clockWith((clock) => {
          const millis = DateTime.toEpochMillis(now);
          const nanos = BigInt(millis) * 1_000_000n;
          return Effect.provideService(made, Clock.Clock, {
            currentTimeMillisUnsafe: () => millis,
            currentTimeMillis: Effect.succeed(millis),
            currentTimeNanosUnsafe: () => nanos,
            currentTimeNanos: Effect.succeed(nanos),
            monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
            monotonicTimeNanos: clock.monotonicTimeNanos,
            sleep: (duration) => clock.sleep(duration),
          });
        });
  // An effect that sleeps or runs fibers is run on time that passes at once.
  return runInstantly(Effect.provideContext(timed, context) as Effect.Effect<unknown, unknown>);
};

/**
 * Pick an input that takes one path, run the real function on it, and say
 * whether it does what the prover read: the same value, the same failure, or
 * a defect.
 */
const agree = Effect.fn(function* (
  solver: Smt.Solver,
  taken: Taken,
  read: Read,
  schema: Schema.Top,
  /** Whether the input is an instance of a class the caller declares: one built with `new`. */
  declared: boolean,
  real: (input: unknown) => unknown,
  name: string,
) {
  const skipped: Agreement = { _tag: "Skipped", taken: true };
  const run = taken.run;
  const outputs = new Map<string, Smt.Term>();
  if (read._tag === "Succeeded") Solve.computed(read.value, outputs, run.lists);
  if (read._tag === "Failed") Solve.computed(read.error, outputs, run.lists);
  const answer = yield* Solve.solve(
    solver,
    run,
    "false",
    [...outputs.values()].filter((term) => !run.declarations.has(term.text)),
  );
  if (answer._tag !== "Sat") return { _tag: "Skipped", taken: false } as const;
  const model = answer.model;
  const build = (value: V) => {
    const built = Symbolic.concretize(value, model, run.lists);
    return "value" in built ? Effect.succeed(built.value) : Effect.fail(skipped);
  };
  const tried = Effect.gen(function* () {
    const built = yield* build(taken.input!);
    const input = declared
      ? yield* Effect.try(() => {
          const { _tag: _, ...fields } = built as { readonly _tag: string };
          return new (schema as unknown as new (fields: object) => unknown)(fields);
        }).pipe(Effect.mapError(() => skipped))
      : built;
    // An input a check the prover does not read refuses is not one the function is given.
    if (!Schema.is(schema)(input)) return skipped;
    let context = Context.empty() as Context.Context<unknown>;
    for (const entry of run.contexts.values())
      context = Context.add(
        context,
        entry.tag as Context.Key<unknown, unknown>,
        yield* build(entry.value),
      );
    const now = taken.now === undefined ? undefined : ((yield* build(taken.now)) as DateTime.Utc);
    const on = `${name}(${Symbolic.show(input)})`;
    // A function that throws dies, as `Effect.sync` around it would.
    const exit = yield* Effect.try(() => settle(real(input), now, context)).pipe(
      Effect.catch((thrown) => Effect.succeed(Exit.die(thrown.cause))),
    );
    // An effect that waits for what never comes cannot be compared.
    if (exit === undefined) return skipped;
    const did = Exit.isSuccess(exit)
      ? `gives ${Symbolic.show(exit.value)}`
      : Cause.hasDies(exit.cause)
        ? `dies with ${exit.cause.pipe(Cause.pretty).split("\n")[0]}`
        : Cause.hasFails(exit.cause)
          ? `fails with ${exit.cause.pipe(Cause.squash, Symbolic.show)}`
          : "is interrupted";
    const differs = (what: string): Agreement => ({
      _tag: "Differs",
      reason: `the prover read ${on} as ${what}, and the real code ${did}`,
    });
    if (read._tag === "Died")
      return Exit.isFailure(exit) && Cause.hasDies(exit.cause)
        ? ({
            _tag: "Dies",
            input,
            // The first line of what it threw, as Effect prints a defect: the error, without its stack.
            defect: exit.cause.pipe(Cause.pretty).split("\n")[0]!,
          } as const)
        : differs("dying");
    if (read._tag === "Failed") {
      const error = yield* build(read.error);
      const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none();
      return Option.isSome(failure) && Solve.carries(failure.value, error)
        ? ({ _tag: "Agreed" } as const)
        : differs(`failing with ${Symbolic.show(error)}`);
    }
    const value = yield* build(read.value);
    return Exit.isSuccess(exit) && Solve.canon(exit.value) === Solve.canon(value)
      ? ({ _tag: "Agreed" } as const)
      : differs(`giving ${Symbolic.show(value)}`);
  });
  const agreement = yield* tried.pipe(Effect.catch((agreement) => Effect.succeed(agreement)));
  if (agreement._tag !== "Differs") return agreement;
  // Where the real hash sets give their items in another order, the real code took another path.
  return (yield* Solve.inOrder(run, build).pipe(Effect.orElseSucceed(() => true)))
    ? agreement
    : ({ _tag: "Skipped", taken: true, order: true } as const);
});
