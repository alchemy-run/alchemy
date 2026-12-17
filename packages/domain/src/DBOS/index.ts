import { layerDurableObjectEngine } from "@alchemy.run/dbos/Workflows";
import { ObjectHost } from "alchemy/Workers/ObjectHost";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { WorkflowEngine } from "effect/workflow";
import { className, type Host, makePlatform, type Retention } from "../DurableObjects.ts";
import type { Platform } from "../Platform.ts";

export type { Retention } from "../DurableObjects.ts";

export interface DurableObjectsOptions {
  /** How long to keep command receipts, policy deliveries and cancelled schedules. */
  readonly retention?: Retention;
  /** How long a participant waits for a decision or backfill status before yielding its turn. Defaults to 2 seconds. */
  readonly statusTimeout?: Duration.Input;
}

/**
 * Host a Domain model on DBOS Durable Objects. The model and its sagas
 * share one object host. The HTTP server holds live read sockets and polls
 * each subscription's object for changes.
 *
 * **Example:** Host a bank model on DBOS
 * ```typescript
 * import * as DBOS from "@alchemy.run/dbos";
 * import * as DomainDBOS from "@alchemy.run/domain/DBOS";
 * import * as Layer from "effect/Layer";
 * import { Bank, BankHandlers } from "./Bank.model.ts";
 *
 * export const BankLive = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(DomainDBOS.layerDurableObjects()),
 *   Layer.provide(DBOS.layerObjectHost("Bank")),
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
  Layer.unwrap(
    Effect.gen(function* () {
      const objects = yield* ObjectHost;
      const host: Host = {
        declare: ({ modelName }, cls, impl) => objects.declare(className(modelName, cls), impl),
        claimKey: Effect.succeed(objects),
      };
      return Layer.merge(
        makePlatform(host, {
          retention: options.retention ?? {},
          pollWebSockets: true,
          serializedCalls: { statusTimeout: options.statusTimeout ?? "2 seconds" },
        }),
        layerDurableObjectEngine(),
      ).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));
    }),
  );
