import type * as Native from "@alchemy.run/domain/Native";
import { loose, probe, Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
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
 * Run a model for real, many times over, sending what a search sends: see
 * `Verify/internal/Confirm.ts`, which `Verify.model` runs too.
 */
export const walks = (
  module: Record<string, unknown>,
  model: unknown,
  tried: NonNullable<Native.Report["tried"]>,
  options: {
    readonly walks: number;
    readonly length: number;
    readonly seed: number;
    readonly externals?: ReadonlyArray<AnExternal>;
  },
): Promise<Found> =>
  Effect.runPromise(
    Verify.walk(model as never, tried, {
      ...options,
      layer: layerOf(module, model as AModel),
      contexts: Object.keys(tried.contexts).flatMap((name) =>
        module[name] === undefined ? [] : [[name, module[name]] as const],
      ),
    }),
  );

export type Replayed = Verify.Sent;

/**
 * Send the real model the sequence the engine says breaks a rule, or reaches what the model
 * says can happen: see `Verify/internal/Confirm.ts`, which `Verify.model` runs too.
 */
export const replay = (
  module: Record<string, unknown>,
  model: unknown,
  rule: { readonly name: string; readonly kind: string },
  trace: ReadonlyArray<string>,
  contexts: ReadonlyArray<string>,
  apart: boolean,
): Promise<Replayed> =>
  Effect.runPromise(
    Verify.send(model as never, rule, trace, {
      layer: layerOf(module, model as AModel),
      context: contexts.length === 1 ? module[contexts[0]!] : undefined,
      apart,
    }),
  );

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
