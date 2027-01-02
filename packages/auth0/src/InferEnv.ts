import type * as Effect from "effect/Effect";

/**
 * Typed `event.secrets` for an async (non-Effect) {@link Action}. Every
 * entry of the Action's `env` becomes an Action secret, and Auth0 hands
 * secrets to the handler as strings, so each key maps to `string`.
 *
 * Analogous to `Cloudflare.InferEnv` and `Railway.InferEnv`.
 *
 * @example
 * ```typescript
 * export const AddClaims = Auth0.Action("AddClaims", {
 *   main: "./src/add-claims.ts",
 *   trigger: "credentials-exchange",
 *   env: { GREETING: "hello" },
 * });
 * export type AddClaimsEnv = Auth0.InferEnv<typeof AddClaims>;
 * ```
 */
export type InferEnv<A> =
  A extends Effect.Effect<infer R, infer _E, infer _Req>
    ? InferEnv<R>
    : A extends { readonly Props: { readonly env?: infer E } }
      ? InferEnvRecord<Exclude<E, undefined>>
      : InferEnvRecord<A>;

type InferEnvRecord<E> = {
  readonly [K in keyof E]: string;
};
