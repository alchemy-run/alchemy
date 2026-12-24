/**
 * What a pool Worker on Durable Objects serves, whichever workerd host runs
 * it: every hosted class built once in the isolate, behind the gateway.
 *
 * @internal
 */
import { runtimeConfigProvider } from "alchemy/Runtime";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { RpcSerialization, RpcServer } from "effect/rpc";
import * as Scope from "effect/Scope";
import type { WorkflowEngine } from "effect/workflow";
import { authorized, gatewayServer } from "./Gateway.ts";
import {
  type HostedDefinition,
  hostClasses,
  makeObjectSharding,
  type Namespace,
  type ObjectHost,
  type ScheduledObjectStub,
  wakeScheduled,
} from "./ObjectSharding.ts";

/** The host's part of a pool Worker: its name, and its workflow engine. */
export interface ObjectPoolPlatform {
  readonly host: ObjectHost;
  readonly engine: (
    objects: () => Namespace<unknown>,
  ) => Layer.Layer<WorkflowEngine.WorkflowEngine>;
}

export const serveObjectPool = Effect.fn(function* (
  platform: ObjectPoolPlatform,
  definitions: ReadonlyArray<HostedDefinition>,
  entities: unknown,
  scheduled: Namespace<ScheduledObjectStub>,
  workflows: unknown,
) {
  // The classes' own environment, which the deploy packs into one secret.
  const packed = yield* Config.String("CLUSTER_ENV").pipe(Config.withDefault(""));
  const env = (packed ? JSON.parse(packed) : {}) as Record<string, string>;
  yield* Effect.sync(() => Object.assign(globalThis.process.env, env));
  // A Worker's runtime Config reads its bindings, which don't hold these:
  // the classes read them through a provider of their own.
  const ambient = yield* ConfigProvider.ConfigProvider;
  const provider = ConfigProvider.fromUnknown(env, { preserveEmptyStrings: true }).pipe(
    runtimeConfigProvider,
    ConfigProvider.orElse(ambient),
  );
  // Built in the isolate's own scope: once, and never closed (workerd has
  // no teardown hook). Workflows run on the Durable Object engine.
  const hosted = yield* hostClasses({
    definitions,
    scope: Scope.makeUnsafe(),
    sharding: makeObjectSharding(() => entities as never, platform.host),
    engine: platform.engine(() => workflows as never),
  }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, provider));

  const token = Redacted.value(yield* Config.Redacted("CLUSTER_GATEWAY_TOKEN"));
  const { group, handlers } = gatewayServer(
    hosted.entities.map((entry) => entry.entity),
    new Map(hosted.workflows.map((entry) => [entry.workflow._tag, entry.workflow])),
  );
  let woken = false;
  return {
    fetch: authorized(token)(
      Effect.gen(function* () {
        // The first call this isolate serves starts the singletons and
        // crons, so they run without waiting for the Cron Trigger.
        if (!woken) {
          woken = true;
          yield* wakeScheduled(scheduled);
        }
        const app = yield* RpcServer.toHttpEffect(group).pipe(
          Effect.provide(Layer.mergeAll(handlers, RpcSerialization.layerNdjson)),
          Effect.provideContext(hosted.services),
        );
        return yield* app;
      }),
    ),
  };
});
