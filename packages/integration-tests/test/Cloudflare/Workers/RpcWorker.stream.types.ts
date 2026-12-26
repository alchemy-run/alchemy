import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Effect from "effect/Effect";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type * as Stream from "effect/Stream";
import type { StreamTargetRpcs } from "./fixtures/rpc-worker-stream/group.ts";
import type StreamTargetRpcWorker from "./fixtures/rpc-worker-stream/target-worker.ts";

type Assert<T extends true> = T;
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/**
 * The client `Cloudflare.RpcWorker.bind` yields for the stream target.
 * Declared, never executed, so the assertions below pin the declared
 * return type of `bind`.
 */
type StreamRpcs = RpcGroup.Rpcs<typeof StreamTargetRpcs>;
declare const boundStreamClient: Effect.Success<
  ReturnType<
    typeof Cloudflare.RpcWorker.bind<InstanceType<typeof StreamTargetRpcWorker>, StreamRpcs>
  >
>;

// Unary method: returns an `Effect` of the success type.
const ping = boundStreamClient.ping({});
type _PingReturnsEffect = Assert<
  typeof ping extends Effect.Effect<infer A, infer _E, infer _R> ? Equals<A, string> : false
>;
type _PingIsNotStream = Assert<typeof ping extends Stream.Stream<any, any, any> ? false : true>;

// `RpcSchema.Stream` methods: return a `Stream` of the element type (#4464).
const numbers = boundStreamClient.numbers({});
type _NumbersReturnsStream = Assert<
  typeof numbers extends Stream.Stream<infer A, infer _E, infer _R> ? Equals<A, number> : false
>;
type _NumbersIsNotEffect = Assert<
  typeof numbers extends Effect.Effect<any, any, any> ? false : true
>;

const forever = boundStreamClient.forever({});
type _ForeverReturnsStream = Assert<
  typeof forever extends Stream.Stream<infer A, infer _E, infer _R> ? Equals<A, number> : false
>;
