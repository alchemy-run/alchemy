import type * as Effect from "effect/Effect";

/**
 * Typed `env` for an async (non-Effect) {@link Sandbox} program. Daytona v2
 * sandbox bindings inject environment variables as strings, matching the
 * object the handler receives as its second argument (`env`).
 *
 * @example
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Api = DaytonaV2.Sandbox("Api", {
 *   image: Base,
 *   main: "./src/server.ts",
 *   env: { DATABASE_URL: "postgres://app@db.internal:5432/app" },
 * });
 * export type ApiEnv = DaytonaV2.InferEnv<typeof Api>;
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
