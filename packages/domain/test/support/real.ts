import type * as Native from "@alchemy.run/domain/Native";
import { loose, probe, Story } from "@alchemy.run/domain/Story";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

// The model, run for real: in memory, with commands a search sends picked at random and
// landing where they can on a real platform, before what reacts to the last one has run.
// Every rule is called as the JavaScript it is, on what the instances really hold. Nothing
// of the engine is in a run, so what it says of a rule and what a run finds can be held
// against each other.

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
/** An external system's class: what `Domain.ExternalSystem` makes. */
export interface AnExternal {
  readonly kind: "ExternalSystem";
  readonly systemName: string;
  readonly name: string;
  readonly ops: Readonly<Record<string, { readonly success?: unknown; readonly error?: unknown }>>;
  toLayer(build: Effect.Effect<Record<string, unknown>>): Layer.Layer<never>;
}
interface AModel {
  readonly modelName: string;
  readonly aggregates: ReadonlyArray<AnAggregate>;
  readonly commands: ReadonlyArray<ACommand>;
  readonly views: ReadonlyArray<unknown>;
  readonly invariants: Rules;
  readonly sometimes: Rules;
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

/** The same numbers every run: a generator seeded with one number. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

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
 * What a model's policies, sagas and the rest are built with, as one Layer: for each part
 * named `Part`, the Layer its file exports as `PartLive`.
 */
const layerOf = (
  module: Record<string, unknown>,
  model: object,
): Layer.Layer<never> | undefined => {
  const definitions =
    (model as { readonly definitions?: Record<string, unknown> }).definitions ?? {};
  const own = [
    "sagas",
    "policies",
    "projections",
    "decisions",
    "compactions",
    "rewrites",
    "views",
  ].map((name) => (model as Record<string, unknown>)[name]);
  const parts = [...own, ...Object.values(definitions)]
    .filter(Array.isArray)
    .flat()
    .flatMap((part: unknown) =>
      typeof part === "function" && typeof part.name === "string" ? [`${part.name}Live`] : [],
    );
  const layers = [...new Set(parts)]
    .map((name) => module[name])
    .filter((value): value is Layer.Layer<never> => Layer.isLayer(value));
  return layers.length === 0
    ? undefined
    : (Layer.mergeAll(...(layers as [Layer.Layer<never>])) as Layer.Layer<never>);
};

/**
 * Run a model for real, many times over, sending what a search sends.
 *
 * `tried` is what the engine's report says it sent: the same commands, with the same values.
 */
export const walks = async (
  module: Record<string, unknown>,
  model: unknown,
  tried: NonNullable<Native.Report["tried"]>,
  options: {
    readonly walks: number;
    readonly length: number;
    readonly seed: number;
    /** The external systems the model asks, each answered with what the engine tried. */
    readonly externals?: ReadonlyArray<AnExternal>;
  },
): Promise<Found> => {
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
      Schema.decodeUnknownSync(
        Schema.toCodecJson(aggregate.definition.state as never) as never,
      ) as (held: unknown) => unknown,
    ]),
  );
  if (commands.length === 0) return { broken, reached, judged, failures, sent };
  // An external system answers with one of the answers the engine tried, picked anew each
  // time it is asked: a success it gives, an error it fails with.
  let answer: <T>(from: ReadonlyArray<T>) => T = (from) => from[0]!;
  const systems = (options.externals ?? []).map((system) =>
    system.toLayer(
      Effect.succeed(
        Object.fromEntries(
          Object.keys(system.ops).map((op) => [
            op,
            () =>
              Effect.suspend((): Effect.Effect<unknown, unknown> => {
                const tries = tried.externals?.[system.systemName]?.[op];
                const all: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
                  ...(tries?.success ?? []).map((value) => Effect.succeed(revived(value))),
                  ...(tries?.errors ?? []).map((value) => Effect.fail(revived(value))),
                ];
                return all.length === 0
                  ? Effect.die(`${system.systemName}.${op} has no answer the engine tried`)
                  : answer(all);
              }),
          ]),
        ),
      ),
    ),
  );
  const parts = layerOf(module, given);
  // What reacts is built with the systems it asks.
  const asked =
    systems.length === 0 ? undefined : Layer.mergeAll(...(systems as [Layer.Layer<never>]));
  const layer =
    asked === undefined
      ? parts
      : parts === undefined
        ? asked
        : (Layer.provideMerge(parts, asked) as Layer.Layer<never>);
  const story = Story.make(
    given as never,
    { ...(layer ? { layer } : {}), apart: true } as never,
  ) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
  const contexts = Object.entries(tried.contexts).filter(([name]) => module[name]);

  for (let walk = 0; walk < options.walks; walk++) {
    const next = seeded(options.seed * 7919 + walk);
    const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
    answer = pick;
    const told: Array<string> = [];
    const exit = await Effect.runPromiseExit(
      story(
        loose,
        probe(({ internals, control, committed }) =>
          Effect.gen(function* () {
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
                  const state = read.get(aggregate)!(held.state);
                  const events = store.events ? yield* store.events(id) : [];
                  world[aggregate]?.push({ id, state, events: events.map((each) => each.event) });
                  // What an aggregate says of itself holds wherever it has recorded.
                  const declared = given.aggregates.find((one) => one.aggregateName === aggregate);
                  for (const [name, rule] of Object.entries(
                    declared?.definition.invariants ?? {},
                  )) {
                    const full = `${aggregate}.${name}`;
                    if (!broken.has(full) && call(full, rule, state) === false)
                      broken.set(full, [...told]);
                  }
                }
                // What a model says holds where nothing is left to react.
                if (!settled || given.views.length > 0) return;
                for (const [name, rule] of Object.entries(given.invariants)) {
                  if (!broken.has(name) && call(name, rule, world) === false)
                    broken.set(name, [...told]);
                }
                for (const [name, rule] of Object.entries(given.sometimes)) {
                  if (call(name, rule, world) === true) reached.add(name);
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
                    module[name] as never,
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
          }).pipe(Effect.mapError(String)),
        ),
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
};

/** How a sequence the engine reports ends when the real model is sent the same. */
export type Replayed =
  | { readonly _tag: "Broken" }
  | { readonly _tag: "Held" }
  | { readonly _tag: "Reached" }
  | { readonly _tag: "Unreached" }
  /** The sequence has a step a real run is not driven to: time passing, a delivery twice. */
  | { readonly _tag: "NotReplayed"; readonly why: string };

/** One step of a trace: a command a caller sends, or one thing that reacts. */
const stepOf = (
  line: string,
):
  | { readonly command: string; readonly input: unknown; readonly as?: unknown }
  | "reaction"
  | undefined => {
  const text = line.trim();
  // One thing that reacts, by its name alone: one handled again, or run late, is a way
  // delivery goes wrong that a real run is not driven to.
  if (/^↳ [A-Za-z_]\w*$/.test(text)) return "reaction";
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
 * Send the real model the sequence the engine says breaks a rule, or reaches what the model
 * says can happen: each command as it is written, and one thing that reacts for each
 * reaction the sequence names. The rule is then called on what the instances really hold.
 */
export const replay = async (
  module: Record<string, unknown>,
  model: unknown,
  rule: { readonly name: string; readonly kind: string },
  trace: ReadonlyArray<string>,
  contexts: ReadonlyArray<string>,
  /**
   * Whether each command a reaction sends is a turn of its own. The engine stops a reaction
   * before each command it sends where something lands between, and runs it whole where
   * nothing does: a sequence is a real one if the model follows it either way.
   */
  apart: boolean,
): Promise<Replayed> => {
  const given = model as AModel;
  const steps = trace.map(stepOf);
  const unknown = trace.find((_, at) => steps[at] === undefined);
  if (unknown !== undefined)
    return { _tag: "NotReplayed", why: `a step that is no command: ${unknown.trim()}` };
  const aggregate = given.aggregates.find((one) => rule.name.startsWith(`${one.aggregateName}.`));
  const own =
    aggregate?.definition.invariants?.[rule.name.slice(aggregate.aggregateName.length + 1)];
  const whole = given.invariants[rule.name] ?? given.sometimes[rule.name];
  if (rule.kind === "aggregate" ? own === undefined : whole === undefined) {
    return {
      _tag: "NotReplayed",
      why: `a rule that is not one of a state or of the model: ${rule.kind}`,
    };
  }
  if (rule.kind !== "aggregate" && given.views.length > 0) {
    return {
      _tag: "NotReplayed",
      why: "a rule of a model with views, which a real run does not hand it",
    };
  }
  const layer = layerOf(module, given);
  const story = Story.make(
    given as never,
    { ...(layer ? { layer } : {}), ...(apart ? { apart: true } : {}) } as never,
  ) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
  const read = new Map(
    given.aggregates.map((one) => [
      one.aggregateName,
      Schema.decodeUnknownSync(Schema.toCodecJson(one.definition.state as never) as never) as (
        held: unknown,
      ) => unknown,
    ]),
  );
  let broke = false;
  let reached = false;
  let failed: string | undefined;
  const exit = await Effect.runPromiseExit(
    story(
      loose,
      probe(({ internals, control, committed }) =>
        Effect.gen(function* () {
          broke = false;
          reached = false;
          const look = (settled: boolean) =>
            Effect.gen(function* () {
              const world: Record<string, Array<unknown>> = {};
              for (const one of given.aggregates) world[one.aggregateName] = [];
              for (const { aggregate: of, id } of committed()) {
                const store = internals.aggregates.get(of)!;
                const state = read.get(of)!((yield* store.state(id)).state);
                const events = store.events ? yield* store.events(id) : [];
                world[of]?.push({ id, state, events: events.map((each) => each.event) });
                if (own && of === aggregate?.aggregateName && own(state as never) === false)
                  broke = true;
              }
              if (settled && whole) {
                const held = whole(world as never);
                if (rule.kind === "sometimes" ? held : !held) {
                  if (rule.kind === "sometimes") reached = true;
                  else broke = true;
                }
              }
            });
          let at = 0;
          for (const step of steps) {
            if (step === "reaction") {
              yield* control.step;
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
              if (step.as !== undefined && contexts.length === 1 && module[contexts[0]!]) {
                sending = Effect.provideService(
                  sending,
                  module[contexts[0]!] as never,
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
        }).pipe(Effect.mapError(String)),
      ),
    ) as Effect.Effect<void, Error, never>,
  );
  if (failed !== undefined) return { _tag: "NotReplayed", why: failed };
  if (exit._tag === "Failure" && !String(exit.cause).includes("committed events no step asserts")) {
    return { _tag: "NotReplayed", why: String(exit.cause).slice(0, 160) };
  }
  if (rule.kind === "sometimes") return { _tag: reached ? "Reached" : "Unreached" };
  return { _tag: broke ? "Broken" : "Held" };
};

/**
 * Send the real model each command, one after another, each with everything that reacts run
 * to its end, and give back what every instance then holds, by aggregate and id.
 */
export const states = async (
  module: Record<string, unknown>,
  model: unknown,
  commands: ReadonlyArray<{ readonly _tag: string }>,
): Promise<{
  readonly held: ReadonlyMap<string, unknown>;
  readonly failures: ReadonlyArray<string>;
}> => {
  const given = model as AModel;
  const layer = layerOf(module, given);
  const story = Story.make(given as never, { ...(layer ? { layer } : {}) } as never) as (
    ...steps: ReadonlyArray<unknown>
  ) => Effect.Effect<void, Error>;
  const held = new Map<string, unknown>();
  const failures: Array<string> = [];
  const read = new Map(
    given.aggregates.map((one) => [
      one.aggregateName,
      Schema.decodeUnknownSync(Schema.toCodecJson(one.definition.state as never) as never) as (
        held: unknown,
      ) => unknown,
    ]),
  );
  const exit = await Effect.runPromiseExit(
    story(
      loose,
      probe(({ internals, control, committed }) =>
        Effect.gen(function* () {
          held.clear();
          failures.length = 0;
          let at = 0;
          for (const command of commands) {
            const sending: Effect.Effect<unknown, unknown, never> = internals.commands
              .get(command._tag)!
              .send(command as never, { commandId: `sent:${at++}` }) as never;
            const sent = yield* Effect.exit(sending);
            if (sent._tag === "Failure")
              failures.push(`${command._tag}: ${String(sent.cause).slice(0, 200)}`);
            yield* control.drain;
          }
          for (const { aggregate, id } of committed()) {
            const store = internals.aggregates.get(aggregate)!;
            held.set(`${aggregate}/${id}`, read.get(aggregate)!((yield* store.state(id)).state));
          }
        }).pipe(Effect.mapError(String)),
      ),
    ) as Effect.Effect<void, Error, never>,
  );
  if (exit._tag === "Failure" && !String(exit.cause).includes("committed events no step asserts")) {
    failures.push(String(exit.cause).slice(0, 300));
  }
  return { held, failures };
};
