import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

// #4465: every `RpcDurableObject` overload accepts the `DurableObject`
// class props (`transferredFrom`, `renamedFrom`, `className`, `errors`).

class CounterRpcs extends RpcGroup.make(Rpc.make("ping", { success: Schema.String })) {}

class CounterNotFound extends Schema.TaggedError<CounterNotFound>()("CounterNotFound", {}) {}

const impl = Effect.succeed(
  Effect.succeed(CounterRpcs.toLayer({ ping: () => Effect.succeed("pong") })),
);

const descriptor = Cloudflare.RpcDurableObject("Descriptor", {
  schema: CounterRpcs,
  transferredFrom: "OldHost",
  renamedFrom: "LegacyDescriptor",
  className: "DescriptorClass",
  errors: [CounterNotFound],
});

class ModularRpcCounter extends Cloudflare.RpcDurableObject<ModularRpcCounter>()(
  "ModularRpcCounter",
  {
    schema: CounterRpcs,
    transferredFrom: "OldHost",
    renamedFrom: "OldModular",
    className: "ModularCounterClass",
    errors: [CounterNotFound],
  },
) {}

class InlineRpcCounter extends Cloudflare.RpcDurableObject<InlineRpcCounter>()(
  "InlineRpcCounter",
  {
    schema: CounterRpcs,
    transferredFrom: "OldHost",
    renamedFrom: "OldInline",
    className: "InlineCounterClass",
    errors: [CounterNotFound],
  },
  impl,
) {}

const bareRpcCounter = Cloudflare.RpcDurableObject(
  "BareRpcCounter",
  {
    schema: CounterRpcs,
    transferredFrom: "OldHost",
    renamedFrom: "OldBare",
    className: "BareCounterClass",
    errors: [CounterNotFound],
  },
  impl,
);

void [descriptor, ModularRpcCounter, InlineRpcCounter, bareRpcCounter];
