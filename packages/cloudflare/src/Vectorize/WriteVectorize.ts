import type * as vectorize from "@distilled.cloud/cloudflare/vectorize";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type {
  ReadVectorizeClient,
  VectorizeIndexInfo,
  VectorizeTokenOptions,
} from "./ReadVectorize.ts";
import type { DistanceMetric, Preset } from "./VectorizeIndex.ts";

/**
 * Options for {@link WriteVectorizeClient.createIndex}: the `Index`
 * resource's own. Give `dimensions` and `metric`, or a `preset` that sets
 * both.
 */
export type CreateIndexOptions = (
  | { dimensions: number; metric: DistanceMetric; preset?: never }
  | { preset: Preset; dimensions?: never; metric?: never }
) & {
  description?: string;
};

/**
 * The account-level Vectorize operations `Vectorize Write` allows. It also
 * allows reading the account's indexes, so the client has
 * {@link ReadVectorizeClient}'s members too.
 */
export interface WriteVectorizeClient extends ReadVectorizeClient {
  /** Make an index. A name already taken fails with `IndexAlreadyExists`. */
  createIndex(
    name: string,
    options: CreateIndexOptions,
  ): Effect.Effect<
    VectorizeIndexInfo,
    vectorize.CreateVectorizeError | SecretError,
    RuntimeContext
  >;
  /** Delete an index and its vectors. Deleting a missing index succeeds. */
  deleteIndex(
    name: string,
  ): Effect.Effect<void, vectorize.DeleteVectorizeError | SecretError, RuntimeContext>;
}

/**
 * Make and delete the account's Vectorize indexes at runtime. Grants the
 * `Vectorize Write` permission group on the account and nothing more.
 *
 * Cloudflare scopes `Vectorize Write` to the whole account (no grant reaches
 * an index that doesn't exist yet), so the token can change any index on it.
 *
 * ### Make an index at runtime
 * **Example:** Create and delete an index from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const indexes = yield* Cloudflare.Vectorize.WriteVectorize();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const index = yield* indexes.createIndex("tenant-acme", {
 *         dimensions: 768,
 *         metric: "cosine",
 *       });
 *       return HttpServerResponse.text(index.name);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Vectorize.WriteVectorizeHttp));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "VECTORIZE_TOKEN" });
 * const indexes = yield* Cloudflare.Vectorize.WriteVectorize({ token });
 * ```
 *
 * @binding
 * @product Vectorize
 * @category AI
 */
export interface WriteVectorize extends Binding.Service<
  WriteVectorize,
  "Cloudflare.Vectorize.WriteVectorize",
  (options?: VectorizeTokenOptions) => Effect.Effect<WriteVectorizeClient>
> {}

export const WriteVectorize = Binding.Service<WriteVectorize>(
  "Cloudflare.Vectorize.WriteVectorize",
);
