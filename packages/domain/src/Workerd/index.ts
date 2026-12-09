import { DurableObjectState } from "@alchemy.run/workerd/DurableObjectState";
import type { DurableObjectHostNamespace } from "@alchemy.run/workerd/ObjectHost";
import type { HttpEffect } from "alchemy/Http";
import { makeDurableObjectEngine } from "alchemy/Workers/DurableObjectEngine";
import { ObjectHost, type ObjectImpl } from "alchemy/Workers/ObjectHost";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import type { WorkflowEngine } from "effect/workflow";
/**
 * Host a domain model (`@alchemy.run/domain`) on the Durable Objects of a
 * workerd pool.
 *
 * @module
 */
import {
  type Attachment,
  className,
  type Host,
  makePlatform,
  type Namespace,
  type Retention,
  runtimeClaim,
  SUBSCRIPTION_HEADER,
} from "../DurableObjects.ts";
import type { Platform, Subscription } from "../Platform.ts";

export type { Retention } from "../DurableObjects.ts";

/**
 * Forward a live read's WebSocket upgrade (the current request) to the
 * instance that owns `key`, carrying the subscription. The caller sets the
 * header, overwriting any a client sent, so the instance can trust it.
 */
const connectTo = (namespace: Namespace, key: string, subscription: Subscription): HttpEffect =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const forwarded = request.modify({
      headers: Headers.set(
        request.headers,
        SUBSCRIPTION_HEADER,
        JSON.stringify({ key, subscription } satisfies Attachment),
      ),
    });
    const stub = (namespace as unknown as DurableObjectHostNamespace).getByName(key);
    return yield* stub.fetch(forwarded).pipe(Effect.orDie);
  }) as HttpEffect;

/**
 * The most a call between objects carries, as JSON. The object that
 * receives a call commits its rows with what they stage for the next hop,
 * about 3.5 times the call, and workerd's replica loses a commit of about
 * 2 MB of WAL (https://github.com/cloudflare/workerd/issues/8275).
 */
const CALL_BYTES = 128 * 1024;

/** Options for {@link layerDurableObjects}. */
export interface DurableObjectsOptions {
  /**
   * How long each object keeps the rows that only dedupe needs: command and
   * decision receipts, policy delivery marks, and cancelled scheduled
   * commands. An object deletes a few rows past their window each time it
   * commits, so an instance stops growing with its traffic. `"forever"`
   * keeps a kind of row.
   *
   * @default { receipts: "30 days", deliveries: "7 days", cancelled: "7 days" }
   */
  readonly retention?: Retention;
}

/**
 * Host a domain model on the Durable Objects of a workerd pool. Provide it
 * to the model's Layer, as `Domain.InMemory` or
 * `DomainCloudflare.layerDurableObjects()` would be, and provide
 * `Workerd.layerObjectHost()` beside it: every class of the model becomes a
 * Durable Object class of the Worker that provides them.
 *
 * Each aggregate instance, view key, policy and saga run is one Durable
 * Object, named after what it holds. Commands to one aggregate instance run
 * one at a time. Events, state and the outbox commit together in the
 * instance's SQLite, and the pool's bucket holds the commit before the
 * command is answered. Deliveries to views, projections and policies are
 * at least once and in order per source; scheduled commands and retries
 * are the instance's alarm. An object that moves to another node, because
 * its node stopped, takes all of that with it.
 *
 * Over `Domain.protocolWebSocket`, a live read's WebSocket is held by the
 * object that owns the key, which pushes every commit down it. When that
 * object moves, the socket closes and the client connects again.
 *
 * ### Hosting a model on workerd
 * **Example:** The model's Layer, and the Worker that serves its Api
 * ```typescript
 * // src/BankLive.ts
 * import * as DomainWorkerd from "@alchemy.run/domain/Workerd";
 * import * as Workerd from "@alchemy.run/workerd";
 * import * as Layer from "effect/Layer";
 * import { Bank, BankHandlers } from "./Bank.model.ts";
 *
 * export const BankLive = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(DomainWorkerd.layerDurableObjects()),
 *   Layer.provide(Workerd.layerObjectHost()),
 * );
 * ```
 *
 * ```typescript
 * // src/BankWorker.ts
 * import * as Workerd from "@alchemy.run/workerd";
 * import * as Effect from "effect/Effect";
 * import { BankLive } from "./BankLive.ts";
 * import { CustomerApi } from "./CustomerApi.api.ts";
 *
 * export default class BankWorker extends Workerd.Worker<BankWorker>()(
 *   "BankWorker",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* CustomerApi;
 *     return { fetch: api.fetch };
 *   }).pipe(Effect.provide(BankLive)),
 * ) {}
 * ```
 *
 * ### Keeping dedupe rows for a while
 * Receipts, policy delivery marks and cancelled scheduled commands exist
 * only to drop repeats. Each object deletes a few that are past their
 * window every time it commits.
 *
 * **Example:** Receipts for a year, delivery marks forever
 * ```typescript
 * export const BankLive = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(
 *     DomainWorkerd.layerDurableObjects({
 *       retention: { receipts: "365 days", deliveries: "forever" },
 *     }),
 *   ),
 *   Layer.provide(Workerd.layerObjectHost()),
 * );
 * ```
 *
 * @layer
 * @provides Domain.Platform
 * @provides WorkflowEngine
 */
export const layerDurableObjects = (
  options: DurableObjectsOptions = {},
): Layer.Layer<
  Platform | WorkflowEngine.WorkflowEngine | SecureRandom.SecureRandom,
  never,
  ObjectHost
> =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- built on the object host alone
  Layer.unwrap(
    Effect.gen(function* () {
      const objects = yield* ObjectHost;
      const host: Host = {
        // A model's classes are its own: `Bank.AccountAggregate`.
        declare: ({ modelName }, cls, impl) => objects.declare(className(modelName, cls), impl),
        lookup: ({ modelName }, cls) => objects.lookup?.(className(modelName, cls)),
        connect: connectTo,
        // The host's Worker: models on one host share its claim.
        claimKey: runtimeClaim(objects.name ?? "Workerd"),
      };
      // Sagas run on the workflow engine over the same host: each
      // execution is one Durable Object, its journal in that object's SQLite.
      const engine = makeDurableObjectEngine({
        declare: (cls, impl) =>
          objects.declare(cls, Effect.flatten(impl) as unknown as ObjectImpl) as never,
        state: DurableObjectState,
      });
      return Layer.merge(
        makePlatform(host, { retention: options.retention ?? {}, callBytes: CALL_BYTES }),
        engine,
      ).pipe(
        // The model's Layer needs it too.
        Layer.provideMerge(SecureRandom.layerWebCrypto),
      );
    }),
  ) as Layer.Layer<
    Platform | WorkflowEngine.WorkflowEngine | SecureRandom.SecureRandom,
    never,
    ObjectHost
  >;
