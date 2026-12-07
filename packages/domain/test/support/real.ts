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
  options: { readonly walks: number; readonly length: number; readonly seed: number },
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
  const layer = layerOf(module, given);
  const story = Story.make(
    given as never,
    { ...(layer ? { layer } : {}), apart: true } as never,
  ) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
  const contexts = Object.entries(tried.contexts).filter(([name]) => module[name]);

  for (let walk = 0; walk < options.walks; walk++) {
    const next = seeded(options.seed * 7919 + walk);
    const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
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
