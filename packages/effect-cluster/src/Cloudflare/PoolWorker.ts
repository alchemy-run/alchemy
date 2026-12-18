/**
 * The Worker a `ClusterCloudflare.DurableObjectPool` Layer deploys. While deploying it
 * declares the Durable Object classes every cluster uses; inside the
 * deployed Worker it also builds each class the pool hosts, registers
 * them for those objects, and serves the gateway callers reach them through.
 *
 * The pool Layer declares it, and the entry module it generates for the
 * Worker's bundle default-exports it with the hosted classes imported.
 *
 * @internal
 */
import * as Cloudflare from "@alchemy.run/cloudflare/Workers";
import type { InputProps } from "alchemy/Input";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { serveObjectPool } from "../internal/ObjectPoolWorker.ts";
import { type HostedDefinition, wakeScheduled } from "../internal/ObjectSharding.ts";
import {
  EntityObject,
  host,
  ScheduledObject,
  WorkflowObject,
  workflowEngine,
} from "./internal/Objects.ts";

export type { HostedDefinition } from "../internal/ObjectSharding.ts";

/**
 * The pool's Worker `id`. `definitions` are the classes it hosts, which
 * only the deployed Worker builds; `props` are its props, which only the
 * deploy reads.
 */
export const poolWorker = (
  id: string,
  props: InputProps<Cloudflare.WorkerProps> | undefined,
  definitions: ReadonlyArray<HostedDefinition>,
) =>
  Cloudflare.Worker(
    id,
    props ?? {},
    Effect.gen(function* () {
      const entities = yield* EntityObject;
      const scheduled = yield* ScheduledObject;
      const workflows = yield* WorkflowObject;
      // A Cron Trigger wakes every singleton and cron each minute, in case
      // their alarms stopped.
      yield* Cloudflare.cron("* * * * *", () => wakeScheduled(scheduled));
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        return { fetch: Effect.succeed(HttpServerResponse.empty({ status: 404 })) };
      }
      // A class that fails to build fails every call, with its cause in the
      // Worker's logs rather than in a response anyone can read.
      return yield* serveObjectPool(
        { host, engine: workflowEngine },
        definitions,
        entities,
        scheduled,
        workflows,
      ).pipe(
        Effect.tapCause((cause) => Effect.logError("Effect Cluster pool failed to start", cause)),
        Effect.catchCause(() =>
          Effect.succeed({
            fetch: Effect.succeed(
              HttpServerResponse.text(
                "Effect Cluster pool failed to start; see the Worker's logs.",
                {
                  status: 503,
                },
              ),
            ),
          }),
        ),
      );
    }).pipe(Effect.provide(Cloudflare.CronEventSourceLive)),
  );
