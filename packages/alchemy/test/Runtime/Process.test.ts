import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { isResolved } from "@/Diff.ts";
import { HttpServer } from "@/Http.ts";
import * as Plan from "@/Plan";
import { Platform, type Main, type PlatformProps } from "@/Platform.ts";
import * as Provider from "@/Provider.ts";
import { Resource } from "@/Resource";
import { entrypointTag, resolveProgram } from "@/Runtime/Bootstrap.ts";
import { createHostRuntimeContext, type HostRuntimeContext } from "@/Runtime/Process.ts";
import { ServerHost } from "@/Runtime/ServerHost.ts";
import { RuntimeContext } from "@/RuntimeContext.ts";
import * as Stack from "@/Stack";
import { Stage } from "@/Stage";
import { inMemoryState, State } from "@/State";

// A minimal hosted Platform (like AWS.ECS.Task / AWS.EC2.Instance) whose
// runtime context is built by the shared `createHostRuntimeContext`. Its
// provider is a no-op so the plan never touches the cloud.
interface HostProps extends PlatformProps {
  main?: string;
}

interface Host extends Resource<"Test.Host", HostProps, { ok: boolean }> {}

type HostServices = ServerHost;
type HostShape = Main<HostServices>;

const Host: Platform<Host, HostServices, HostShape, HostRuntimeContext> = Platform("Test.Host", {
  createRuntimeContext: createHostRuntimeContext("Test.Host"),
});

const hostProvider = () =>
  Provider.succeed(Host, {
    list: () => Effect.succeed([]),
    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
    }),
    reconcile: Effect.fn(function* ({ output }) {
      return output ?? { ok: true };
    }),
    delete: Effect.fn(function* () {}),
  });

const { test } = Test.make({
  providers: hostProvider(),
  state: inMemoryState(),
});

const makePlan = <A, Err, Req>(
  effect: Effect.Effect<A, Err, Req>,
): Effect.Effect<Plan.Plan<A>, Err, State> =>
  effect.pipe(
    // @ts-expect-error - Stack.make's typing erases R unsoundly here
    Stack.make({
      name: "test",
      providers: Layer.empty,
      state: inMemoryState(),
    }),
    Effect.provideService(Stage, "test"),
    Effect.flatMap((stackSpec: any) => Plan.make(stackSpec)),
    Effect.provide(hostProvider()),
  );

// Unit-level: the shared host context exposes run / serve / exports and folds
// both run-registered loops and serve-registered handlers into a single
// `exports.program` that the generated container/instance entry runs.
test(
  "createHostRuntimeContext collects run + serve into exports.program",
  Effect.gen(function* () {
    const ctx = createHostRuntimeContext("Test.Host")("my-host");

    expect(ctx.Type).toBe("Test.Host");
    expect(typeof ctx.run).toBe("function");
    expect(typeof ctx.serve).toBe("function");
    expect(typeof ctx.get).toBe("function");
    expect(typeof ctx.set).toBe("function");

    const ran = yield* Ref.make<string[]>([]);
    yield* ctx.run(Ref.update(ran, (xs) => [...xs, "loop"]));
    // serve registers an HTTP handler runner; with no HttpServer bound it is a
    // harmless no-op, so the program completes without crashing.
    yield* ctx.serve(Effect.succeed(HttpServerResponse.text("ok")));

    const { program } = yield* ctx.exports;
    yield* program;

    expect(yield* Ref.get(ran)).toEqual(["loop"]);
  }),
  { tags: ["unit", "local"] },
);

class LoopName extends Context.Service<LoopName, string>()("Test.LoopName") {}

// An event source registers its poll loop with `run` during Construction; the
// program runs later, outside whatever was provided around the registration.
test(
  "run keeps the services provided around it, and takes Scope from the program",
  Effect.gen(function* () {
    const ctx = createHostRuntimeContext("Test.Host")("services");
    const seen = yield* Ref.make<{ name: string; scope: Scope.Scope } | undefined>(undefined);

    yield* ctx
      .run(
        Effect.gen(function* () {
          yield* Ref.set(seen, { name: yield* LoopName, scope: yield* Scope.Scope });
        }),
      )
      .pipe(Effect.provideService(LoopName, "poller"), Effect.scoped);

    const { program } = yield* ctx.exports;
    const programScope = yield* Scope.make();
    yield* program.pipe(Effect.provideService(Scope.Scope, programScope));

    const result = yield* Ref.get(seen);
    expect(result?.name).toBe("poller");
    expect(result?.scope).toBe(programScope);
  }),
  { tags: ["unit", "local"] },
);

// Regression for #706: the generated container/instance entrypoint resolves the
// long-running program via `RuntimeContext.exports` (an Effect) and then runs
// `.program`. `exports` is an Effect, so the entry MUST flat-map it before
// touching `.program` — reaching for `exports.program` directly yields
// `undefined`. This asserts both the (wrong) direct access and the (correct)
// resolved access, mirroring the entry's `flatMap(exports) → flatMap(.program)`.
test(
  "exports must be resolved before reading .program (generated-entry contract)",
  Effect.gen(function* () {
    const ran = yield* Ref.make(false);
    const ctx = createHostRuntimeContext("Test.Host")("entry");
    yield* ctx.run(Ref.set(ran, true));

    // Direct access — what the broken entry did — is undefined.
    expect((ctx.exports as { program?: unknown }).program).toBeUndefined();

    // Correct access: resolve the Effect, then run the program.
    const { program } = yield* ctx.exports;
    yield* program;
    expect(yield* Ref.get(ran)).toBe(true);
  }),
  { tags: ["unit", "local"] },
);

// Regression for #706: a hosted Platform program can `yield* ServerHost` and
// call `host.run(...)` during plan. Before the fix this died with
// "Service not found: Alchemy::ServerHost". Returning `{ fetch }` additionally
// exercises the host `serve` path (previously "No serve handler").
test(
  "Platform provides ServerHost to a hosted program during plan",
  Effect.gen(function* () {
    const plan = yield* Host(
      "MyHost",
      { main: "index.ts" },
      Effect.gen(function* () {
        const host = yield* ServerHost;
        // The long-running loop — only registered during plan, never run.
        yield* host.run(Effect.void);
        return {
          fetch: Effect.succeed(HttpServerResponse.text("ok")),
        };
      }),
    ).pipe(makePlan);

    expect(plan.resources["MyHost"]?.action).toBe("create");
  }),
  { tags: ["unit", "local"] },
);

// A `serve` handler runs in the server's context, not the host's `run` loop,
// so it reads `RuntimeContext` from the program the bootstrap resolves. Before
// the fix a handler that yielded it died with "Service not found".
test(
  "a serve handler reads the platform's RuntimeContext through resolveProgram",
  Effect.gen(function* () {
    const ctx = createHostRuntimeContext("Test.Host")("served");
    // The platform's own context object, as `createRuntimeContext` returns it.
    const platformContext = { ...ctx, marker: "platform" };
    const seen = yield* Deferred.make<string | undefined, unknown>();
    const handler = Effect.gen(function* () {
      const runtime = yield* RuntimeContext;
      yield* Deferred.succeed(seen, (runtime as { marker?: string }).marker);
      return HttpServerResponse.text("ok");
    });
    // `resolveProgram` is what provides the handler's `RuntimeContext`; hide
    // the requirement from this test's own context so that is what's tested.
    yield* ctx.serve(handler as Effect.Effect<HttpServerResponse.HttpServerResponse>);

    // A server that handles one request as soon as it is registered and
    // reports the handler's failure, if any.
    const server = HttpServer.of({
      serve: (handler) =>
        Effect.forkScoped(
          (handler as Effect.Effect<unknown, unknown>).pipe(
            Effect.catchCause((cause) => Deferred.failCause(seen, cause)),
          ),
        ).pipe(Effect.asVoid),
    });
    const fiber = yield* resolveProgram("program").pipe(
      Effect.provideService(entrypointTag, { RuntimeContext: platformContext }),
      Effect.provideService(HttpServer, server),
      Effect.scoped,
      Effect.forkChild,
    );
    expect(yield* Deferred.await(seen)).toBe("platform");
    yield* Fiber.interrupt(fiber);
  }),
  { tags: ["unit", "local"] },
);
