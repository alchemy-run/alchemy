import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { StreamTargetRpcs } from "./group.ts";

/**
 * Effect-native `RpcWorker` serving {@link StreamTargetRpcs} over NDJSON:
 * one unary method (`ping`) and two streaming methods (`numbers`,
 * `forever`). Used as the *callee* of `Cloudflare.RpcWorker.bind` in the
 * stream fixture (#4464).
 */
export default class StreamTargetRpcWorker extends Cloudflare.RpcWorker<StreamTargetRpcWorker>()(
  "StreamTargetRpcWorker",
  { main: import.meta.url, schema: StreamTargetRpcs },
  Effect.gen(function* () {
    const handlers = StreamTargetRpcs.toLayer({
      ping: () => Effect.succeed("pong"),
      numbers: () => Stream.fromIterable([1, 2, 3]),
      forever: () =>
        Stream.iterate(1, (n) => n + 1).pipe(Stream.schedule(Schedule.spaced("10 millis"))),
    });
    return RpcServer.toHttpEffect(StreamTargetRpcs).pipe(
      Effect.provide(Layer.mergeAll(handlers, RpcSerialization.layerNdjson)),
    );
  }),
) {}
