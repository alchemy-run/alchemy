import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Script from "../../Explore/internal/Script.ts";
import * as ExternalSystem from "../../ExternalSystem.ts";
import { timesOf } from "../../Native.ts";
import { loose, probe, Story } from "../../Story.ts";
import * as Histories from "./Histories.ts";

// What the engine reports, held against the code as it runs: the sequence it says breaks a
// rule, or reaches what the model says can happen, is sent to the real model in memory, and
// the rule is called as the JavaScript it is on what the instances then hold. Nothing of
// the engine is in the run.

interface Rules {
  readonly [name: string]: (given: never) => boolean;
}
interface AnAggregate {
  readonly aggregateName: string;
  readonly definition: { readonly invariants?: Rules; readonly state: Schema.Top };
}
interface ACommand {
  readonly tag: string;
  new (input: unknown): { readonly _tag: string };
}
interface AModel {
  readonly modelName: string;
  readonly aggregates: ReadonlyArray<AnAggregate>;
  readonly commands: ReadonlyArray<ACommand>;
  readonly views: ReadonlyArray<{
    readonly viewName: string;
    readonly definition: { readonly state?: Schema.Top };
  }>;
  readonly invariants: Rules;
  readonly sometimes: Rules;
}

/** A value a report wrote, as it was: the numbers JSON has no way to write are named. */
const revived = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(revived);
  if (value !== null && typeof value === "object") {
    const fields = Object.entries(value);
    if (fields.length === 1 && fields[0]![0] === "$number") return Number(fields[0]![1]);
    return Object.fromEntries(fields.map(([name, held]) => [name, revived(held)]));
  }
  return value;
};

/**
 * Every key of a model's views that holds a state, by view, as the platform holds it now
 * and read back through the view's schema. It is added to what a model's rule is given.
 *
 * A platform does not list a view's keys. They are found by building every view again
 * from the events the instances hold, which reaches every key an event was ever sent to;
 * what each holds is then read from the view itself, since a view built again takes its
 * instances one after another and the platform took their events as they came.
 */
const viewed = Effect.fn(function* (
  model: AModel,
  probed: Parameters<Parameters<typeof probe>[0]>[0],
  world: Record<string, Array<unknown>>,
) {
  if (model.views.length === 0) return;
  // Of the instances that have recorded by now, not of those there when the run began.
  const built = yield* Histories.rebuilt(model as never, {
    ...probed,
    instances: probed.committed(),
  });
  for (const view of model.views) {
    world[view.viewName] = [];
    const state = view.definition.state;
    const store = probed.internals.views.get(view.viewName);
    if (state === undefined || store === undefined) continue;
    const read = Schema.decodeUnknownEffect(Schema.toCodecJson(state as never) as never) as (
      held: unknown,
    ) => Effect.Effect<unknown, unknown>;
    for (const key of built.keys()) {
      if (!key.startsWith(`${view.viewName}/`)) continue;
      const id = key.slice(view.viewName.length + 1);
      const held = (yield* store.read(id)).state;
      if (held === null || held === undefined) continue;
      const decoded = yield* Effect.exit(read(held));
      if (decoded._tag === "Success") world[view.viewName]!.push({ id, state: decoded.value });
    }
  }
});

/**
 * What a model's rule is given, of a real run: every instance, by aggregate, and every key
 * of its views. What a projection was given is the platform's to keep, and a run here does
 * not hand it: a rule that reads one is told it read `missed`, and is not judged.
 */
const handed = (world: Record<string, Array<unknown>>) => {
  const seen: { missed: string | undefined } = { missed: undefined };
  const given = new Proxy(world, {
    get: (target, key) => {
      if (typeof key !== "string" || key in target) return Reflect.get(target, key);
      seen.missed ??= key;
      return [];
    },
  });
  return { given, seen };
};

/** How a sequence the engine reports ends when the real model is sent the same. */
export type Sent =
  | { readonly _tag: "Broken" }
  | { readonly _tag: "Held" }
  | { readonly _tag: "Reached" }
  | { readonly _tag: "Unreached" }
  /** The sequence has a step a real run is not driven to: time passing, a delivery twice. */
  | { readonly _tag: "NotSent"; readonly why: string };

/** Each length of time a trace says passes, in milliseconds. */
const UNIT = {
  day: 86_400_000,
  hour: 3_600_000,
  minute: 60_000,
  second: 1_000,
  millisecond: 1,
} as const;

/** One step of a trace: a command a caller sends, time passing, or one thing that reacts. */
const stepOf = (
  line: string,
):
  | { readonly command: string; readonly input: unknown; readonly as?: unknown }
  | { readonly passes: number }
  | "reaction"
  | undefined => {
  const text = line.trim();
  // Time passes, by as much as the engine says: later commands are stamped with it.
  const passed = /^⏲ (a|\d+(?:\.\d+)?) (day|hour|minute|second|millisecond)s? pass(?:es)?$/.exec(
    text,
  );
  if (passed) {
    const count = passed[1] === "a" ? 1 : Number(passed[1]);
    return { passes: count * UNIT[passed[2] as keyof typeof UNIT] };
  }
  // One thing that reacts, by its name alone: one handled again, or run late, is a way
  // delivery goes wrong that a real run is not driven to.
  if (/^↳ [A-Za-z_]\w*$/.test(text)) return "reaction";
  // A view given an event it was behind on: one more thing a platform does in its turn.
  if (/^⟳ [A-Za-z_]\w* catches up$/.test(text)) return "reaction";
  const found = /^([A-Za-z_]\w*) (\{.*?\})(?: as (\{.*\}))?$/.exec(text);
  if (!found) return undefined;
  // The numbers JSON has no way to write are written bare in a trace.
  const parse = (json: string): unknown =>
    revived(JSON.parse(json.replace(/:(NaN|-?Infinity)([,}\]])/g, ':{"$number":"$1"}$2')));
  try {
    return {
      command: found[1]!,
      input: parse(found[2]!),
      ...(found[3] === undefined ? {} : { as: parse(found[3]) }),
    };
  } catch {
    return undefined;
  }
};

/**
 * An answer the engine tried, made through the schema it was picked from: the engine
 * gives a class's fields, and the class is what the model is answered with. A value the
 * schema does not take is given as it is, for the stub's own check to refuse.
 */
const made = (schema: Schema.Top, value: unknown): unknown =>
  Option.getOrElse(
    (
      Schema.decodeUnknownOption(Schema.toCodecJson(schema) as never) as (
        value: unknown,
      ) => Option.Option<unknown>
    )(value),
    () => value,
  );

/**
 * The external systems a model asks, each answering with one of the answers the engine
 * tried: `pick` says which, each time one is asked. A success it gives, an error it fails with.
 */
const answering = (
  externals: ReadonlyArray<AnExternal>,
  tried: Tried | undefined,
  pick: <T>(from: ReadonlyArray<T>) => T,
): Layer.Layer<never> | undefined => {
  const systems = externals.map((system) =>
    system.toLayer(
      Effect.succeed(
        Object.fromEntries(
          Object.keys(system.ops).map((op) => [
            op,
            () =>
              Effect.suspend((): Effect.Effect<unknown, unknown> => {
                const tries = tried?.externals?.[system.systemName]?.[op];
                const spec = system.ops[op] as ExternalSystem.OpSpec;
                const all: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
                  ...(tries?.success ?? []).map((value) =>
                    Effect.succeed(made(ExternalSystem.successSchema(spec), revived(value))),
                  ),
                  ...(tries?.errors ?? []).map((value) =>
                    Effect.fail(made(ExternalSystem.errorSchema(spec), revived(value))),
                  ),
                ];
                return all.length === 0
                  ? Effect.die(`${system.systemName}.${op} has no answer the engine tried`)
                  : pick(all);
              }),
          ]),
        ),
      ),
    ),
  );
  return systems.length === 0 ? undefined : Layer.mergeAll(...(systems as [Layer.Layer<never>]));
};

/** What reacts, built with the systems it asks. */
const withSystems = (
  parts: Layer.Layer<never> | undefined,
  asked: Layer.Layer<never> | undefined,
): Layer.Layer<never> | undefined =>
  asked === undefined
    ? parts
    : parts === undefined
      ? asked
      : (Layer.provideMerge(parts, asked) as Layer.Layer<never>);

/**
 * Send the real model the sequence the engine says breaks a rule, or reaches what the model
 * says can happen: each command as it is written, and one thing that reacts for each
 * reaction the sequence names. The rule is then called on what the instances really hold.
 */
export const send = (
  model: unknown,
  rule: { readonly name: string; readonly kind: string },
  trace: ReadonlyArray<string>,
  options: {
    /** What the model's policies, sagas and the rest are built with. */
    readonly layer?: Layer.Any | undefined;
    /** The request context a step's `as` is given as, where the model reads one. */
    readonly context?: unknown;
    /** The external systems the model asks, and what the engine tried of each. */
    readonly externals?: ReadonlyArray<AnExternal>;
    readonly tried?: Tried | undefined;
    /**
     * Which of the answers the engine tried each system gives, counted round: a sequence
     * does not say what was answered, so each is tried in turn.
     */
    readonly answer?: number;
    /**
     * Whether each command a reaction sends is a turn of its own. The engine stops a reaction
     * before each command it sends where something lands between, and runs it whole where
     * nothing does: a sequence is a real one if the model follows it either way.
     */
    readonly apart: boolean;
    /**
     * Whether a reaction the sequence names is run to its end, with all it sets off. The
     * engine's step of a saga and a platform's are not cut at the same places, so a
     * sequence is tried both ways: one thing that reacts for each reaction named, and
     * everything that reacts.
     */
    readonly through?: boolean;
    /**
     * The times the engine was given, in milliseconds after its clock starts: a sequence
     * starts at the first. The engine's own times where left out.
     */
    readonly times?: ReadonlyArray<number>;
  },
): Effect.Effect<Sent> =>
  Effect.suspend(() => {
    const { context, apart } = options;
    const layer = withSystems(
      options.layer as Layer.Layer<never> | undefined,
      answering(
        options.externals ?? [],
        options.tried,
        (from) => from[(options.answer ?? 0) % from.length]!,
      ),
    );
    const given = model as AModel;
    const steps = trace.map(stepOf);
    const unknown = trace.find((_, at) => steps[at] === undefined);
    if (unknown !== undefined)
      return Effect.succeed<Sent>({
        _tag: "NotSent",
        why: `a step that is no command: ${unknown.trim()}`,
      });
    const aggregate = given.aggregates.find((one) => rule.name.startsWith(`${one.aggregateName}.`));
    const own =
      aggregate?.definition.invariants?.[rule.name.slice(aggregate.aggregateName.length + 1)];
    const whole = given.invariants[rule.name] ?? given.sometimes[rule.name];
    if (rule.kind === "aggregate" ? own === undefined : whole === undefined) {
      return Effect.succeed<Sent>({
        _tag: "NotSent",
        why: `a rule that is not one of a state or of the model: ${rule.kind}`,
      });
    }
    const story = Story.make(
      given as never,
      { ...(layer ? { layer } : {}), ...(apart ? { apart: true } : {}) } as never,
    ) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
    const read = new Map(
      given.aggregates.map((one) => [
        one.aggregateName,
        Schema.decodeUnknownEffect(Schema.toCodecJson(one.definition.state as never) as never) as (
          held: unknown,
        ) => Effect.Effect<unknown, unknown>,
      ]),
    );
    let broke = false;
    let reached = false;
    let failed: string | undefined;
    return Effect.exit(
      story(
        loose,
        probe((probed) => {
          const { internals, control, committed } = probed;
          return Effect.gen(function* () {
            broke = false;
            reached = false;
            const look = (settled: boolean) =>
              Effect.gen(function* () {
                const world: Record<string, Array<unknown>> = {};
                for (const one of given.aggregates) world[one.aggregateName] = [];
                for (const { aggregate: of, id } of committed()) {
                  const store = internals.aggregates.get(of)!;
                  const state = yield* read.get(of)!((yield* store.state(id)).state);
                  const events = store.events ? yield* store.events(id) : [];
                  world[of]?.push({ id, state, events: events.map((each) => each.event) });
                  if (own && of === aggregate?.aggregateName && own(state as never) === false)
                    broke = true;
                }
                if (settled && whole) {
                  yield* viewed(given, probed, world);
                  const { given: all, seen } = handed(world);
                  const held = whole(all as never);
                  if (seen.missed !== undefined) {
                    failed = `the rule reads ${seen.missed}, what a projection is given, which a real run does not hand it`;
                  } else if (rule.kind === "sometimes" ? held : !held) {
                    if (rule.kind === "sometimes") reached = true;
                    else broke = true;
                  }
                }
              });
            let at = 0;
            // The engine starts a sequence at the first of its times, which need not be where
            // a story's clock starts.
            probed.advance((options.times?.length ? options.times : timesOf({}))[0]!);
            for (const step of steps) {
              if (step === "reaction") {
                if (options.through) {
                  for (let round = 0; round < 16; round++) {
                    yield* control.drain;
                    if ((yield* control.idle) && !(yield* control.step)) break;
                  }
                } else yield* control.step;
              } else if (step && "passes" in step) {
                probed.advance(step.passes);
              } else if (step) {
                const found = given.commands.find((command) => command.name === step.command);
                if (!found) {
                  failed = `a command that is none of the model's: ${step.command}`;
                  return;
                }
                const { _tag: _, ...input } = step.input as Record<string, unknown>;
                const made = new found(input);
                let sending: Effect.Effect<unknown, unknown, never> = internals.commands
                  .get(made._tag)!
                  .send(made as never, { commandId: `replay:${at++}` }) as never;
                if (step.as !== undefined && context !== undefined) {
                  sending = Effect.provideService(
                    sending,
                    context as never,
                    step.as as never,
                  ) as never;
                }
                yield* Effect.ignore(sending);
              }
              yield* look(false);
            }
            // A model's own rule is said of where nothing is left to react: that is where the
            // sequence the engine reports ends.
            const quiet = (yield* control.idle) && !(yield* control.step);
            yield* look(quiet);
            if (!quiet) {
              for (let round = 0; round < 16; round++) {
                yield* control.drain;
                if ((yield* control.idle) && !(yield* control.step)) break;
              }
              yield* look(true);
            }
          }).pipe(Effect.mapError(String));
        }),
      ) as Effect.Effect<void, Error, never>,
    ).pipe(
      Effect.map((exit): Sent => {
        if (failed !== undefined) return { _tag: "NotSent", why: failed };
        if (
          exit._tag === "Failure" &&
          !String(exit.cause).includes("committed events no step asserts")
        ) {
          return { _tag: "NotSent", why: String(exit.cause).slice(0, 160) };
        }
        if (rule.kind === "sometimes") return { _tag: reached ? "Reached" : "Unreached" };
        return { _tag: broke ? "Broken" : "Held" };
      }),
    );
  });

/** An external system's class: what `Domain.ExternalSystem` makes. */
export interface AnExternal {
  readonly kind: "ExternalSystem";
  readonly systemName: string;
  readonly name: string;
  readonly ops: Readonly<Record<string, { readonly success?: unknown; readonly error?: unknown }>>;
  toLayer(build: Effect.Effect<Record<string, unknown>>): Layer.Layer<never>;
}

/** What real runs found of a model's rules. */
export interface Found {
  /** Each rule a run broke, with the commands sent up to there. */
  readonly broken: ReadonlyMap<string, ReadonlyArray<string>>;
  /** Each thing the model says can happen that a run made happen. */
  readonly reached: ReadonlySet<string>;
  /** The rules a run could call: one that throws on what it is given is not judged. */
  readonly judged: ReadonlySet<string>;
  /** Runs that did not end as a run should, and why. */
  readonly failures: ReadonlyArray<string>;
  /** The commands sent, in all. */
  readonly sent: number;
}

/** What the engine says it sent: each command with the values tried, and who sent it. */
export interface Tried {
  readonly commands: ReadonlyArray<{
    readonly name: string;
    readonly fields: Readonly<Record<string, ReadonlyArray<unknown>>>;
  }>;
  readonly contexts: Readonly<Record<string, ReadonlyArray<unknown>>>;
  readonly externals?: Readonly<
    Record<
      string,
      Readonly<
        Record<
          string,
          { readonly success?: ReadonlyArray<unknown>; readonly errors?: ReadonlyArray<unknown> }
        >
      >
    >
  >;
}

/** The same numbers every run: a generator seeded with one number. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * Run a model for real, many times over, sending what a search sends.
 *
 * `tried` is what the engine's report says it sent: the same commands, with the same values.
 */
export const walks = (
  model: unknown,
  tried: Tried,
  options: {
    readonly walks: number;
    readonly length: number;
    readonly seed: number;
    /** What the model's policies, sagas and the rest are built with. */
    readonly layer?: Layer.Any | undefined;
    /** The request contexts a command is sent as, each by the name the engine knows it by. */
    readonly contexts?: ReadonlyArray<readonly [string, unknown]>;
    /** The external systems the model asks, each answered with what the engine tried. */
    readonly externals?: ReadonlyArray<AnExternal>;
  },
): Effect.Effect<Found> =>
  Effect.gen(function* () {
    const given = model as AModel;
    const broken = new Map<string, ReadonlyArray<string>>();
    const reached = new Set<string>();
    const judged = new Set<string>();
    const failures: Array<string> = [];
    let sent = 0;
    // A command is the model's own class of that name, wherever it is declared.
    const classOf = (name: string) => given.commands.find((command) => command.name === name);
    const commands = tried.commands.filter(
      (command) =>
        Object.values(command.fields).every((values) => values.length > 0) && classOf(command.name),
    );
    // A store holds a state as it is written down: a handler is given it read back.
    const read = new Map(
      given.aggregates.map((aggregate) => [
        aggregate.aggregateName,
        Schema.decodeUnknownEffect(
          Schema.toCodecJson(aggregate.definition.state as never) as never,
        ) as (held: unknown) => Effect.Effect<unknown, unknown>,
      ]),
    );
    if (commands.length === 0) return { broken, reached, judged, failures, sent };
    // An external system answers with one of the answers the engine tried, picked anew each
    // time it is asked: a success it gives, an error it fails with.
    let answer: <T>(from: ReadonlyArray<T>) => T = (from) => from[0]!;
    // What reacts is built with the systems it asks, each answering anew each time.
    const layer = withSystems(
      options.layer as Layer.Layer<never> | undefined,
      answering(options.externals ?? [], tried, (from) => answer(from)),
    );
    const story = Story.make(
      given as never,
      { ...(layer ? { layer } : {}), apart: true } as never,
    ) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
    const tags = new Map(options.contexts ?? []);
    const contexts = Object.entries(tried.contexts).filter(([name]) => tags.has(name));

    for (let walk = 0; walk < options.walks; walk++) {
      const next = seeded(options.seed * 7919 + walk);
      const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
      answer = pick;
      const told: Array<string> = [];
      const exit = yield* Effect.exit(
        story(
          loose,
          probe((probed) => {
            const { internals, control, committed } = probed;
            return Effect.gen(function* () {
              told.length = 0;
              const call = (name: string, rule: (given: never) => boolean, on: unknown) => {
                try {
                  const held = rule(on as never);
                  judged.add(name);
                  return held;
                } catch {
                  return undefined;
                }
              };
              const look = (settled: boolean) =>
                Effect.gen(function* () {
                  const world: Record<string, Array<unknown>> = {};
                  for (const aggregate of given.aggregates) world[aggregate.aggregateName] = [];
                  for (const { aggregate, id } of committed()) {
                    const store = internals.aggregates.get(aggregate)!;
                    const held = yield* store.state(id);
                    const state = yield* read.get(aggregate)!(held.state);
                    const events = store.events ? yield* store.events(id) : [];
                    world[aggregate]?.push({ id, state, events: events.map((each) => each.event) });
                    // What an aggregate says of itself holds wherever it has recorded.
                    const declared = given.aggregates.find(
                      (one) => one.aggregateName === aggregate,
                    );
                    for (const [name, rule] of Object.entries(
                      declared?.definition.invariants ?? {},
                    )) {
                      const full = `${aggregate}.${name}`;
                      if (!broken.has(full) && call(full, rule, state) === false)
                        broken.set(full, [...told]);
                    }
                  }
                  // What a model says holds where nothing is left to react.
                  if (!settled) return;
                  yield* viewed(given, probed, world);
                  // One that reads what a projection is given is not judged: a run does not hand it.
                  const whole = (name: string, rule: (given: never) => boolean) => {
                    const { given: all, seen } = handed(world);
                    try {
                      const held = rule(all as never);
                      if (seen.missed !== undefined) return undefined;
                      judged.add(name);
                      return held;
                    } catch {
                      return undefined;
                    }
                  };
                  for (const [name, rule] of Object.entries(given.invariants)) {
                    if (!broken.has(name) && whole(name, rule) === false)
                      broken.set(name, [...told]);
                  }
                  for (const [name, rule] of Object.entries(given.sometimes)) {
                    if (whole(name, rule) === true) reached.add(name);
                  }
                });
              // Until nothing is queued and nothing is running: a run that was waiting for its
              // turn when the queue emptied goes on, and what it does is drained in turn.
              const settle = Effect.gen(function* () {
                for (let round = 0; round < 16; round++) {
                  yield* control.drain;
                  if ((yield* control.idle) && !(yield* control.step)) return;
                }
              });
              let landed = 0;
              for (let turn = 0; turn < options.length * 8; turn++) {
                if (landed < options.length && next() < 0.45) {
                  const command = pick(commands);
                  const input = Object.fromEntries(
                    Object.entries(command.fields).map(([field, values]) => [
                      field,
                      revived(pick(values)),
                    ]),
                  );
                  const made = new (classOf(command.name)!)(input);
                  const who = contexts.map(
                    ([name, values]) => [name, revived(pick(values))] as const,
                  );
                  told.push(
                    `${command.name} ${JSON.stringify(input)}${who.length > 0 ? ` as ${JSON.stringify(who[0]![1])}` : ""}`,
                  );
                  landed++;
                  sent++;
                  let sending: Effect.Effect<unknown, unknown, never> = internals.commands
                    .get(made._tag)!
                    .send(made as never, { commandId: `walk:${turn}` }) as never;
                  for (const [name, value] of who) {
                    sending = Effect.provideService(
                      sending,
                      tags.get(name) as never,
                      value as never,
                    ) as never;
                  }
                  // A command that is refused is one that landed and did nothing.
                  yield* Effect.ignore(sending);
                } else if (next() < 0.25) {
                  // Everything that reacts runs to its end: nothing is left to react, which is
                  // where a model's own rule is said to hold. A saga waiting for its turn
                  // between two steps is not that, though nothing is queued.
                  yield* settle;
                  told.push("(everything that reacts runs)");
                  yield* look(true);
                  continue;
                } else if (yield* control.step) told.push("(one reaction runs)");
                else if (landed >= options.length) break;
                yield* look(false);
              }
              yield* settle;
              yield* look(true);
              for (const defect of control.failures) {
                if (failures.length < 3)
                  failures.push(`a reaction died: ${String(defect).slice(0, 200)}`);
              }
            }).pipe(Effect.mapError(String));
          }),
        ) as Effect.Effect<void, Error, never>,
      );
      if (
        exit._tag === "Failure" &&
        !String(exit.cause).includes("committed events no step asserts") &&
        failures.length < 3
      ) {
        failures.push(String(exit.cause).slice(0, 300));
      }
    }
    return { broken, reached, judged, failures, sent };
  });

/**
 * Put each rewrite and each compaction of a model into real runs of it, at every place a
 * caller could have run one, and say what each leaves: see `Histories.check`. The runs
 * are of commands picked at random from what the engine sent, the same for the same seed.
 */
export const rewritten = (
  model: unknown,
  tried: Tried,
  options: {
    /** How many sequences, and of how many commands. */
    readonly count: number;
    readonly length: number;
    readonly seed: number;
    /** The most runs with a rewrite or a compaction put in. */
    readonly budget: number;
    readonly layer?: Layer.Any | undefined;
    readonly contexts?: ReadonlyArray<readonly [string, unknown]>;
    readonly externals?: ReadonlyArray<AnExternal>;
  },
): Effect.Effect<Histories.Report & { readonly unrun?: string }> =>
  Effect.gen(function* () {
    const given = model as AModel;
    const classOf = (name: string) => given.commands.find((command) => command.name === name);
    const commands = tried.commands.filter(
      (command) =>
        Object.values(command.fields).every((values) => values.length > 0) && classOf(command.name),
    );
    const none: Histories.Report = { rules: [], runs: 0, truncated: false, uninstantiated: [] };
    if (commands.length === 0) return none;
    const tags = new Map(options.contexts ?? []);
    const contexts = Object.entries(tried.contexts).filter(([name]) => tags.has(name));
    // An external system gives the first answer the engine tried: a run with a rewrite put
    // in is held against the same run without, so each has to be answered the same.
    const layer = withSystems(
      options.layer as Layer.Layer<never> | undefined,
      answering(options.externals ?? [], tried, (from) => from[0]!),
    );
    const story = Story.make(given as never, (layer ? { layer } : {}) as never) as (
      ...steps: ReadonlyArray<unknown>
    ) => Effect.Effect<void, Error>;
    // Nothing is said of what a command records: a command may be refused, and events
    // go unasserted, which a story otherwise ends on.
    const run = (...steps: ReadonlyArray<unknown>) =>
      story(loose, ...steps).pipe(
        Effect.catchIf(
          (error) => String(error).includes("committed events no step asserts"),
          () => Effect.void,
        ),
      );
    const stepOf = (op: Script.Op): ReadonlyArray<unknown> =>
      op._tag === "Provide"
        ? [Story.provide(op.tag as never, op.value as never)]
        : op._tag === "When"
          ? [Story.when(op.command as never)]
          : [];
    const sequences: Array<Histories.Sequence> = [];
    /** Why the first sequence the real model did not run stopped. */
    let unrun: string | undefined;
    for (let at = 0; at < options.count; at++) {
      const next = seeded(options.seed * 104729 + at);
      const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
      const ops: Array<Script.Op> = [];
      const lines: Array<string> = ["story("];
      for (let turn = 0; turn < options.length; turn++) {
        const command = pick(commands);
        const input = Object.fromEntries(
          Object.entries(command.fields).map(([field, values]) => [field, revived(pick(values))]),
        );
        for (const [name, values] of contexts) {
          const value = revived(pick(values));
          ops.push({ _tag: "Provide", name, tag: tags.get(name), value });
          lines.push(`  Story.provide(${name}, ${JSON.stringify(value)}),`);
        }
        ops.push({
          _tag: "When",
          aggregate: "",
          id: "",
          command: new (classOf(command.name)!)(input),
        });
        lines.push(`  Story.when(new ${command.name}(${JSON.stringify(input)})),`);
      }
      lines.push(")");
      // Which instances have recorded before each step: the run says, as the steps do not.
      const before: Array<ReadonlyArray<{ readonly aggregate: string; readonly id: string }>> = [];
      const steps: Array<unknown> = [];
      for (const op of ops) {
        steps.push(probe(({ committed }) => Effect.sync(() => void before.push(committed()))));
        steps.push(...stepOf(op));
      }
      steps.push(probe(({ committed }) => Effect.sync(() => void before.push(committed()))));
      const ran = yield* Effect.exit(run(...steps));
      // A sequence the real model does not run to its end is none to put anything into.
      if (ran._tag === "Failure" || before.length !== ops.length + 1) {
        if (unrun === undefined && ran._tag === "Failure") unrun = String(ran.cause).slice(0, 300);
        continue;
      }
      sequences.push({ ops, lines, held: (place) => before[place] ?? [] });
    }
    const checked = yield* Histories.check(model as never, sequences, run as never, stepOf, {
      budget: options.budget,
      lossy: [],
      proved: new Set(),
    });
    // With no sequence run, nothing was put anywhere: that is said, with why.
    return sequences.length === 0 && unrun !== undefined ? { ...checked, unrun } : checked;
  });
