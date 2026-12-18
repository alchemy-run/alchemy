import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Output from "@/Output.ts";
import { Platform, type Main, type PlatformProps } from "@/Platform.ts";
import * as Provider from "@/Provider.ts";
import type { Resource } from "@/Resource.ts";
import { createHostRuntimeContext, type HostRuntimeContext } from "@/Runtime/Process.ts";
import { ServerHost } from "@/Runtime/ServerHost.ts";
import * as Stack from "@/Stack.ts";
import { StackName } from "@/Stack.ts";
import { Stage } from "@/Stage.ts";
import { inMemoryState } from "@/State/index.ts";

interface Host extends Resource<
  "Test.PlatformIsolationHost",
  PlatformProps & { env?: Record<string, unknown> },
  { ok: boolean },
  never,
  Provider.Provider<Host>
> {}

const Host: Platform<Host, ServerHost, Main<ServerHost>, HostRuntimeContext> = Platform(
  "Test.PlatformIsolationHost",
  { createRuntimeContext: createHostRuntimeContext("Test.PlatformIsolationHost") },
);

class BindingClient extends Context.Service<BindingClient, { stackName: string }>()(
  "test/PlatformIsolationBinding",
) {}

// Like a token-backed binding, initialization captures an Output on its host.
const BindingLive = Layer.effect(
  BindingClient,
  Effect.gen(function* () {
    const stackName = yield* StackName;
    yield* Output.named(Output.literal(stackName), "BOUND_STACK_NAME").asEffect();
    return { stackName };
  }),
);

// Both stack builds use this exact declaration and binding Layer instance.
const makeSharedHost = (afterFirstBinding: Effect.Effect<void>) =>
  Host(
    "SharedHost",
    {},
    Effect.gen(function* () {
      const stackName = yield* StackName;
      const client = yield* BindingClient;
      yield* Output.named(Output.literal(client.stackName), "CLIENT_STACK_NAME").asEffect();
      if (stackName === "first-stack") yield* afterFirstBinding;
    }).pipe(Effect.provide(BindingLive)),
  );

const hostProvider = () =>
  Provider.succeed(Host, {
    list: () => Effect.succeed([]),
    diff: () => Effect.succeed(undefined),
    reconcile: () => Effect.succeed({ ok: true }),
    delete: () => Effect.void,
  });

const { test } = Test.make({ providers: hostProvider(), state: inMemoryState() });

const build = (sharedHost: ReturnType<typeof makeSharedHost>, name: string) =>
  sharedHost.pipe(
    Stack.make({ name, providers: hostProvider(), state: inMemoryState() }),
    Effect.flatMap((compiled) =>
      Output.evaluate(compiled.resources.SharedHost!.Props.env ?? {}, {}).pipe(
        Effect.provideContext(compiled.services),
      ),
    ),
    Effect.provideService(Stage, "test"),
    // Independent stack builds must not share their outer layer cache either.
    Effect.provideServiceEffect(Layer.CurrentMemoMap, Effect.sync(Layer.makeMemoMapUnsafe)),
    Effect.scoped,
  );

test(
  "a shared Platform captures bindings independently in overlapping stack builds",
  Effect.gen(function* () {
    const firstBound = yield* Deferred.make<void>();
    const releaseFirst = yield* Deferred.make<void>();
    const sharedHost = makeSharedHost(
      Deferred.succeed(firstBound, undefined).pipe(Effect.andThen(Deferred.await(releaseFirst))),
    );
    const first = yield* Effect.forkChild(build(sharedHost, "first-stack"));

    yield* Effect.gen(function* () {
      // Keep the first binding's scope alive until the second stack has built.
      // This overlaps actual layer lifetimes without relying on scheduling delays.
      yield* Deferred.await(firstBound);
      const secondEnv = yield* build(sharedHost, "second-stack");
      yield* Deferred.succeed(releaseFirst, undefined);
      const firstEnv = yield* Fiber.join(first);

      expect(firstEnv).toMatchObject({
        BOUND_STACK_NAME: "first-stack",
        CLIENT_STACK_NAME: "first-stack",
      });
      expect(secondEnv).toMatchObject({
        BOUND_STACK_NAME: "second-stack",
        CLIENT_STACK_NAME: "second-stack",
      });
    }).pipe(Effect.ensuring(Deferred.succeed(releaseFirst, undefined)));
  }),
  { tags: ["unit", "local"], timeout: 10_000 },
);
