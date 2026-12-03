import type { Interpreter } from "@alchemy.run/formal-effect/Interpreter";
import type * as Smt from "@alchemy.run/formal-effect/Smt";
import * as Solve from "@alchemy.run/formal-effect/Solve";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as Effect from "effect/Effect";
import type * as Aggregate from "../../Aggregate.ts";
import * as Induction from "./Induction.ts";
import * as Paths from "./Paths.ts";
import * as Rest from "./Rest.ts";

type V = Value.V;

// A model's invariant about many instances at once, proved for every sequence
// of commands. The rule is taken to hold of any model: the instances a step
// touches, in any state their rules allow, and all the others, which the proof
// does not look into. One step is taken, and the rule has to hold after it.
// A step is a new instance being addressed, one command, or one decision.
// Whatever policies, sagas and schedules do, they do by sending those.

/** An aggregate of the model, as a proof reads it. */
export interface Agg {
  readonly cls: Aggregate.Any;
  readonly name: string;
  readonly definition: Paths.Definition;
  readonly initial: V;
  readonly commands: ReadonlyArray<Paths.CommandClass>;
}

export interface Subject {
  /** The model's definition, where its invariants are written. */
  readonly model: Paths.Definition;
  /** The invariants to prove, by name. */
  readonly names: ReadonlyArray<string>;
  readonly aggs: ReadonlyArray<Agg>;
  readonly decisions: ReadonlyArray<Induction.DecisionImpl>;
  /**
   * Something changes the events an instance holds after they are recorded: a
   * rule that reads them is not proved by what each command records.
   */
  readonly rewritten: boolean;
  /** The views and projections a rule can read, by name: a proof does not follow them. */
  readonly views: ReadonlyArray<string>;
}

/** How far one invariant is proved: the step the proof fails on or could not read, and why. */
export interface Row {
  readonly name: string;
  readonly proved: boolean;
  readonly by: string | undefined;
  readonly why: string | undefined;
}

/** One instance as a rule is given it: its id, its state, and the events it recorded. */
interface Inst {
  readonly agg: string;
  readonly id: V;
  readonly state: V;
  /** The events the step recorded on it, after the ones it held. */
  readonly recorded: ReadonlyArray<V>;
  /** It held events before the step, which the proof does not look into: by this name. */
  readonly history: string | undefined;
}

/** The model a rule is given: each aggregate's known instances, and the rest of them. */
const world = (
  interpreter: Interpreter,
  subject: Subject,
  known: ReadonlyArray<Inst>,
  /** Whether the model holds instances the proof does not look into. */
  others: boolean,
): V => {
  const instance = (inst: Inst): V => {
    const fields: Record<string, V> = { id: inst.id, state: inst.state };
    if (subject.rewritten)
      Rest.unknown(
        interpreter,
        fields,
        "events",
        "the events an instance recorded, which a rewrite or a compaction of the model changes",
      );
    else
      fields.events = Rest.make(
        interpreter,
        inst.recorded,
        inst.history === undefined ? [] : [{ key: inst.history }],
      );
    return Value.obj(fields);
  };
  const lists: Record<string, V> = Object.fromEntries(
    subject.aggs.map((agg) => [
      agg.name,
      Rest.make(
        interpreter,
        known.filter((inst) => inst.agg === agg.name).map(instance),
        others ? [{ key: `the other ${agg.name}` }] : [],
      ),
    ]),
  );
  for (const view of subject.views)
    Rest.unknown(interpreter, lists, view, `${view}, which a proof does not follow`);
  return Value.obj(lists);
};

/** The rule on a model, as a formula. It may split the path. */
const holds = (
  interpreter: Interpreter,
  subject: Subject,
  name: string,
  model: V,
): Value.Eval<string> =>
  Effect.gen(function* () {
    const site = Paths.siteOf(subject.model);
    const node = Paths.ruleNode(subject.model, name);
    if (!node) return yield* Value.notTranslated(site, `the invariant ${name} is not written here`);
    const rule = yield* interpreter.evaluate(node, interpreter.moduleEnv(subject.model.module));
    const value = yield* Paths.strict(interpreter.call(rule, [model], site), site, name);
    const truth = yield* interpreter.truth(value, site);
    return typeof truth === "boolean" ? String(truth) : truth;
  });

/** Before a step and after it, where the step changed something. */
interface Moved {
  readonly before: ReadonlyArray<Inst>;
  readonly after: ReadonlyArray<Inst>;
  /** Whether there are instances besides these: a model with nothing in it has none. */
  readonly others: boolean;
}

/**
 * Take every path of one step. On each, the rule is assumed of the model
 * before and asked of the model after. `undefined` when every path keeps it,
 * and otherwise why the step does not prove it.
 */
const across = Effect.fn(function* (
  solver: Smt.Solver,
  interpreter: Interpreter,
  subject: Subject,
  name: string,
  step: (run: Value.Run) => Value.Eval<Moved | undefined>,
) {
  let paths = 0;
  let prefix: ReadonlyArray<number> | undefined = [];
  while (prefix) {
    if (++paths > Induction.MAX_PATHS) return `it has more than ${Induction.MAX_PATHS} paths`;
    const run = new Value.Run(prefix);
    interpreter.current.run = run;
    const taken = yield* Effect.gen(function* () {
      const moved = yield* step(run);
      if (!moved) return undefined;
      const before = yield* holds(
        interpreter,
        subject,
        name,
        world(interpreter, subject, moved.before, moved.others),
      );
      const after = yield* holds(
        interpreter,
        subject,
        name,
        world(interpreter, subject, moved.after, moved.others),
      );
      return `(=> ${before} ${after})`;
    }).pipe(
      Effect.map((condition) => ({ _tag: "Ran", condition }) as const),
      Effect.catchTags({
        Infeasible: () => Effect.succeed({ _tag: "Infeasible" } as const),
        NotTranslated: (error) => Effect.succeed({ _tag: "Stopped", error } as const),
        Rejected: () => Effect.succeed({ _tag: "Infeasible" } as const),
      }),
    );
    prefix = Value.nextPrefix(run.taken);
    // What the rule read that a proof has no answer for says more than where reading it stopped.
    const misread = Rest.misread(run);
    if (misread !== undefined) return `the rule reads ${misread}`;
    if (taken._tag === "Stopped")
      return `the prover does not read ${taken.error.file}:${taken.error.line}: ${taken.error.reason}`;
    // A list an input holds was tried only up to a length: the proof is of those.
    if (run.bounds.size > 0) return "it reads a list the prover tries only up to a length";
    if (taken._tag !== "Ran" || taken.condition === undefined) continue;
    const answer = yield* Solve.solve(solver, run, taken.condition);
    if (answer._tag === "Sat") return "it can break the rule from a model the rules allow";
    if (answer._tag === "Unknown") return `the solver gave up: ${answer.reason}`;
  }
  return undefined;
});

/** An instance in any state its aggregate's rules allow, with any events behind it. */
const existing = (interpreter: Interpreter, agg: Agg, label: string): Value.Eval<Inst> =>
  Effect.gen(function* () {
    const run = interpreter.current.run;
    const id: V = { _tag: "Term", term: run.constant(`${label}.id`, "String") };
    const state = yield* Paths.assumed(interpreter, agg.definition, `${label}.state`);
    return { agg: agg.name, id, state, recorded: [], history: `the events of ${label}` };
  });

/**
 * How far each invariant is proved. Each step has to keep the invariant by
 * itself: nothing is assumed of the model but that the invariant holds and
 * that each instance satisfies its own aggregate's rules.
 */
export const rows = Effect.fn(function* (
  solver: Smt.Solver,
  interpreter: Interpreter,
  subject: Subject,
) {
  const made: Array<Row> = [];
  for (const name of subject.names) {
    const steps: Array<{
      readonly by: string;
      readonly step: (run: Value.Run) => Value.Eval<Moved | undefined>;
    }> = [
      // A model with nothing in it: there is nothing to assume, and the rule has to hold.
      {
        by: "a model with nothing in it",
        step: () => Effect.succeed({ before: [], after: [], others: false }),
      },
      // An instance nobody addressed yet is addressed: it is there, as a new one is.
      ...subject.aggs.map((agg) => ({
        by: `a new ${agg.name}`,
        step: (run: Value.Run) =>
          Effect.succeed({
            before: [],
            after: [
              {
                agg: agg.name,
                id: { _tag: "Term", term: run.constant("new.id", "String") } as V,
                state: agg.initial,
                recorded: [],
                history: undefined,
              },
            ],
            others: true,
          }),
      })),
      ...subject.aggs.flatMap((agg) =>
        agg.commands.map((command) => ({
          by: `${agg.name}.${command.tag}`,
          step: (run: Value.Run) =>
            Effect.gen(function* () {
              const inst = yield* existing(interpreter, agg, "it");
              const version = run.constant("version", "Int");
              run.assume(`(>= ${version.text} 0)`);
              const stepped = yield* Paths.step(
                interpreter,
                agg.definition,
                command,
                inst.state,
                { _tag: "Term", term: version },
                "",
                { id: inst.id },
              );
              if (stepped.applied._tag !== "Changed") return undefined;
              return {
                before: [inst],
                after: [
                  { ...inst, state: stepped.applied.state, recorded: stepped.applied.events },
                ],
                others: true,
              };
            }),
        })),
      ),
      ...subject.decisions.map((impl) => ({
        by: impl.command.tag,
        step: (run: Value.Run) =>
          Effect.gen(function* () {
            const { read, slotOf } = Induction.reader(interpreter, impl, run);
            const stepped = yield* Paths.decided(
              interpreter,
              impl.definition,
              impl.command,
              "",
              slotOf,
            );
            const applied = stepped.applied;
            if (applied._tag !== "Changed") return undefined;
            const before = stepped.slots.map((slot, index): Inst => ({
              agg: read.find((one) => one.slot === slot)!.cls.aggregateName,
              id: slot.id,
              state: slot.state,
              recorded: [],
              history: `the events of read${index + 1}`,
            }));
            return {
              before,
              after: before.map((inst, index) => {
                const part = applied.parts.find((part) => part.slot === index);
                return part ? { ...inst, state: part.state, recorded: part.events } : inst;
              }),
              others: true,
            };
          }),
      })),
    ];
    let failed: { readonly by: string; readonly why: string } | undefined;
    for (const { by, step } of steps) {
      const why = yield* across(solver, interpreter, subject, name, step);
      if (why === undefined) continue;
      failed = { by, why };
      break;
    }
    made.push({ name, proved: failed === undefined, by: failed?.by, why: failed?.why });
  }
  return made;
});
