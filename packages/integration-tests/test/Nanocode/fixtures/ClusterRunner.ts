import { strict as assert } from "node:assert";
import * as AI from "@alchemy.run/ai";
import { EntitySessions } from "@alchemy.run/ai/EffectCluster";
import * as ClusterDocker from "@alchemy.run/effect-cluster/Docker";
import { RunnerHost } from "@alchemy.run/effect-cluster/Host";
import { HarnessLive, nativeModel } from "@alchemy.run/nanocode";
import { EntityStorage } from "@alchemy.run/nanocode/EffectCluster";
import { NodeClusterHttp } from "@effect/platform-node";
import * as PgClient from "@effect/sql-pg/PgClient";
import { entrypointLayer, stackConstant } from "alchemy/Runtime/Bootstrap";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { ClusterWorkflowEngine, RunnerAddress, ShardId, Sharding } from "effect/cluster";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import model from "./ModelWorker.ts";

const [, , key, phase, port, schema] = process.argv;
if (!key || !phase || !port || !schema) throw new Error("Missing session, phase or schema");
const interrupted = () => process.exit(1);
process.once("disconnect", interrupted);
Object.assign(globalThis, { __ALCHEMY_RUNTIME__: true });
const databaseUrl = process.env.NANOCODE_POSTGRES_URL!;
class Recorder extends AI.Process<Recorder>()("Recorder", {}) {}
class Direct extends AI.Model<Direct>()("direct") {}
const resumed = Promise.withResolvers<void>();
let dispatched = 0;
const pool = ClusterDocker.SwarmPool("NanoPool").pipe(
  Layer.provide(ClusterDocker.Database("NanoCluster")),
);
const sessions = EntitySessions(
  "NanoSessions",
  { main: import.meta.url, pool },
  Recorder.toLayer({ description: "Record a message." })`Answer the user.`.pipe(
    Layer.provide(
      AI.DefaultModel(Direct).pipe(
        Layer.provideMerge(
          nativeModel(Direct, {
            provider: "claude",
            model: "claude-haiku-5-5",
            claude_orchestration: "direct",
            dispatch: async () => {
              if (phase === "kill") {
                process.send!("in-model");
                return new Promise<never>(() => {});
              }
              dispatched++;
              resumed.resolve();
              return model.fetch();
            },
          }),
        ),
      ),
    ),
    Layer.provide(HarnessLive),
    Layer.provide(EntityStorage),
  ),
);
const address = Option.some(RunnerAddress.make("127.0.0.1", Number(port)));
const cluster = NodeClusterHttp.layer({
  transport: "http",
  storage: "sql",
  shardingConfig: {
    runnerAddress: address,
    runnerListenAddress: address,
    runnerHealthCheckInterval: "500 millis",
    shardsPerGroup: 1,
    runnerJoinDebounce: "50 millis",
    refreshAssignmentsInterval: "250 millis",
    shardLockRefreshInterval: "500 millis",
    shardLockExpiration: "2 seconds",
    entityMessagePollInterval: "200 millis",
  },
}).pipe(
  Layer.provideMerge(
    PgClient.layer({
      url: Redacted.make(databaseUrl),
      startupParameters: { search_path: schema },
    }),
  ),
);

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const services: Layer.Layer<never, never, any>[] = [];
      const host = RunnerHost.of({
        host: (entry, launch) =>
          Effect.sync(() => {
            services.push(
              launch,
              entry.entity
                .toLayer(
                  Effect.provide(entry.instance, entry.context) as Effect.Effect<any, never, any>,
                  { concurrency: entry.options.concurrency },
                )
                .pipe(Layer.provide(Layer.succeedContext(entry.context))),
            );
          }),
      });
      const context = yield* Layer.build(entrypointLayer(sessions)).pipe(
        Effect.provideService(RunnerHost, host),
      );
      const recorder = Context.get(context, Recorder);
      const session = recorder.get(key);
      if (!services.length) throw new Error("No hosted session entity");
      yield* Effect.gen(function* () {
        for (const layer of services) yield* Layer.build(layer as Layer.Layer<never>);
        if (phase === "kill") {
          // The first owner must hold the only shard before it can accept the durable send.
          const sharding = yield* Sharding.Sharding;
          const shard = ShardId.make("default", 1);
          const acquired = yield* Effect.sync(() => sharding.hasShardId(shard)).pipe(
            Effect.repeat({ until: Boolean, times: 8, schedule: Schedule.spaced("500 millis") }),
          );
          assert.ok(acquired, "The initial runner never acquired its shard");
          yield* session.send("survive", { requestId: "durable" });
          return yield* Effect.never;
        }
        process.send!("joined");
        // Do not call the session until the persisted alarm alone has woken the new runner.
        yield* Effect.promise(() => resumed.promise).pipe(Effect.timeout("25 seconds"));
        const { items } = yield* session.history().pipe(
          Effect.repeat({
            until: (page) => page.items.length >= 2,
            schedule: Schedule.spaced("250 millis"),
            times: 8,
          }),
        );
        assert.equal(dispatched, 1);
        assert.deepEqual(
          items.map(({ item }) => ("text" in item ? item.text : item.type)),
          ["survive", "split-ok"],
        );
        yield* recorder.delete(key);
      }).pipe(Effect.provide(ClusterWorkflowEngine.layer.pipe(Layer.provideMerge(cluster))));
    }),
  ).pipe(
    Effect.provide([
      RuntimeContext.phantom,
      stackConstant("NanocodeFailover", "test"),
      ConfigProvider.layer(ConfigProvider.fromUnknown({ CLUSTER_DATABASE_URL: databaseUrl })),
    ]),
  ),
);

process.off("disconnect", interrupted);
process.disconnect?.();
