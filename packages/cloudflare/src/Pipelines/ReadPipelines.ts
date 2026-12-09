import type * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** A Pipelines stream on the account, as the Pipelines API lists it. */
export interface PipelinesStreamInfo {
  /** The stream's id. */
  id: string;
  /** The stream's name. */
  name: string;
  /** The stream's HTTP ingest endpoint, when HTTP ingest is on. */
  endpoint: string | undefined;
  /** When the stream was made, as an ISO 8601 timestamp. */
  createdAt: string;
}

/** Options shared by the account-level Pipelines bindings. */
export interface PipelinesTokenOptions {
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

/** The account-level stream reads `Pipelines Read` allows. */
export interface ReadPipelinesClient {
  /** Read a stream by id; `undefined` when the account has none with that id. */
  getStream(
    streamId: string,
  ): Effect.Effect<
    PipelinesStreamInfo | undefined,
    pipelines.GetStreamError | SecretError,
    RuntimeContext
  >;
  /**
   * List the account's streams, every page. `name` keeps those whose name
   * contains it, as the API filters.
   */
  listStreams(options?: {
    name?: string;
  }): Effect.Effect<
    PipelinesStreamInfo[],
    pipelines.ListStreamsError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's Pipelines streams (ids, names, endpoints) at runtime,
 * never the records sent to them. Grants the `Pipelines Read` and
 * `Workers R2 Storage Read` permission groups on the account. The Pipelines API
 * refuses `Pipelines Read` alone (measured: `Forbidden`), though Cloudflare's
 * docs list it as enough.
 *
 * ### Find a stream by name
 * **Example:** List the account's streams from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const pipelines = yield* Cloudflare.Pipelines.ReadPipelines();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const streams = yield* pipelines.listStreams({ name: "tenant_" });
 *       return yield* HttpServerResponse.json(streams);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Pipelines.ReadPipelinesHttp));
 * ```
 *
 * @binding
 * @product Pipelines
 * @category Storage & Databases
 */
export interface ReadPipelines extends Binding.Service<
  ReadPipelines,
  "Cloudflare.Pipelines.ReadPipelines",
  (options?: PipelinesTokenOptions) => Effect.Effect<ReadPipelinesClient>
> {}

export const ReadPipelines = Binding.Service<ReadPipelines>("Cloudflare.Pipelines.ReadPipelines");
