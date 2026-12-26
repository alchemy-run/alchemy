import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Model } from "./Kit.ts";
import type { Eval, Site, V } from "./Value.ts";

/**
 * A class the code constructs that the prover does not know: an instance is
 * its fields, each checked against its schema, with `_tag` set to its tag.
 */
export interface Class {
  /** What an instance is branded with, for the plugin to tell its classes apart. */
  readonly kind: string;
  readonly tag: string;
  /** The schema of each field. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Whether `yield*` on an instance fails with it, as on an error of `effect/Data`. */
  readonly fails: boolean;
}

/** A context tag whose value is an input of the code, of a schema. */
export interface Input {
  readonly key: string;
  readonly schema: unknown;
}

/**
 * What a library built on the prover teaches it about its own code. Every
 * part is optional, and plugins add up: where two know a value, the first
 * one given says what it is.
 */
export interface Plugin {
  /** Models of functions, by `module:path`: what each does to symbolic values. They come before the prover's own. */
  readonly models?: Readonly<Record<string, Model>>;
  /** The classes the code may construct that are the plugin's. */
  readonly classes?: (cls: unknown) => Class | undefined;
  /** The context tags whose values are inputs: what the code reads from one nothing provides. */
  readonly inputs?: (tag: unknown) => Input | undefined;
  /** What `yield*` on a class the plugin knows gives. */
  readonly services?: (host: unknown, site: Site) => V | undefined;
  /** What calling a function the prover does not read gives, for the functions the plugin knows. */
  readonly calls?: (fn: unknown, args: ReadonlyArray<V>, site: Site) => Eval<V> | undefined;
  /**
   * A class as text two loads of one file agree on. A test runner may load a
   * file a second time, as classes that are not the caller's: the loader gives
   * the caller's class in place of one this names the same.
   */
  readonly identify?: (value: unknown) => string | undefined;
  /** Where the code reads no clock, as a report says it: `outside decide`. */
  readonly clockless?: string;
}

/** The plugins the prover runs with: none, unless a Layer adds some. */
export const Plugins = Context.Reference<ReadonlyArray<Plugin>>("@alchemy.run/symbolic/Plugins", {
  defaultValue: () => [],
});

/** A Layer that adds plugins to the ones the prover runs with. */
export const layer = (...plugins: ReadonlyArray<Plugin>): Layer.Layer<never> =>
  Plugins.pipe(
    Effect.service,
    Effect.map((given) => [...given, ...plugins]),
    Layer.effect(Plugins),
  );

/** The first answer a plugin gives. */
const first = <A, Args extends ReadonlyArray<unknown>>(
  plugins: ReadonlyArray<Plugin>,
  pick: (plugin: Plugin) => ((...args: Args) => A | undefined) | undefined,
): ((...args: Args) => A | undefined) => {
  const given = plugins.flatMap((plugin) => {
    const fn = pick(plugin);
    return fn ? [fn] : [];
  });
  return (...args) => {
    for (const fn of given) {
      const answer = fn(...args);
      if (answer !== undefined) return answer;
    }
    return undefined;
  };
};

/** Plugins as one: each part asks every plugin in turn. */
export interface Combined {
  readonly models: ReadonlyMap<string, Model>;
  readonly classes: (cls: unknown) => Class | undefined;
  readonly inputs: (tag: unknown) => Input | undefined;
  readonly services: (host: unknown, site: Site) => V | undefined;
  readonly calls: (fn: unknown, args: ReadonlyArray<V>, site: Site) => Eval<V> | undefined;
  readonly identify: (value: unknown) => string | undefined;
  readonly clockless: string | undefined;
}

export const combine = (plugins: ReadonlyArray<Plugin>): Combined => {
  const models = new Map<string, Model>();
  for (const plugin of [...plugins].reverse())
    for (const [key, model] of Object.entries(plugin.models ?? {})) models.set(key, model);
  return {
    models,
    classes: first(plugins, (plugin) => plugin.classes),
    inputs: first(plugins, (plugin) => plugin.inputs),
    services: first(plugins, (plugin) => plugin.services),
    calls: first(plugins, (plugin) => plugin.calls),
    identify: first(plugins, (plugin) => plugin.identify),
    clockless: plugins.find((plugin) => plugin.clockless !== undefined)?.clockless,
  };
};

/** The plugins the prover runs with, as one. */
export const current: Effect.Effect<Combined> = Plugins.pipe(Effect.service, Effect.map(combine));
