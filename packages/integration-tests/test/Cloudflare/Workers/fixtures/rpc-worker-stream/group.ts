import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as Schema from "effect/Schema";

/**
 * RPCs exposed by the stream target {@link RpcWorker} (#4464).
 *
 * - `ping` — unary control, returns `"pong"`.
 * - `numbers` — streaming response emitting `1, 2, 3`.
 * - `forever` — streaming response emitting an unbounded `1, 2, 3, …`
 *   sequence, so a caller can stop early with `Stream.take(…, 1)`.
 */
export class StreamTargetRpcs extends RpcGroup.make(
  Rpc.make("ping", {
    payload: {},
    success: Schema.String,
  }),
  Rpc.make("numbers", {
    payload: {},
    success: RpcSchema.Stream(Schema.Number, Schema.Never),
  }),
  Rpc.make("forever", {
    payload: {},
    success: RpcSchema.Stream(Schema.Number, Schema.Never),
  }),
) {}
