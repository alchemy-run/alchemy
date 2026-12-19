import type * as Effect from "effect/Effect";

/**
 * The environment of an async {@link EdgeScript}'s handler, typed from the
 * script's `env` prop. bunny.net delivers variables and secrets as
 * environment variables, so every entry is a `string`: the object a handler
 * gets as its second argument, and what `process.env` and `Deno.env` hold.
 *
 * @example
 * ```typescript
 * export const Api = Bunny.Scripting.EdgeScript("Api", {
 *   main: "./src/api.ts",
 *   env: { GREETING: "hello", API_KEY: Config.Redacted("API_KEY") },
 * });
 * export type ApiEnv = Bunny.Scripting.InferEnv<typeof Api>;
 * // { readonly GREETING: string; readonly API_KEY: string }
 * ```
 */
export type InferEnv<S> =
  S extends Effect.Effect<infer A, infer _E, infer _R>
    ? InferEnv<A>
    : S extends { readonly Props: { readonly env?: infer E } }
      ? InferEnvRecord<Exclude<E, undefined>>
      : InferEnvRecord<S>;

type InferEnvRecord<E> = {
  readonly [K in keyof E]: string;
};
