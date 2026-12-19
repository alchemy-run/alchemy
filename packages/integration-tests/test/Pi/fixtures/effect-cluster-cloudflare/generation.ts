/**
 * An entity on the sessions' pool that reads `PI_GENERATION` in its
 * Construction phase: a deploy that changes the value gives the pool's
 * Worker a new version, which each idle object moves to on its next call,
 * starting again with nothing in memory.
 */
import * as Cluster from "@alchemy.run/effect-cluster";
import { Entity } from "effect/cluster";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { Rpc } from "effect/rpc";
import * as Schema from "effect/Schema";
import { PiObjects } from "./cluster.ts";

const Generations = Entity.make("PiGeneration", [Rpc.make("Get", { success: Schema.String })]);

export default class PiGeneration extends Cluster.Entity<PiGeneration>()(
  Generations,
  { main: import.meta.url },
  Effect.gen(function* () {
    const generation = yield* Config.String("PI_GENERATION");
    return Effect.gen(function* () {
      return Generations.of({ Get: () => Effect.succeed(generation) });
    });
  }).pipe(Effect.provide(PiObjects)),
) {}
