import type * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type {
  PipelinesStreamInfo,
  PipelinesTokenOptions,
  ReadPipelinesClient,
} from "./ReadPipelines.ts";

/** Options for {@link WritePipelinesClient.createStream}. */
export interface CreatePipelinesStreamOptions {
  /**
   * Accept records over the stream's HTTP endpoint, without authentication.
   * @default false
   */
  http?: boolean;
}

/**
 * The account-level stream operations `Pipelines Write` allows, with
 * {@link ReadPipelinesClient}'s reads.
 */
export interface WritePipelinesClient extends ReadPipelinesClient {
  /**
   * Make a stream. Names take letters, digits and underscores; a name already
   * taken fails with `StreamAlreadyExists`.
   */
  createStream(
    name: string,
    options?: CreatePipelinesStreamOptions,
  ): Effect.Effect<PipelinesStreamInfo, pipelines.CreateStreamError | SecretError, RuntimeContext>;
  /**
   * Delete a stream. Cloudflare refuses while a pipeline reads it
   * (`StreamInUse`). Deleting a missing stream succeeds.
   */
  deleteStream(
    streamId: string,
  ): Effect.Effect<void, pipelines.DeleteStreamError | SecretError, RuntimeContext>;
}

/**
 * Make and delete the account's Pipelines streams at runtime, for example a
 * stream per customer. Grants the `Pipelines Write` and
 * `Workers R2 Storage Write` permission groups on the account. The Pipelines API
 * refuses `Pipelines Write` alone (measured: `Forbidden`), though Cloudflare's
 * docs list it as enough.
 *
 * Cloudflare scopes the group to the whole account, so the token can change
 * any stream, sink or pipeline on it. To only list streams, use
 * `ReadPipelines`.
 *
 * ### Make a stream at runtime
 * **Example:** Create and delete a stream from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const pipelines = yield* Cloudflare.Pipelines.WritePipelines();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const stream = yield* pipelines.createStream("tenant_acme_events");
 *       return HttpServerResponse.text(stream.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Pipelines.WritePipelinesHttp));
 * ```
 *
 * @binding
 * @product Pipelines
 * @category Storage & Databases
 */
export interface WritePipelines extends Binding.Service<
  WritePipelines,
  "Cloudflare.Pipelines.WritePipelines",
  (options?: PipelinesTokenOptions) => Effect.Effect<WritePipelinesClient>
> {}

export const WritePipelines = Binding.Service<WritePipelines>(
  "Cloudflare.Pipelines.WritePipelines",
);
