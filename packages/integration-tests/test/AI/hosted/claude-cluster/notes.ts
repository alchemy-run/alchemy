/**
 * A plain entity on the same pool, with an AWS binding of its own: it
 * writes to a bucket as the runners' task role.
 */
import { Bucket, PutObject, PutObjectHttp } from "@alchemy.run/aws/S3";
import * as Cluster from "@alchemy.run/effect-cluster";
import { Entity } from "effect/cluster";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Rpc } from "effect/rpc";
import * as Schema from "effect/Schema";
import { ClaudeClusterPool } from "./cluster.ts";

export const NotesBucket = Bucket("ClusterNotes", { forceDestroy: true });

export class Notes extends Cluster.Entity<Notes>()("Notes", [
  Rpc.make("Write", { payload: { text: Schema.String }, success: Schema.String }),
]) {}

export default Notes.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    const putObject = yield* PutObject(yield* NotesBucket);
    return Effect.gen(function* () {
      const { entityId } = yield* Entity.CurrentAddress;
      return Notes.of({
        Write: ({ payload }) =>
          putObject({ Key: `notes/${entityId}.txt`, Body: payload.text }).pipe(
            Effect.as(entityId),
            Effect.orDie,
          ),
      });
    });
    // The binding is built with what the pool gives its classes.
  }).pipe(Effect.provide(PutObjectHttp.pipe(Layer.provideMerge(ClaudeClusterPool)))),
);
