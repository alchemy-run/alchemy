import type * as vectorize from "@distilled.cloud/cloudflare/vectorize";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { DistanceMetric } from "./VectorizeIndex.ts";

/** A Vectorize index on the account, as the Vectorize API lists it. */
export interface VectorizeIndexInfo {
  /** The index's name. A script binds it by this. */
  name: string;
  /** The number of dimensions its vectors have. */
  dimensions: number | undefined;
  /** How it measures distance. */
  metric: DistanceMetric | undefined;
  /** When the index was made, as an ISO 8601 timestamp. */
  createdOn: string;
}

/** Options shared by the account-level Vectorize bindings. */
export interface VectorizeTokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

export interface ReadVectorizeClient {
  /** Read an index by name; `undefined` when the account has none with that name. */
  getIndex(
    name: string,
  ): Effect.Effect<
    VectorizeIndexInfo | undefined,
    vectorize.GetVectorizeError | SecretError,
    RuntimeContext
  >;
  /** List the account's indexes, every page. */
  listIndexes(): Effect.Effect<
    VectorizeIndexInfo[],
    vectorize.ListVectorizeError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's Vectorize indexes (names, dimensions, metrics) at
 * runtime. Grants the `Vectorize Read` permission group on the account and
 * nothing more.
 *
 * ### Find an index by name
 * **Example:** List the account's indexes from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const indexes = yield* Cloudflare.Vectorize.ReadVectorize();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const all = yield* indexes.listIndexes();
 *       return yield* HttpServerResponse.json(all.filter((i) => i.name.startsWith("tenant-")));
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Vectorize.ReadVectorizeHttp));
 * ```
 *
 * @binding
 * @product Vectorize
 * @category AI
 */
export interface ReadVectorize extends Binding.Service<
  ReadVectorize,
  "Cloudflare.Vectorize.ReadVectorize",
  (options?: VectorizeTokenOptions) => Effect.Effect<ReadVectorizeClient>
> {}

export const ReadVectorize = Binding.Service<ReadVectorize>("Cloudflare.Vectorize.ReadVectorize");
