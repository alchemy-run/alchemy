import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

export const CounterRpcs = RpcGroup.make(Rpc.make("ping", { success: Schema.String }));

const rpcImpl = Effect.succeed(
  Effect.succeed(CounterRpcs.toLayer({ ping: () => Effect.succeed("pong") })),
);

const plainImpl = Effect.succeed(
  Effect.succeed({
    fetch: Effect.succeed(HttpServerResponse.text("ok")),
  }),
);

// Modular class form: the runtime is supplied by `ModularRpcCounter.make`.
export class ModularRpcCounter extends Cloudflare.RpcDurableObject<ModularRpcCounter>()(
  "ModularRpcCounter",
  {
    schema: CounterRpcs,
    transferredFrom: "OldHost",
    renamedFrom: "OldModular",
    className: "ModularCounterClass",
  },
) {}

export const ModularRpcCounterLive = ModularRpcCounter.make(rpcImpl);

// Inline class form.
export class InlineRpcCounter extends Cloudflare.RpcDurableObject<InlineRpcCounter>()(
  "InlineRpcCounter",
  {
    schema: CounterRpcs,
    transferredFrom: "OldHost",
    renamedFrom: "OldInline",
    className: "InlineCounterClass",
  },
  rpcImpl,
) {}

// Bare form.
export const BareRpcCounter = Cloudflare.RpcDurableObject(
  "BareRpcCounter",
  {
    schema: CounterRpcs,
    transferredFrom: "OldHost",
    renamedFrom: "OldBare",
    className: "BareCounterClass",
  },
  rpcImpl,
);

// Reference: the plain modular `DurableObject` class form with the same props.
export class PlainCounter extends Cloudflare.DurableObject<
  PlainCounter,
  { fetch: Effect.Effect<HttpServerResponse.HttpServerResponse> }
>()("PlainCounter", {
  transferredFrom: "OldHost",
  renamedFrom: "OldPlain",
  className: "PlainCounterClass",
}) {}

export const PlainCounterLive = PlainCounter.make(plainImpl);

export default class TransferredFromWorker extends Cloudflare.Worker<TransferredFromWorker>()(
  "RpcDoTransferredFromWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    yield* ModularRpcCounter;
    yield* InlineRpcCounter;
    yield* BareRpcCounter;
    yield* PlainCounter;

    return {
      fetch: Effect.succeed(HttpServerResponse.text("ok")),
    };
  }).pipe(Effect.provide([ModularRpcCounterLive, PlainCounterLive])),
) {}
