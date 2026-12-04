import type { Interpreter } from "@alchemy.run/formal-effect/Interpreter";
import type * as Smt from "@alchemy.run/formal-effect/Smt";
import * as Solve from "@alchemy.run/formal-effect/Solve";
import * as Symbolic from "@alchemy.run/formal-effect/Symbolic";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as Effect from "effect/Effect";
import type * as Aggregate from "../../Aggregate.ts";
import * as History from "./History.ts";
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
  /** The model's invariants that are proved already, by name: a proof may start from them. */
  readonly lemmas: ReadonlyArray<string>;
  readonly aggs: ReadonlyArray<Agg>;
  readonly decisions: ReadonlyArray<Induction.DecisionImpl>;
  /** The rewrites of the model: each changes the events one instance holds, or removes it. */
  readonly rewrites: ReadonlyArray<Rewrite>;
  /** The compactions of the model, each with its aggregate: one puts a roll-up where events were. */
  readonly compactions: ReadonlyArray<{ readonly name: string; readonly agg: string }>;
  /**
   * A rewrite or a compaction is not written where the prover reads it: a
   * rule that reads events is not proved by what each command records.
   */
  readonly unread: boolean;
  /** The projections given every event of some classes, as its instance records it. */
  readonly projections: ReadonlyArray<Projection>;
  /** The views, and the projections keyed some other way, by name: a proof does not follow them. */
  readonly views: ReadonlyArray<string>;
  /** The views a proof follows: each key's state, folded from the events a step records. */
  readonly folded: ReadonlyArray<View>;
  /**
   * Give the events a step recorded to every view that reads them, as the
   * kernel does. A key a view already held starts in any state the view's
   * schema allows; one it did not, as a new one. Without it, no view is followed.
   */
  readonly follow?: (
    recorded: ReadonlyArray<{
      readonly agg: string;
      readonly id: V;
      /** The state the step left it in. */
      readonly state: V;
      readonly events: ReadonlyArray<V>;
    }>,
    at: { readonly now: V; readonly commandId: V },
  ) => Value.Eval<Followed>;
  /**
   * The commands callers can send, by tag: set where every other command is
   * sent only by a policy reacting to an event, and `follow` runs those
   * reactions. A step is then one of these with everything that reacts to it,
   * and a command only a policy sends is no step by itself: it is taken where
   * the policy sends it, and nowhere else.
   */
  readonly callers?: ReadonlySet<string>;
}

/** What following a step's events came to. */
export interface Followed {
  readonly slots: ReadonlyArray<Slot>;
  /** Each instance the step touched, as the reactions left it: its state, and what they recorded on it. */
  readonly instances: ReadonlyArray<{ readonly state: V; readonly events: ReadonlyArray<V> }>;
  /**
   * Each instance the reactions reached that the step did not start from: the
   * state it was in, any its rules allow, and what the reactions left of it.
   */
  readonly reached?: ReadonlyArray<{
    readonly agg: string;
    readonly id: V;
    readonly before: V;
    readonly state: V;
    readonly events: ReadonlyArray<V>;
  }>;
  /**
   * What can land between the step's commands, which a reaction sends some
   * time after the event it reacts to. `mover`: each instance the step meets
   * again is as the step left it, so what each command adds is known.
   * `serial`: the step is as good as done all at once, with nothing between.
   */
  readonly between?: { readonly mover: boolean; readonly serial: boolean };
  /** Why the reactions are not followed to their end: the step proves nothing. */
  readonly stopped: string | undefined;
}

/** The instances a step's reactions reached, as the model held them before the step and after. */
const reachedBy = (
  followed: Followed,
): { readonly before: Array<Inst>; readonly after: Array<Inst> } => {
  const before = (followed.reached ?? []).map((one, index): Inst => ({
    agg: one.agg,
    id: one.id,
    state: one.before,
    recorded: [],
    history: `the events of reached${index + 1}`,
    given: `what reached${index + 1} gave`,
  }));
  return {
    before,
    after: before.map((inst, index) => ({
      ...inst,
      state: followed.reached![index]!.state,
      recorded: [...followed.reached![index]!.events],
    })),
  };
};

/** A view a proof follows. */
export interface View {
  readonly name: string;
  /** Any state its schema allows, under a name: what a key the step did not touch holds. */
  readonly any: (name: string, run: Value.Run) => V;
}

/** One key of a view a step folded an event into: what it held, and what it holds. */
export interface Slot {
  readonly view: string;
  readonly key: V;
  /** `undefined` where the view did not hold the key. */
  readonly before: V | undefined;
  /** `undefined` where the view deleted the key. */
  readonly after: V | undefined;
}

/** An event class: its tag, and the schema of each field. */
export interface EventClass {
  readonly tag: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface Rewrite {
  readonly name: string;
  readonly agg: string;
  /** It removes the instance. */
  readonly deletes: boolean;
  readonly written: History.Written;
  /** The schema of each field of its input. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Every class of event an instance of its aggregate can hold. */
  readonly events: ReadonlyArray<EventClass>;
}

export interface Projection {
  readonly name: string;
  /** The aggregates it reads, by name. */
  readonly sources: ReadonlyArray<string>;
  /** The classes of event it is given. */
  readonly on: ReadonlyArray<unknown>;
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
  /** What every projection was given of it before the step, by this name. */
  readonly given: string | undefined;
  /** A rewrite changed the events it held. */
  readonly rewrite?: Rest.Rewriting;
  /** Its state is no longer what the proof knew: why. */
  readonly lost?: string;
  /** A rewrite removed it: what projections were given of it, the proof no longer knows. */
  readonly gone?: true;
}

/**
 * Any event of one of these classes, under a name. What kind it is is an
 * input: one of theirs. What else it holds a proof does not know, and a rule
 * that reads it is not proved.
 */
const anyEvent = (
  interpreter: Interpreter,
  classes: ReadonlyArray<unknown>,
  name: string,
  run: Value.Run,
): V => {
  const all = classes as ReadonlyArray<EventClass>;
  const tag = run.constant(`${name}.event._tag`, "String");
  const one = all.map((cls) => `(= ${tag.text} ${JSON.stringify(cls.tag)})`);
  if (one.length > 0) run.assume(one.length === 1 ? one[0]! : `(or ${one.join(" ")})`);
  const fields: Record<string, V> = { _tag: { _tag: "Term", term: tag } };
  for (const key of new Set(all.flatMap((cls) => Object.keys(cls.fields))))
    if (key !== "_tag")
      Rest.unknown(
        interpreter,
        fields,
        key,
        `${key} of an event a projection was given before, of which a proof knows only the kind`,
      );
  return Value.obj(fields);
};

/**
 * Any one event an aggregate records, under a name, with every field any
 * value its schema allows. Classes that hold the same fields are read as one:
 * which of them it is is an input, and which group a side of the path.
 */
const recordedBy = (interpreter: Interpreter, agg: Agg, name: string): Value.Eval<V> =>
  Effect.gen(function* () {
    const classes = (
      agg.cls as unknown as { readonly definition: { readonly events: ReadonlyArray<EventClass> } }
    ).definition.events;
    const groups: Array<Array<EventClass>> = [];
    for (const cls of classes) {
      const keys = Object.keys(cls.fields).filter((key) => key !== "_tag");
      const like = groups.find(([first]) => {
        const others = Object.keys(first!.fields).filter((key) => key !== "_tag");
        return (
          others.length === keys.length &&
          keys.every((key) => first!.fields[key] === cls.fields[key])
        );
      });
      if (like) like.push(cls);
      else groups.push([cls]);
    }
    const run = interpreter.current.run;
    const kind = run.constant(`${name}.kind`, "Int");
    for (const [index, group] of groups.entries()) {
      if (index < groups.length - 1 && !(yield* interpreter.branch(`(= ${kind.text} ${index})`)))
        continue;
      const [cls] = group;
      const tag = run.constant(`${name}._tag`, "String");
      if (group.length > 1)
        run.assume(
          `(or ${group.map((each) => `(= ${tag.text} ${JSON.stringify(each.tag)})`).join(" ")})`,
        );
      const fields: Record<string, V> = {
        _tag: group.length > 1 ? { _tag: "Term", term: tag } : Value.str(cls!.tag),
      };
      for (const [key, schema] of Object.entries(cls!.fields)) {
        const ast = Symbolic.typeOf(schema);
        if (key === "_tag") continue;
        if (!ast)
          return yield* Value.notTranslated(
            Paths.siteOf(agg.definition),
            `${key} of ${cls!.tag} is not a schema`,
          );
        fields[key] = Symbolic.field(ast, `${name}.${index}.${key}`, key, run);
      }
      return group.length > 1 ? Value.obj(fields) : Value.obj(fields, { kind: "Event", cls });
    }
    return yield* new Value.Infeasible();
  });

/** The model a rule is given: each aggregate's known instances, and the rest of them. */
const world = (
  interpreter: Interpreter,
  subject: Subject,
  known: ReadonlyArray<Inst>,
  /** Whether the model holds instances the proof does not look into. */
  others: boolean,
  /** Every instance the step touched, before it or after: none of the others is one of them. */
  apart: ReadonlyArray<Inst>,
  /** The keys of the views the step folded into, and which side of the step this is. */
  slots: ReadonlyArray<Slot> | undefined,
  side: "before" | "after",
): V => {
  /** Any one event of a part of an instance's events, where no rewrite or compaction changes them. */
  const eventSample = (
    name: string,
    part: string,
  ): { readonly loose?: true; readonly sample?: (label: string) => Value.Eval<Rest.Sample> } => {
    const agg = subject.aggs.find((each) => each.name === name);
    return !agg || subject.unread || subject.rewrites.length + subject.compactions.length > 0
      ? {}
      : {
          // It says what an event is like, for a sum over them: no rule is tied to one.
          loose: true as const,
          sample: (label: string) =>
            Effect.map(recordedBy(interpreter, agg, `${part}.${label}`), (value) => ({
              value,
              facts: [],
            })),
        };
  };
  const instance = (inst: Inst): V => {
    const fields: Record<string, V> = { id: inst.id };
    if (inst.lost === undefined) fields.state = inst.state;
    else Rest.unknown(interpreter, fields, "state", inst.lost);
    if (subject.unread)
      Rest.unknown(
        interpreter,
        fields,
        "events",
        "the events an instance recorded, which a rewrite or a compaction the prover does not read changes",
      );
    else
      fields.events = Rest.make(
        interpreter,
        inst.recorded,
        inst.history === undefined
          ? []
          : [
              {
                key: inst.history,
                ...(inst.rewrite ? { rewrite: inst.rewrite } : {}),
                ...eventSample(inst.agg, inst.history),
              },
            ],
      );
    return Value.obj(fields);
  };
  const lists: Record<string, V> = Object.fromEntries(
    subject.aggs.map((agg) => [
      agg.name,
      Rest.make(
        interpreter,
        known.filter((inst) => inst.agg === agg.name && !inst.gone).map(instance),
        others
          ? [
              {
                key: `the other ${agg.name}`,
                // Any one of the others: no instance the step touched, in any state its rules allow.
                sample: (name: string) =>
                  Effect.gen(function* () {
                    const run = interpreter.current.run;
                    const id: V = { _tag: "Term", term: run.constant(`${name}.id`, "String") };
                    for (const other of apart)
                      if (other.agg === agg.name)
                        run.assume(
                          `(not (= ${Paths.addressOf(id)!} ${Paths.addressOf(other.id)!}))`,
                        );
                    const state = yield* Paths.assumed(
                      interpreter,
                      agg.definition,
                      `${name}.state`,
                    );
                    const fields: Record<string, V> = { id, state };
                    if (subject.unread || subject.rewrites.length + subject.compactions.length > 0)
                      Rest.unknown(
                        interpreter,
                        fields,
                        "events",
                        "the events of an instance the step did not touch, in a model whose events are rewritten",
                      );
                    else
                      fields.events = Rest.make(
                        interpreter,
                        [],
                        [{ key: `the events of ${name}`, ...eventSample(agg.name, name) }],
                      );
                    return { value: Value.obj(fields), facts: [] };
                  }),
              },
            ]
          : [],
      ),
    ]),
  );
  // A projection holds a row for each event it was given: the ones the step recorded,
  // and what it was given before, which no step takes back.
  for (const projection of subject.projections) {
    const from = known.filter((inst) => projection.sources.includes(inst.agg));
    lists[projection.name] = Rest.make(
      interpreter,
      from.flatMap((inst) =>
        inst.recorded
          .filter((event) => event._tag === "Obj" && projection.on.includes(event.brand?.cls))
          .map((event) => Value.obj({ id: inst.id, event, state: Value.undef })),
      ),
      [
        ...from.flatMap((inst) =>
          inst.given === undefined
            ? []
            : [
                {
                  key: `${inst.given} to ${projection.name}`,
                  // A row holds the event as a rewrite left it.
                  ...(inst.rewrite?.rows ? { rewrite: inst.rewrite.rows } : {}),
                  // Any row it gave: under its own id, of an event the projection is given.
                  sample: (name: string) =>
                    Effect.sync(() => ({
                      value: Value.obj({
                        id: inst.id,
                        event: anyEvent(interpreter, projection.on, name, interpreter.current.run),
                        state: Value.undef,
                      }),
                      facts: [],
                    })),
                },
              ],
        ),
        ...(others
          ? [
              {
                key: `the other rows of ${projection.name}`,
                // Any row of an instance the step did not touch.
                sample: (name: string) =>
                  Effect.sync(() => {
                    const run = interpreter.current.run;
                    const id: V = { _tag: "Term", term: run.constant(`${name}.id`, "String") };
                    for (const other of apart)
                      if (projection.sources.includes(other.agg))
                        run.assume(
                          `(not (= ${Paths.addressOf(id)!} ${Paths.addressOf(other.id)!}))`,
                        );
                    return {
                      value: Value.obj({
                        id,
                        event: anyEvent(interpreter, projection.on, name, run),
                        state: Value.undef,
                      }),
                      facts: [],
                    };
                  }),
              },
            ]
          : []),
      ],
    );
  }
  for (const view of subject.folded) {
    // A step that rewrites or rolls up events gives the views nothing a proof follows.
    if (!slots) {
      Rest.unknown(
        interpreter,
        lists,
        view.name,
        `${view.name}, which a proof does not follow across a rewrite or a compaction`,
      );
      continue;
    }
    const own = slots.filter((slot) => slot.view === view.name);
    lists[view.name] = Rest.make(
      interpreter,
      own.flatMap((slot) => {
        const state = slot[side];
        return state === undefined ? [] : [Value.obj({ id: slot.key, state })];
      }),
      others
        ? [
            {
              key: `the other ${view.name}`,
              // Any other key: none the step folded into, in any state the view's schema allows.
              sample: (name: string) =>
                Effect.sync(() => {
                  const run = interpreter.current.run;
                  const id: V = { _tag: "Term", term: run.constant(`${name}.id`, "String") };
                  for (const slot of own) {
                    const other = Paths.addressOf(slot.key);
                    if (other !== undefined)
                      run.assume(`(not (= ${Paths.addressOf(id)!} ${other}))`);
                  }
                  return {
                    value: Value.obj({ id, state: view.any(`${name}.state`, run) }),
                    facts: [],
                  };
                }),
            },
          ]
        : [],
    );
  }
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
  /** The keys of the views the step folded into: `undefined` where a proof does not follow them. */
  readonly slots?: ReadonlyArray<Slot> | undefined;
  /** What can land between the step's commands: see `Followed.between`. */
  readonly between?: Followed["between"];
}

/**
 * Take every path of one step. On each, the rule is assumed of the model
 * before and asked of the model after. `undefined` when every path keeps it,
 * and otherwise why the step does not prove it.
 */
const BREAKS = "it can break the rule from a model the rules allow";

/**
 * A rule that compares what is added up, and nothing else: one comparison of
 * sums. Each command adds to the sums what it adds wherever it lands among
 * other commands, so such a rule holds once every step's commands have landed
 * if each step, taken at once, keeps it.
 */
const ADDS = /^(true|\((=|<=|>=|<|>) (?!.*\((and|or|not|ite|=>|distinct) ).*\))$/s;

/** The most paths a proof takes where each sum is tied to an item: they double with each sum. */
const TIED_PATHS = 512;

const across = Effect.fn(function* (
  solver: Smt.Solver,
  interpreter: Interpreter,
  subject: Subject,
  name: string,
  /** The rules taken to hold before the step: this one, and the others still standing. */
  assumed: ReadonlyArray<string>,
  step: (run: Value.Run) => Value.Eval<Moved | undefined>,
) {
  // First without tying a sum to an item, which most proofs do not need and which doubles
  // the paths for each sum. One that fails for want of it is tried again with it.
  const plain = yield* acrossWith(solver, interpreter, subject, name, assumed, step, false);
  if (plain !== BREAKS) return plain;
  const tied = yield* acrossWith(solver, interpreter, subject, name, assumed, step, true);
  return tied === undefined ? undefined : BREAKS;
});

const acrossWith = Effect.fn(function* (
  solver: Smt.Solver,
  interpreter: Interpreter,
  subject: Subject,
  name: string,
  assumed: ReadonlyArray<string>,
  step: (run: Value.Run) => Value.Eval<Moved | undefined>,
  sums: boolean,
) {
  let paths = 0;
  let prefix: ReadonlyArray<number> | undefined = [];
  const limit = sums ? TIED_PATHS : Induction.MAX_PATHS;
  while (prefix) {
    if (++paths > limit) return `it has more than ${limit} paths`;
    const run = new Value.Run(prefix);
    interpreter.current.run = run;
    const taken = yield* Effect.gen(function* () {
      const moved = yield* step(run);
      if (!moved) return undefined;
      if (moved.between && !moved.between.mover)
        return yield* Value.notTranslated(
          Paths.siteOf(subject.model),
          "something else can change an instance between two commands of the step, which a reaction sends some time apart",
        );
      // Something can land between the step's commands. A rule that only adds up is kept
      // all the same, since each command adds what it adds wherever it lands: but nothing
      // may be assumed that holds only once every reaction has run.
      const loose = moved.between !== undefined && !moved.between.serial;
      const apart = [...moved.before, ...moved.after];
      Rest.reading(run, "assumed");
      // One the prover cannot read on the model before is left out, which only weakens what is assumed.
      const before: Array<string> = [];
      for (const other of assumed) {
        if (loose && other !== name && !subject.lemmas.includes(other)) continue;
        const held = yield* holds(
          interpreter,
          subject,
          other,
          world(interpreter, subject, moved.before, moved.others, apart, moved.slots, "before"),
        ).pipe(Effect.catchTag("NotTranslated", () => Effect.succeed(undefined)));
        // So is one that reads what a proof has no answer for, unless it is the rule being proved.
        if (other !== name && Rest.misread(run) !== undefined) {
          Rest.forget(run);
          continue;
        }
        // What is assumed is a condition of the path: a side of a test it rules out is not taken.
        if (held !== undefined) {
          before.push("true");
          run.assume(held);
        }
      }
      Rest.reading(run, "shown");
      const after = yield* holds(
        interpreter,
        subject,
        name,
        world(interpreter, subject, moved.after, moved.others, apart, moved.slots, "after"),
      );
      if (loose && !ADDS.test(after))
        return yield* Value.notTranslated(
          Paths.siteOf(subject.model),
          "the rule holds only if nothing lands between a command and what reacts to it",
        );
      // What the rule asked of the instances the step did not touch, tied to one of them.
      yield* Rest.close(interpreter, solver, sums);
      return `(=> ${before.length === 1 ? before[0]! : `(and ${before.join(" ")})`} ${after})`;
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
    if (answer._tag === "Sat") return BREAKS;
    if (answer._tag === "Unknown") return `the solver gave up: ${answer.reason}`;
  }
  return undefined;
});

/** What following a step came to, or the end of the proof of it where it was not followed to its end. */
const reacted = (subject: Subject, followed: Followed): Value.Eval<Followed> =>
  followed.stopped === undefined
    ? Effect.succeed(followed)
    : Effect.fail(Value.notTranslated(Paths.siteOf(subject.model), followed.stopped));

/** An instance in any state its aggregate's rules allow, with any events behind it. */
const existing = (interpreter: Interpreter, agg: Agg, label: string): Value.Eval<Inst> =>
  Effect.gen(function* () {
    const run = interpreter.current.run;
    const id: V = { _tag: "Term", term: run.constant(`${label}.id`, "String") };
    const state = yield* Paths.assumed(interpreter, agg.definition, `${label}.state`);
    return {
      agg: agg.name,
      id,
      state,
      recorded: [],
      history: `the events of ${label}`,
      given: `what ${label} gave`,
    };
  });

/**
 * What a rewrite does to a list of events, for a proof: whether a function
 * the rule gives the list says the same of each event rewritten. It is asked
 * of any event of each class the rewrite changes, with any input.
 */
const rewriting = Effect.fn(function* (interpreter: Interpreter, rewrite: Rewrite) {
  const handlers = Paths.property(rewrite.written, "events");
  const handled = new Set(
    handlers?.type === "ObjectExpression"
      ? (handlers.properties as ReadonlyArray<Value.Node>).flatMap((p) =>
          p.type === "Property" && !p.computed ? [String(p.key.name ?? p.key.value)] : [],
        )
      : [],
  );
  /** Every event the rewrite changes, each with what it becomes: `false` once `each` says so. */
  const pairs = (
    each: (event: V, made: ReadonlyArray<V>, run: Value.Run) => Value.Eval<boolean>,
  ): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const outer = interpreter.current.run;
      // An event it changes that the proof has no class for: what becomes of it is not known.
      for (const tag of handled) if (!rewrite.events.some((cls) => cls.tag === tag)) return false;
      try {
        for (const cls of rewrite.events) {
          if (!handled.has(cls.tag)) continue;
          let prefix: ReadonlyArray<number> | undefined = [];
          let paths = 0;
          while (prefix) {
            if (++paths > Induction.MAX_PATHS) return false;
            const run = new Value.Run(prefix);
            interpreter.current.run = run;
            const ok = yield* Effect.gen(function* () {
              const fields: Record<string, V> = { _tag: Value.str(cls.tag) };
              for (const [key, schema] of Object.entries(cls.fields)) {
                const ast = Symbolic.typeOf(schema);
                if (key !== "_tag" && ast)
                  fields[key] = Symbolic.field(ast, `event.${key}`, key, run);
              }
              const event = Value.obj(fields, { kind: "Event", cls });
              const input: Record<string, V> = { _tag: Value.str(rewrite.name) };
              for (const [key, schema] of Object.entries(rewrite.fields)) {
                const ast = Symbolic.typeOf(schema);
                if (key !== "_tag" && ast)
                  input[key] = Symbolic.symbolic(ast, `rewrite.${key}`, run);
              }
              const id: V = { _tag: "Term", term: run.constant("id", "String") };
              const stamped = Paths.stamp("", run);
              const made = yield* History.rewritten(
                interpreter,
                rewrite.written,
                [event],
                Value.obj(input),
                {
                  id,
                  stream: Value.term("String", `(str.++ "${rewrite.agg}/" ${Paths.addressOf(id)})`),
                  version: { _tag: "Term", term: run.constant("version", "Int") },
                  now: stamped.now,
                  commandId: stamped.commandId,
                },
              );
              return (yield* each(event, made, run)) && Rest.misread(run) === undefined;
            }).pipe(
              Effect.catchTags({
                // A path no event takes says nothing; code the prover does not read says no.
                Infeasible: () => Effect.succeed(true),
                Rejected: () => Effect.succeed(true),
                NotTranslated: () => Effect.succeed(false),
              }),
            );
            if (!ok) return false;
            prefix = Value.nextPrefix(run.taken);
          }
        }
        return true;
      } finally {
        interpreter.current.run = outer;
      }
    });
  const keeps = yield* pairs((_event, made) => Effect.succeed(made.length === 1));
  /** The rewrite as it is of `item(event)`: the event itself, or a row that holds it. */
  const of = (
    what: string,
    item: (event: V, run: Value.Run) => V,
    rows: Rest.Rewriting | undefined,
  ): Rest.Rewriting => {
    const known = new Map<string, boolean>();
    return {
      name: `${rewrite.name} of ${what}`,
      keeps,
      rows,
      same: (fn, site) =>
        Effect.gen(function* () {
          const key = Rest.fnKey(fn);
          const before = known.get(key);
          if (before !== undefined) return before;
          const same =
            keeps &&
            (yield* pairs((event, made, run) =>
              Effect.gen(function* () {
                const was = yield* interpreter.call(fn, [item(event, run), Rest.PLACE], site);
                const is = yield* interpreter.call(fn, [item(made[0]!, run), Rest.PLACE], site);
                return Rest.show(was, 0) === Rest.show(is, 0);
              }),
            ));
          known.set(key, same);
          return same;
        }),
    };
  };
  return of(
    "events",
    (event) => event,
    of(
      "rows",
      (event, run) =>
        Value.obj({
          id: { _tag: "Term", term: run.constant("row.id", "String") },
          event,
          state: Value.undef,
        }),
      undefined,
    ),
  );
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
  // A side of a test no inputs reach is not taken: the rules are read on a model whose
  // instances are told apart, and most of the ways two could be the same cannot happen.
  const asked = interpreter.current.feasible;
  interpreter.current.feasible = Solve.feasible(solver);
  const rewritings = new Map<string, Rest.Rewriting>();
  if (subject.names.length > 0)
    for (const rewrite of subject.rewrites)
      if (!rewrite.deletes) rewritings.set(rewrite.name, yield* rewriting(interpreter, rewrite));
  {
    const agg = (name: string) => subject.aggs.find((agg) => agg.name === name);
    const steps: Array<{
      readonly by: string;
      readonly step: (run: Value.Run) => Value.Eval<Moved | undefined>;
    }> = [
      // A rewrite changes the events one instance holds, and so the state they fold to.
      ...subject.rewrites.flatMap((rewrite) => {
        const of = agg(rewrite.agg);
        return of
          ? [
              {
                by: `the rewrite ${rewrite.name}`,
                step: () =>
                  Effect.gen(function* () {
                    const inst = yield* existing(interpreter, of, "it");
                    return {
                      before: [inst],
                      after: rewrite.deletes
                        ? [{ ...inst, gone: true as const, given: `${inst.given}, since removed` }]
                        : [
                            {
                              ...inst,
                              rewrite: rewritings.get(rewrite.name)!,
                              lost: `the state of an instance whose events ${rewrite.name} rewrote`,
                            },
                          ],
                      others: true,
                    };
                  }),
              },
            ]
          : [];
      }),
      // A compaction puts a roll-up where the events of one instance were.
      ...subject.compactions.flatMap((compaction) => {
        const of = agg(compaction.agg);
        return of
          ? [
              {
                by: `the compaction ${compaction.name}`,
                step: () =>
                  Effect.gen(function* () {
                    const inst = yield* existing(interpreter, of, "it");
                    return {
                      before: [inst],
                      after: [
                        {
                          ...inst,
                          history: `${inst.history} rolled up by ${compaction.name}`,
                          given: `${inst.given}, since rolled up`,
                          lost: `the state of an instance whose events ${compaction.name} rolled up`,
                        },
                      ],
                      others: true,
                    };
                  }),
              },
            ]
          : [];
      }),
      // A model with nothing in it: there is nothing to assume, and the rule has to hold.
      {
        by: "a model with nothing in it",
        step: () => Effect.succeed({ before: [], after: [], others: false, slots: [] }),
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
                given: undefined,
              },
            ],
            others: true,
            slots: [],
          }),
      })),
      ...subject.aggs.flatMap((agg) =>
        agg.commands
          .filter((command) => subject.callers?.has(command.tag) ?? true)
          .map((command) => ({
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
                const events = stepped.applied.events;
                const after: Inst = { ...inst, state: stepped.applied.state, recorded: events };
                if (!subject.follow)
                  return { before: [inst], after: [after], others: true, slots: [] };
                const followed = yield* reacted(
                  subject,
                  yield* subject.follow(
                    [{ agg: agg.name, id: inst.id, state: after.state, events }],
                    stepped.inputs,
                  ),
                );
                const further = reachedBy(followed);
                return {
                  between: followed.between,
                  before: [inst, ...further.before],
                  after: [
                    ...[after].map((one, index) => ({
                      ...one,
                      state: followed.instances[index]!.state,
                      recorded: [...one.recorded, ...followed.instances[index]!.events],
                    })),
                    ...further.after,
                  ],
                  others: true,
                  slots: followed.slots,
                };
              }),
          })),
      ),
      ...subject.decisions
        .filter((impl) => subject.callers?.has(impl.command.tag) ?? true)
        .map((impl) => ({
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
                given: `what read${index + 1} gave`,
              }));
              const after = before.map((inst, index) => {
                const part = applied.parts.find((part) => part.slot === index);
                return part ? { ...inst, state: part.state, recorded: part.events } : inst;
              });
              if (!subject.follow) return { before, after, others: true, slots: [] };
              const followed = yield* reacted(
                subject,
                yield* subject.follow(
                  after.map((inst) => ({
                    agg: inst.agg,
                    id: inst.id,
                    state: inst.state,
                    events: inst.recorded,
                  })),
                  stepped.inputs,
                ),
              );
              const further = reachedBy(followed);
              return {
                between: followed.between,
                before: [...before, ...further.before],
                after: [
                  ...after.map((one, index) => ({
                    ...one,
                    state: followed.instances[index]!.state,
                    recorded: [...one.recorded, ...followed.instances[index]!.events],
                  })),
                  ...further.after,
                ],
                others: true,
                slots: followed.slots,
              };
            }),
        })),
    ];
    // The rules are proved together: each is taken to hold before a step along with the
    // others, and one that some step does not keep is taken away from what the rest
    // may assume. What is left when none falls is kept by every step, all at once.
    const failed = new Map<string, { readonly by: string; readonly why: string }>();
    // First each by itself, with what is proved already: most rules need no other, and
    // one that is kept alone is something the rest may then start from.
    const alone: Array<string> = [];
    for (const name of subject.names) {
      // With nothing else assumed first: every rule assumed is read on each path and
      // makes more of them, and most rules are kept without the others.
      const others = [...subject.lemmas, ...alone];
      for (const assumed of others.length > 0 ? [[name], [name, ...others]] : [[name]]) {
        let kept = true;
        for (const { by, step } of steps) {
          const why = yield* across(solver, interpreter, subject, name, assumed, step);
          if (why === undefined) continue;
          failed.set(name, { by, why });
          kept = false;
          break;
        }
        if (!kept) continue;
        failed.delete(name);
        alone.push(name);
        break;
      }
    }
    const standing = new Set(subject.names.filter((name) => !alone.includes(name)));
    // The rest together: each with the others still standing, and with what was kept alone.
    for (let fell = standing.size > 0; fell;) {
      fell = false;
      // Over the names, not the set: a rule that falls is taken out of it on the way.
      for (const name of subject.names) {
        if (!standing.has(name)) continue;
        const assumed = [
          name,
          ...[...standing].filter((other) => other !== name),
          ...subject.lemmas,
          ...alone,
        ];
        for (const { by, step } of steps) {
          const why = yield* across(solver, interpreter, subject, name, assumed, step);
          if (why === undefined) continue;
          standing.delete(name);
          failed.set(name, { by, why });
          fell = true;
          break;
        }
      }
    }
    for (const name of subject.names)
      made.push({
        name,
        proved: alone.includes(name) || standing.has(name),
        by: failed.get(name)?.by,
        why: failed.get(name)?.why,
      });
  }
  interpreter.current.feasible = asked;
  return made;
});
