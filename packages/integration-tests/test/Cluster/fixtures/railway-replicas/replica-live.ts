/** The replica entity's implementation. */
import type * as Cluster from "@alchemy.run/effect-cluster";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { Replicas } from "./replica.ts";

export const replicaLive = <R>(main: string, pool: Cluster.PoolLayer<R>) =>
  Replicas.make(
    { main },
    Effect.gen(function* () {
      return Effect.gen(function* () {
        const balance = yield* Ref.make(0);
        return Replicas.of({
          Where: () =>
            Effect.gen(function* () {
              return {
                service: yield* Config.String("RAILWAY_SERVICE_ID"),
                replica: yield* Config.String("RAILWAY_REPLICA_ID"),
              };
            }).pipe(Effect.orDie),
          Credit: ({ payload }) => Ref.updateAndGet(balance, (n) => n + payload.amount),
        });
      });
    }).pipe(Effect.provide(pool)),
  );
