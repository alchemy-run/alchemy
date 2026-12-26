import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, test } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import TransferredFromWorker from "./fixtures/rpc-do-transferred-from/worker.ts";

const CounterRpcs = RpcGroup.make(Rpc.make("ping", { success: Schema.String }));

test(
  "RpcDurableObject descriptor keeps the DurableObject binding props",
  () => {
    const props = {
      className: "CounterDO",
      transferredFrom: "OldHost",
      renamedFrom: "LegacyCounter",
      storage: "legacy-kv",
      scriptName: "other-worker",
    } as const;
    const plain = Cloudflare.DurableObject("Counter", props);
    const rpc = Cloudflare.RpcDurableObject("Counter", { schema: CounterRpcs, ...props });
    const bindingProps = (descriptor: Cloudflare.DurableObjectLike) => ({
      transferredFrom: descriptor.transferredFrom,
      renamedFrom: descriptor.renamedFrom,
      storage: descriptor.storage,
      scriptName: descriptor.scriptName,
      className: descriptor.className,
    });
    expect(bindingProps(rpc)).toEqual(bindingProps(plain));
  },
  { tags: ["unit", "provider:cloudflare", "provider:cloudflare:worker"] },
);

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test: localTest } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

interface DurableObjectBinding {
  type: string;
  name: string;
  className?: string;
  transferredFrom?: ReadonlyArray<string>;
  renamedFrom?: string;
}

localTest.provider(
  "RpcDurableObject class and bare forms bind transferredFrom like DurableObject",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const worker = yield* TransferredFromWorker;
          return { worker };
        }),
      );
      // Served by the local dev proxy — proof no cloud call ran.
      expect(deployed.worker.url).toMatch(/^http:\/\/localhost:\d+$/);

      const row = yield* Effect.gen(function* () {
        const state = yield* yield* State.State;
        return yield* state.get({
          stack: stack.name,
          stage: stack.stage,
          fqn: "RpcDoTransferredFromWorker",
        });
      }).pipe(Effect.provide(stack.state));
      expect(State.isResourceState(row)).toBe(true);
      const bindings: DurableObjectBinding[] = State.isResourceState(row)
        ? row.bindings.flatMap((b) => b.data.bindings ?? [])
        : [];
      const binding = (name: string) => {
        const found = bindings.find(
          (b) => b.type === "durable_object_namespace" && b.name === name,
        );
        return {
          className: found?.className,
          transferredFrom: found?.transferredFrom,
          renamedFrom: found?.renamedFrom,
        };
      };

      const plain = binding("PlainCounter");
      expect(plain).toEqual({
        className: "PlainCounterClass",
        transferredFrom: ["OldHost"],
        renamedFrom: "OldPlain",
      });
      // Every RPC form must carry the same normalized `transferredFrom` as
      // the plain `DurableObject`, plus its own `className`/`renamedFrom`.
      expect({
        modular: binding("ModularRpcCounter"),
        inline: binding("InlineRpcCounter"),
        bare: binding("BareRpcCounter"),
      }).toEqual({
        modular: { ...plain, className: "ModularCounterClass", renamedFrom: "OldModular" },
        inline: { ...plain, className: "InlineCounterClass", renamedFrom: "OldInline" },
        bare: { ...plain, className: "BareCounterClass", renamedFrom: "OldBare" },
      });
    }).pipe(Effect.onExit(() => stack.destroy())),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"],
    timeout: 180_000,
  },
);
