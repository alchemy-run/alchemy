import * as Smt from "@alchemy.run/formal-effect/Smt";
import * as Solve from "@alchemy.run/formal-effect/Solve";
import * as Symbolic from "@alchemy.run/formal-effect/Symbolic";
import type { Run, V } from "@alchemy.run/formal-effect/Value";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Aggregate from "../../Aggregate.ts";
import type * as Decision from "../../Decision.ts";
import * as Decide from "./Decide.ts";
import type { DecisionStep, Inputs } from "./Paths.ts";

/** Inputs that break an invariant, and what the real code does with them. */
export interface Counterexample {
  readonly state: unknown;
  readonly command: unknown;
  /** What each request context the command read held. */
  readonly context: ReadonlyArray<{ readonly name: string; readonly value: unknown }>;
  /** Absent where no command ran: a roll-up is made at no time. */
  readonly now?: DateTime.Utc;
  readonly events: ReadonlyArray<unknown>;
  readonly after: unknown;
}

export type Verdict =
  /** No state and no input break the invariant. */
  | { readonly _tag: "Proved" }
  /** The real code breaks the invariant on these inputs. */
  | { readonly _tag: "Violated"; readonly counterexample: Counterexample }
  /** The solver found inputs, but the real code keeps the invariant on them. */
  | { readonly _tag: "Unconfirmed"; readonly reason: string }
  /** The prover met code it cannot read. */
  | {
      readonly _tag: "NotTranslated";
      readonly file: string;
      readonly line: number;
      readonly reason: string;
    }
  /** No list of up to a few items breaks it: longer lists were not looked at. */
  | { readonly _tag: "Bounded"; readonly reason: string }
  /** The solver gave up. */
  | { readonly _tag: "Unknown"; readonly reason: string }
  /** The prover read the code as doing one thing, and the real code does another on the same inputs. */
  | { readonly _tag: "Misread"; readonly reason: string };

/** Inputs on which a command's handler dies, the real one as the prover read it to. */
export interface Death {
  readonly counterexample: Counterexample;
  /** What the real handler threw. */
  readonly defect: string;
}

const unconfirmed = (reason: string): Verdict => ({ _tag: "Unconfirmed", reason });

const attempt = <A>(what: string, evaluate: () => A): Effect.Effect<A, Verdict> =>
  Effect.try({ try: evaluate, catch: (cause) => unconfirmed(`${what}: ${String(cause)}`) });

/** One step the real code took: a command on a state, and what it left. */
export interface Moved {
  readonly before: unknown;
  readonly after: unknown;
  readonly command: unknown;
  readonly events: ReadonlyArray<unknown>;
  /** The request contexts the command ran with. */
  readonly context: Context.Context<never>;
}

/** Something a command must keep true of the step it takes. */
export interface Kept {
  /** How a sentence names it: an invariant's name, or `the state's schema`. */
  readonly what: string;
  readonly holds: (moved: Moved) => boolean;
  /** What a counterexample shows as the states before and after, in place of the instance's own. */
  readonly shown?: (moved: Moved) => { readonly state: unknown; readonly after: unknown };
}

/** The solver's value for part of a path, as a real value: it fails when it has none. */
export type Build = (
  what: string,
  value: Parameters<typeof Symbolic.concretize>[0],
) => Effect.Effect<unknown, Verdict>;

/**
 * Something to keep, or how to make it from a counterexample: a rule about
 * more than the step's own instances builds the others from the solver's
 * answer, and fails when they are not ones the real code allows.
 */
export type Keeping<K> = K | ((build: Build) => Effect.Effect<K, Verdict>);

const keeping = <K>(given: Keeping<K>, build: Build): Effect.Effect<K, Verdict> =>
  typeof given === "function"
    ? (given as (build: Build) => Effect.Effect<K, Verdict>)(build)
    : Effect.succeed(given);

/** A verdict that the solver's answer is not one the real code confirms. */
export const notConfirmed = unconfirmed;

/**
 * Every invariant and transition of an aggregate, by name, on a step the real
 * code took. An invariant looks at the state the step left.
 */
export const rules = (aggregate: Aggregate.Any): Readonly<Record<string, Kept["holds"]>> => {
  const invariants = (aggregate.definition.invariants ?? {}) as unknown as Record<
    string,
    (state: unknown) => boolean
  >;
  const transitions = (aggregate.definition.transitions ?? {}) as unknown as Record<
    string,
    (step: Omit<Moved, "context">) => boolean | Effect.Effect<boolean, never, never>
  >;
  return {
    ...Object.fromEntries(
      Object.entries(invariants).map(([name, holds]) => [
        name,
        (moved: Moved) => holds(moved.after),
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(transitions).map(([name, holds]) => [
        name,
        (moved: Moved) => {
          const { context, ...step } = moved;
          const made = holds(step);
          return Effect.isEffect(made) ? Effect.runSync(Effect.provide(made, context)) : made;
        },
      ]),
    ),
  };
};

/** The invariant or transition of an aggregate with this name, as something a command must keep. */
export const invariant = (aggregate: Aggregate.Any, name: string): Kept => ({
  what: name,
  holds: (moved) => rules(aggregate)[name]!(moved),
});

/** That the state is one the aggregate's schema allows, as something a command must keep. */
export const schema = (aggregate: Aggregate.Any): Kept => ({
  what: "the state's schema",
  holds: (moved) => Schema.is(aggregate.definition.state)(moved.after),
});

/** Build the counterexample as real values, and run the real `decide`, `evolve` and check on it. */
const replay = Effect.fn(function* (
  aggregate: Aggregate.Any,
  given: Keeping<Kept>,
  run: Run,
  inputs: Inputs,
  model: Solve.Model,
) {
  const build = (what: string, value: Parameters<typeof Symbolic.concretize>[0]) => {
    const built = Symbolic.concretize(value, model, run.lists);
    return "value" in built
      ? Effect.succeed(built.value)
      : Effect.fail(unconfirmed(`the solver found inputs, but ${built.reason} (${what})`));
  };
  const definition = aggregate.definition;
  const invariants = (definition.invariants ?? {}) as unknown as Record<
    string,
    (state: unknown) => boolean
  >;
  const kept = yield* keeping(given, build);
  const state = yield* build("state", inputs.state);
  if (!Schema.is(definition.state)(state))
    return yield* Effect.fail(
      unconfirmed(
        `the solver's state ${Symbolic.show(state)} is not one the state's schema allows`,
      ),
    );
  for (const [name, holds] of Object.entries(invariants)) {
    if (!(yield* attempt(`${name} threw on the solver's state`, () => holds(state))))
      return yield* Effect.fail(
        unconfirmed(
          `the solver's state ${Symbolic.show(state)} already breaks ${name}, which the prover could not read`,
        ),
      );
  }
  const { _tag: tag, ...fields } = (yield* build("command", inputs.command)) as {
    readonly _tag: string;
  };
  const cls = definition.commands.find((c) => c.tag === tag) as unknown as new (fields: object) => {
    readonly _tag: string;
  };
  const command = yield* attempt(
    `${tag} refuses the solver's input ${Symbolic.show(fields)}`,
    () => new cls(fields),
  );
  let context = Context.empty() as Context.Context<unknown>;
  const read: Array<{ name: string; value: unknown }> = [];
  for (const [key, entry] of run.contexts) {
    const value = yield* build(key, entry.value);
    context = Context.add(context, entry.tag as Context.Key<unknown, unknown>, value);
    read.push({ name: key.slice(key.lastIndexOf("/") + 1), value });
  }
  const now = (yield* build("now", inputs.now)) as DateTime.Utc;
  const version = (yield* build("version", inputs.version)) as number;
  const commandId = (yield* build("commandId", inputs.commandId)) as string;
  const prediction = yield* attempt(`${tag} threw`, () =>
    Aggregate.predict(aggregate, state, command, {
      now,
      version,
      commandId,
      context: context as Context.Context<never>,
    }),
  );
  if (prediction._tag === "Rejected")
    return unconfirmed(
      `the solver found ${Symbolic.show(command)} on ${Symbolic.show(state)}, but the real code rejects it with ${Symbolic.show(prediction.rejection)}`,
    );
  if (prediction._tag === "Unpredictable")
    return unconfirmed(
      `the solver found ${Symbolic.show(command)} on ${Symbolic.show(state)}, but the real code fails on it: ${Cause.pretty(prediction.cause)}`,
    );
  const moved: Moved = {
    before: state,
    after: prediction.state,
    command,
    events: prediction.events,
    context: context as Context.Context<never>,
  };
  const holds = yield* attempt(`${kept.what} threw`, () => kept.holds(moved));
  if (holds)
    return unconfirmed(
      `the solver found ${Symbolic.show(command)} on ${Symbolic.show(state)}, but the real code keeps ${kept.what} on it`,
    );
  const verdict: Verdict = {
    _tag: "Violated",
    counterexample: {
      state,
      command,
      context: read,
      now,
      events: prediction.events,
      after: prediction.state,
      ...kept.shown?.(moved),
    },
  };
  return verdict;
});

/** What comparing a path with the real code gave. */
export type Agreement =
  | { readonly _tag: "Agreed" }
  /**
   * Nothing was compared. No inputs take the path, or with `taken`, the ones
   * the solver found cannot be built as real values or run. With `order`,
   * the path takes the items of a hash set or a hash map in an order the real
   * one does not give for the items the solver found.
   */
  | { readonly _tag: "Skipped"; readonly taken: boolean; readonly order?: boolean }
  | { readonly _tag: "Differs"; readonly reason: string }
  /** The real code dies on the path's inputs, as the prover read it to. */
  | ({ readonly _tag: "Dies" } & Death);

/** What the prover read a command to do on one path. */
export type Read =
  | { readonly _tag: "Rejected"; readonly rejection: V }
  /** The handler died. */
  | { readonly _tag: "Died" }
  | { readonly _tag: "Unchanged" }
  | { readonly _tag: "Changed"; readonly events: ReadonlyArray<V>; readonly after: V };

/**
 * Pick inputs that take one path, run the real `decide` and `evolve` on them,
 * and say whether they do what the prover read: the same rejection, or the
 * same events and the same state. A proof is about what the prover read, so
 * it stands only where the two agree.
 */
export const agree = Effect.fn(function* (
  solver: Smt.Solver,
  aggregate: Aggregate.Any,
  run: Run,
  inputs: Inputs,
  read: Read,
) {
  const skipped: Agreement = { _tag: "Skipped", taken: true };
  const outputs = new Map<string, Smt.Term>();
  if (read._tag === "Rejected") Solve.computed(read.rejection, outputs, run.lists);
  if (read._tag === "Changed") {
    Solve.computed(read.after, outputs, run.lists);
    for (const event of read.events) Solve.computed(event, outputs, run.lists);
  }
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
    const definition = aggregate.definition;
    const state = yield* build(inputs.state);
    if (!Schema.is(definition.state)(state)) return skipped;
    const invariants = (definition.invariants ?? {}) as unknown as Record<
      string,
      (state: unknown) => boolean
    >;
    // A state an invariant the prover could not read refuses is not one a proof starts from.
    for (const holds of Object.values(invariants))
      if (!(yield* Effect.try(() => holds(state)).pipe(Effect.orElseSucceed(() => false))))
        return skipped;
    const { _tag: tag, ...fields } = (yield* build(inputs.command)) as { readonly _tag: string };
    const cls = definition.commands.find((c) => c.tag === tag) as unknown as new (
      fields: object,
    ) => { readonly _tag: string };
    const command = yield* Effect.try(() => new cls(fields)).pipe(Effect.mapError(() => skipped));
    let context = Context.empty() as Context.Context<unknown>;
    const shown: Array<{ readonly name: string; readonly value: unknown }> = [];
    for (const [key, entry] of run.contexts) {
      const value = yield* build(entry.value);
      context = Context.add(context, entry.tag as Context.Key<unknown, unknown>, value);
      shown.push({ name: key.slice(key.lastIndexOf("/") + 1), value });
    }
    const now = (yield* build(inputs.now)) as DateTime.Utc;
    const version = (yield* build(inputs.version)) as number;
    const commandId = (yield* build(inputs.commandId)) as string;
    // A handler the prover read to die: the real one throws on the same inputs too.
    if (read._tag === "Died") {
      const thrown = yield* Effect.try(() =>
        Aggregate.predict(aggregate, state, command, {
          now,
          version,
          commandId,
          context: context as Context.Context<never>,
        }),
      ).pipe(
        // An effect that dies is one `predict` cannot finish: it gives the cause, and does not throw.
        Effect.map((prediction) =>
          prediction._tag === "Unpredictable" && Cause.hasDies(prediction.cause)
            ? Cause.squash(prediction.cause)
            : undefined,
        ),
        Effect.catch((cause) => Effect.succeed(cause.cause)),
      );
      if (thrown === undefined)
        return {
          _tag: "Differs",
          reason: `the prover read ${Symbolic.show(command)} on ${Symbolic.show(state)} as dying, and the real code does not`,
        } as const;
      return {
        _tag: "Dies",
        counterexample: { state, command, context: shown, now, events: [], after: state },
        // The first line of what it threw, as Effect prints a defect: the error, without its stack.
        defect: Cause.pretty(Cause.die(thrown)).split("\n")[0]!,
      } as const;
    }
    // Real code that throws where the prover read none of that is a difference, not a crash.
    const prediction = yield* Effect.try({
      try: () =>
        Aggregate.predict(aggregate, state, command, {
          now,
          version,
          commandId,
          context: context as Context.Context<never>,
        }),
      catch: (cause): Agreement => ({
        _tag: "Differs",
        reason: `the prover read ${Symbolic.show(command)} on ${Symbolic.show(state)}, and the real code threw: ${String(cause)}`,
      }),
    });
    // A command that fails is one whose fields a schema the prover does not read refuses.
    if (prediction._tag === "Unpredictable") return skipped;
    const on = `${Symbolic.show(command)} on ${Symbolic.show(state)}`;
    const did =
      prediction._tag === "Rejected"
        ? `rejects it with ${Symbolic.show(prediction.rejection)}`
        : prediction.events.length === 0
          ? "records nothing"
          : `records ${prediction.events.map(Symbolic.show).join(", ")} and leaves ${Symbolic.show(prediction.state)}`;
    const differs = (what: string): Agreement => ({
      _tag: "Differs",
      reason: `the prover read ${on} as ${what}, and the real code ${did}`,
    });
    if (read._tag === "Rejected") {
      const rejection = yield* build(read.rejection);
      return prediction._tag === "Rejected" && Solve.carries(prediction.rejection, rejection)
        ? ({ _tag: "Agreed" } as const)
        : differs(`rejected with ${Symbolic.show(rejection)}`);
    }
    if (read._tag === "Unchanged")
      return prediction._tag === "Accepted" && prediction.events.length === 0
        ? ({ _tag: "Agreed" } as const)
        : differs("recording nothing");
    const events: Array<unknown> = [];
    for (const event of read.events) events.push(yield* build(event));
    const after = yield* build(read.after);
    return prediction._tag === "Accepted" &&
      prediction.events.length === events.length &&
      prediction.events.every((event, index) => Solve.carries(event, events[index])) &&
      Solve.canon(prediction.state) === Solve.canon(after)
      ? ({ _tag: "Agreed" } as const)
      : differs(
          `recording ${events.map(Symbolic.show).join(", ")} and leaving ${Symbolic.show(after)}`,
        );
  });
  const agreement = yield* tried.pipe(Effect.catch((agreement) => Effect.succeed(agreement)));
  if (agreement._tag !== "Differs") return agreement;
  return (yield* Solve.inOrder(run, build).pipe(Effect.orElseSucceed(() => true)))
    ? agreement
    : ({ _tag: "Skipped", taken: true, order: true } as const);
});

/**
 * Whether an invariant, or the state's schema, can be false at the end of one
 * path. A counterexample counts only when the real code, run on it, breaks it
 * too.
 */
export const check = (
  solver: Smt.Solver,
  aggregate: Aggregate.Any,
  kept: Keeping<Kept>,
  run: Run,
  inputs: Inputs,
  condition: string,
): Effect.Effect<Verdict, Smt.SolverError> =>
  judged(solver, run, condition, (model) => replay(aggregate, kept, run, inputs, model));

/** Whether `condition` can be false on a path: a counterexample counts only when `replay` confirms it. */
const judged = (
  solver: Smt.Solver,
  run: Run,
  condition: string,
  replay: (model: Solve.Model) => Effect.Effect<Verdict, Verdict>,
  /** Terms to read back with the inputs, for the replay. */
  reads: ReadonlyArray<Smt.Term> = [],
): Effect.Effect<Verdict, Smt.SolverError> =>
  condition === "true"
    ? Effect.succeed<Verdict>({ _tag: "Proved" })
    : Solve.solve(solver, run, condition, reads).pipe(
        Effect.flatMap((answer): Effect.Effect<Verdict> =>
          answer._tag === "Unsat"
            ? Effect.succeed({ _tag: "Proved" })
            : answer._tag === "Unknown"
              ? Effect.succeed({ _tag: "Unknown", reason: answer.reason })
              : replay(answer.model).pipe(Effect.catch((verdict) => Effect.succeed(verdict))),
        ),
      );

/**
 * Whether `condition` can be false on a path where no command runs. `confirm`
 * builds the solver's answer as real values and says what the real code makes of it.
 */
export const checkAt = (
  solver: Smt.Solver,
  run: Run,
  condition: string,
  confirm: (build: Build) => Effect.Effect<Verdict, Verdict>,
): Effect.Effect<Verdict, Smt.SolverError> =>
  judged(solver, run, condition, (model) =>
    confirm((what, value) => {
      const built = Symbolic.concretize(value, model, run.lists);
      return "value" in built
        ? Effect.succeed(built.value)
        : Effect.fail(unconfirmed(`the solver found inputs, but ${built.reason} (${what})`));
    }),
  );

/** One step the real code of a decision took: what it left of every instance it read. */
export interface DecisionMoved {
  readonly ran: Decide.Ran & { readonly _tag: "Accepted" };
  /** The stream of each instance the prover gave a state, in the order it read them. */
  readonly streams: ReadonlyArray<string>;
  readonly command: unknown;
  readonly context: Context.Context<never>;
}

/** Something a decision must keep true of the step it takes. */
export interface DecisionKept {
  readonly what: string;
  readonly holds: (moved: DecisionMoved) => boolean;
  /** What a counterexample shows as the states before and after, in place of the ones the decision read. */
  readonly shown?: (moved: DecisionMoved) => { readonly state: unknown; readonly after: unknown };
}

/** An aggregate's invariant or transition, on the instance a decision read at this place. */
export const onInstance = (aggregate: Aggregate.Any, name: string, slot: number): DecisionKept => ({
  what: `${aggregate.aggregateName}.${name}`,
  holds: (moved) => {
    const wrote = moved.ran.wrote.find((wrote) => wrote.stream === moved.streams[slot]);
    return (
      !wrote ||
      wrote.events.length === 0 ||
      rules(aggregate)[name]!({
        before: wrote.before,
        after: wrote.after,
        command: moved.command,
        events: wrote.events,
        context: moved.context,
      })
    );
  },
});

/** That every instance a decision read is left in its state's schema. */
export const schemas: DecisionKept = {
  what: "the states' schemas",
  holds: (moved) =>
    moved.ran.wrote.every((wrote) => Schema.is(wrote.aggregate.definition.state)(wrote.after)),
};

/** One of a decision's own transitions, on the step it took. */
export const transition = (decision: Decision.Any, name: string): DecisionKept => ({
  what: name,
  holds: (moved) => {
    const holds = decision.definition.transitions?.[name];
    if (!holds) return true;
    const wrote = new Map(moved.ran.wrote.map((wrote) => [wrote.stream, wrote]));
    const made = holds({
      before: Decide.byName(moved.ran.streams, (stream) => wrote.get(stream)?.before),
      after: Decide.byName(moved.ran.streams, (stream) => wrote.get(stream)?.after),
      command: moved.command,
      events: moved.ran.events,
    });
    return (
      (Effect.isEffect(made)
        ? made.pipe(
            Effect.provideContext(moved.context as Context.Context<unknown>),
            Effect.runSync,
          )
        : made) === true
    );
  },
});

/** What a decision's real code is given on one path: the solver's values, built as real ones. */
interface DecisionInputs {
  readonly states: Map<string, { readonly state: unknown; readonly version: number }>;
  /** The stream of each instance the prover gave a state, in the order it read them. */
  readonly streams: ReadonlyArray<string>;
  readonly command: { readonly _tag: string };
  readonly context: Context.Context<never>;
  /** What each request context the decision read held. */
  readonly shown: ReadonlyArray<{ readonly name: string; readonly value: unknown }>;
  readonly now: DateTime.Utc;
  readonly commandId: string;
}

/**
 * Build the states, command and context of one path of a decision from the
 * solver's answer. Fails with why they are not inputs the real code takes.
 */
const decisionInputs = Effect.fn(function* (
  decision: Decision.Any,
  /** The aggregate of each instance read, in the order the step read them. */
  aggregates: ReadonlyArray<Aggregate.Any>,
  run: Run,
  step: DecisionStep,
  model: Solve.Model,
) {
  const build = (what: string, value: V) => {
    const built = Symbolic.concretize(value, model, run.lists);
    return "value" in built
      ? Effect.succeed(built.value)
      : Effect.fail(`the solver found inputs, but ${built.reason} (${what})`);
  };
  const states = new Map<string, { readonly state: unknown; readonly version: number }>();
  const streams: Array<string> = [];
  for (const [index, slot] of step.slots.entries()) {
    const aggregate = aggregates[index]!;
    const state = yield* build("state", slot.state);
    if (!Schema.is(aggregate.definition.state)(state))
      return yield* Effect.fail(
        `the solver's state ${Symbolic.show(state)} is not one the schema of ${aggregate.aggregateName} allows`,
      );
    const invariants = (aggregate.definition.invariants ?? {}) as unknown as Record<
      string,
      (state: unknown) => boolean
    >;
    for (const [name, holds] of Object.entries(invariants)) {
      const kept = yield* Effect.try(() => holds(state)).pipe(
        Effect.mapError(() => `${name} threw on the solver's state`),
      );
      if (!kept)
        return yield* Effect.fail(
          `the solver's state ${Symbolic.show(state)} already breaks ${aggregate.aggregateName}.${name}, which the prover could not read`,
        );
    }
    const stream = `${aggregate.aggregateName}/${String(yield* build("id", slot.id))}`;
    if (states.has(stream))
      return yield* Effect.fail(`the solver gave two instances the one id ${stream}`);
    states.set(stream, { state, version: (yield* build("version", slot.version)) as number });
    streams.push(stream);
  }
  const { _tag: tag, ...fields } = (yield* build("command", step.inputs.command)) as {
    readonly _tag: string;
  };
  const cls = decision.command as unknown as new (fields: object) => { readonly _tag: string };
  const command = yield* Effect.try(() => new cls(fields)).pipe(
    Effect.mapError(() => `${tag} refuses the solver's input ${Symbolic.show(fields)}`),
  );
  let context = Context.empty() as Context.Context<unknown>;
  const shown: Array<{ name: string; value: unknown }> = [];
  for (const [key, entry] of run.contexts) {
    const value = yield* build(key, entry.value);
    context = Context.add(context, entry.tag as Context.Key<unknown, unknown>, value);
    shown.push({ name: key.slice(key.lastIndexOf("/") + 1), value });
  }
  const made: DecisionInputs = {
    states,
    streams,
    command,
    context: context as Context.Context<never>,
    shown,
    now: (yield* build("now", step.inputs.now)) as DateTime.Utc,
    commandId: (yield* build("commandId", step.inputs.commandId)) as string,
  };
  return made;
});

/** Build a decision's counterexample as real values, and run the real `decide` and `evolve` on it. */
const replayDecision = Effect.fn(function* (
  decision: Decision.Any,
  /** The aggregate of each instance read, in the order the step read them. */
  aggregates: ReadonlyArray<Aggregate.Any>,
  given: Keeping<DecisionKept>,
  run: Run,
  step: DecisionStep,
  model: Solve.Model,
) {
  const build = (what: string, value: Parameters<typeof Symbolic.concretize>[0]) => {
    const built = Symbolic.concretize(value, model, run.lists);
    return "value" in built
      ? Effect.succeed(built.value)
      : Effect.fail(unconfirmed(`the solver found inputs, but ${built.reason} (${what})`));
  };
  const kept = yield* keeping(given, build);
  const { states, streams, command, context, shown, now, commandId } = yield* decisionInputs(
    decision,
    aggregates,
    run,
    step,
    model,
  ).pipe(Effect.mapError(unconfirmed));
  const tag = command._tag;
  const ran = yield* attempt(`${tag} threw`, () =>
    Decide.run(decision, command, states, { now, commandId, context }),
  );
  const before = () =>
    Symbolic.show(Decide.byName(ranStreams(ran, step, streams), (s) => states.get(s)?.state));
  if (ran._tag === "Rejected")
    return unconfirmed(
      `the solver found ${Symbolic.show(command)} on ${before()}, but the real code rejects it with ${Symbolic.show(ran.rejection)}`,
    );
  if (ran._tag === "Unpredictable")
    return unconfirmed(
      `the solver found ${Symbolic.show(command)} on ${before()}, but the real code fails on it: ${Cause.pretty(ran.cause)}`,
    );
  const moved: DecisionMoved = { ran, streams, command, context };
  const holds = yield* attempt(`${kept.what} threw`, () => kept.holds(moved));
  if (holds)
    return unconfirmed(
      `the solver found ${Symbolic.show(command)} on ${before()}, but the real code keeps ${kept.what} on it`,
    );
  const wrote = new Map(ran.wrote.map((wrote) => [wrote.stream, wrote]));
  const verdict: Verdict = {
    _tag: "Violated",
    counterexample: {
      state: Decide.byName(ran.streams, (stream) => wrote.get(stream)?.before),
      command,
      context: shown,
      now,
      events: ran.events,
      after: Decide.byName(ran.streams, (stream) => wrote.get(stream)?.after),
      ...kept.shown?.(moved),
    },
  };
  return verdict;
});

/** The streams each name in `reads` stands for: the real ones, or as the prover read them. */
const ranStreams = (
  ran: Decide.Ran,
  step: DecisionStep,
  streams: ReadonlyArray<string>,
): Readonly<Record<string, string | ReadonlyArray<string>>> =>
  ran._tag === "Accepted" ? ran.streams : namedStreams(step, streams);

/** The streams each name in `reads` stands for, as the prover read them. */
const namedStreams = (
  step: DecisionStep,
  streams: ReadonlyArray<string>,
): Readonly<Record<string, string | ReadonlyArray<string>>> =>
  Object.fromEntries(
    Object.entries(step.names).map(([name, index]) => [
      name,
      typeof index === "number" ? streams[index]! : index.map((at) => streams[at]!),
    ]),
  );

/** What the prover read a decision to do on one path. */
export type DecisionRead = DecisionStep["applied"];

/**
 * Pick inputs that take one path through a decision, run its real `decide`
 * and each instance's real `evolve` on them, and say whether they do what the
 * prover read: the same rejection, or the same events and the same state of
 * every instance it read.
 */
export const agreeDecision = Effect.fn(function* (
  solver: Smt.Solver,
  decision: Decision.Any,
  /** The aggregate of each instance read, in the order the step read them. */
  aggregates: ReadonlyArray<Aggregate.Any>,
  run: Run,
  step: DecisionStep,
) {
  const skipped: Agreement = { _tag: "Skipped", taken: true };
  const read = step.applied;
  const after = (index: number): V =>
    read._tag === "Changed"
      ? (read.parts.find((part) => part.slot === index)?.state ?? step.slots[index]!.state)
      : step.slots[index]!.state;
  const outputs = new Map<string, Smt.Term>();
  if (read._tag === "Rejected") Solve.computed(read.rejection, outputs, run.lists);
  if (read._tag === "Changed") {
    for (const part of read.parts) Solve.computed(part.state, outputs, run.lists);
    for (const event of read.events) Solve.computed(event, outputs, run.lists);
  }
  // An id `keyOf` builds from the command is computed too: the real `keyOf` reads the
  // stream it names, so the states the solver picked have to be put there.
  for (const slot of step.slots) Solve.computed(slot.id, outputs, run.lists);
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
    const given = yield* decisionInputs(decision, aggregates, run, step, model).pipe(
      Effect.mapError(() => skipped),
    );
    const { states, streams, command, context, now, commandId } = given;
    const before = Decide.byName(
      namedStreams(step, streams),
      (stream) => states.get(stream)?.state,
    );
    const on = `${Symbolic.show(command)} on ${Symbolic.show(before)}`;
    const ran = () => Decide.run(decision, command, states, { now, commandId, context });
    // A decision the prover read to die: the real one throws on the same inputs too.
    if (read._tag === "Rejected" && read.defect) {
      const thrown = yield* Effect.try(ran).pipe(
        // An effect that dies is one `Decide.run` cannot finish: it gives the cause, and does not throw.
        Effect.map((ran) =>
          ran._tag === "Unpredictable" && Cause.hasDies(ran.cause)
            ? Cause.squash(ran.cause)
            : undefined,
        ),
        Effect.catch((cause) => Effect.succeed(cause.cause)),
      );
      if (thrown === undefined)
        return {
          _tag: "Differs",
          reason: `the prover read ${on} as dying, and the real code does not`,
        } as const;
      return {
        _tag: "Dies",
        counterexample: {
          state: before,
          command,
          context: given.shown,
          now,
          events: [],
          after: before,
        },
        // The first line of what it threw, as Effect prints a defect: the error, without its stack.
        defect: Cause.pretty(Cause.die(thrown)).split("\n")[0]!,
      } as const;
    }
    // Real code that throws where the prover read none of that is a difference, not a crash.
    const real = yield* Effect.try({
      try: ran,
      catch: (cause): Agreement => ({
        _tag: "Differs",
        reason: `the prover read ${on}, and the real code threw: ${Cause.pretty(Cause.die(cause)).split("\n")[0]!}`,
      }),
    });
    // A command that fails is one whose fields a schema the prover does not read refuses.
    if (real._tag === "Unpredictable") return skipped;
    const wrote = new Map(
      real._tag === "Accepted" ? real.wrote.map((wrote) => [wrote.stream, wrote]) : [],
    );
    const did =
      real._tag === "Rejected"
        ? `rejects it with ${Symbolic.show(real.rejection)}`
        : real.events.length === 0
          ? "records nothing"
          : `records ${real.events.map(Symbolic.show).join(", ")} and leaves ${Symbolic.show(
              Decide.byName(real.streams, (stream) => wrote.get(stream)?.after),
            )}`;
    const differs = (what: string): Agreement => ({
      _tag: "Differs",
      reason: `the prover read ${on} as ${what}, and the real code ${did}`,
    });
    if (read._tag === "Rejected") {
      const rejection = yield* build(read.rejection);
      return real._tag === "Rejected" && Solve.carries(real.rejection, rejection)
        ? ({ _tag: "Agreed" } as const)
        : differs(`rejected with ${Symbolic.show(rejection)}`);
    }
    if (read._tag === "Unchanged")
      return real._tag === "Accepted" && real.events.length === 0
        ? ({ _tag: "Agreed" } as const)
        : differs("recording nothing");
    const events: Array<unknown> = [];
    for (const event of read.events) events.push(yield* build(event));
    const left: Array<unknown> = [];
    for (const index of step.slots.keys()) left.push(yield* build(after(index)));
    const shownAfter = Decide.byName(
      namedStreams(step, streams),
      (stream) => left[streams.indexOf(stream)],
    );
    return real._tag === "Accepted" &&
      real.events.length === events.length &&
      real.events.every((event, index) => Solve.carries(event, events[index])) &&
      streams.every(
        (stream, index) =>
          wrote.has(stream) && Solve.canon(wrote.get(stream)!.after) === Solve.canon(left[index]),
      )
      ? ({ _tag: "Agreed" } as const)
      : differs(
          `recording ${events.map(Symbolic.show).join(", ")} and leaving ${Symbolic.show(shownAfter)}`,
        );
  });
  const agreement = yield* tried.pipe(Effect.catch((agreement) => Effect.succeed(agreement)));
  if (agreement._tag !== "Differs") return agreement;
  return (yield* Solve.inOrder(run, build).pipe(Effect.orElseSucceed(() => true)))
    ? agreement
    : ({ _tag: "Skipped", taken: true, order: true } as const);
});

/**
 * Whether something a decision must keep can be false at the end of one path.
 * A counterexample counts only when the real `decide` and `evolve`, run on
 * it, break it too.
 */
export const checkDecision = (
  solver: Smt.Solver,
  decision: Decision.Any,
  aggregates: ReadonlyArray<Aggregate.Any>,
  kept: Keeping<DecisionKept>,
  run: Run,
  step: DecisionStep,
  condition: string,
): Effect.Effect<Verdict, Smt.SolverError> => {
  // An id `keyOf` builds from the command is a term of its own, not an input: it is read
  // back with the inputs, so that the replay names the stream the real `keyOf` reads.
  const ids = new Map<string, Smt.Term>();
  for (const slot of step.slots) Solve.computed(slot.id, ids, run.lists);
  return judged(
    solver,
    run,
    condition,
    (model) => replayDecision(decision, aggregates, kept, run, step, model),
    [...ids.values()].filter((term) => !run.declarations.has(term.text)),
  );
};
