import type * as Test from "@alchemy.run/test/Alchemy";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import { WebSocketConstructor } from "effect/socket/Socket";
import * as Stdio from "effect/Stdio";
import * as Terminal from "effect/Terminal";
import {
  Stack,
  make,
  type CompiledStack,
  type ConfiguredStackServices,
  type ProviderServices,
  type StackServices,
  type StackProps,
} from "@/Stack.ts";
import { State } from "@/State/State.ts";

// Pins https://github.com/alchemy-run/alchemy/issues/1384: the Stack factory
// attaches runtime metadata that the overloads previously omitted.
// Pins https://github.com/alchemy-run/alchemy/issues/4488: stack bodies may
// require the runtime's platform services and the stack's state store, while
// custom services and custom errors stay rejected in direct calls.

type Expect<T extends true> = T;
type HasStackName<T> = T extends { readonly stackName: string } ? true : false;
type HasKey<T, K extends string> = K extends keyof T ? true : false;
type ErrorOf<T> = T extends Effect.Effect<any, infer E, any> ? E : never;
type RequirementsOf<T> = T extends Effect.Effect<any, any, infer R> ? R : never;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

declare const providers: Layer.Layer<never, never, StackServices>;
declare const state: Layer.Layer<State, never, StackServices>;
declare const options: StackProps<never>;
// Satisfies the `providers` option in both the inferred and constraint-fallback
// cases, so the negative tests below fail on the stack body rather than on the
// options argument.
declare const providerServices: Layer.Layer<ProviderServices, never, StackServices>;
declare const anyStage: string;
declare const unknownRequirements: Effect.Effect<{ value: string }, Config.ConfigError, unknown>;
declare const unknownError: Effect.Effect<{ value: string }, unknown, never>;
declare const anyRequirements: Effect.Effect<{ value: string }, Config.ConfigError, any>;
declare const anyError: Effect.Effect<{ value: string }, any, never>;

// Compile-only: every runtime expression lives in this never-called function so
// the file has no top-level side effects.
const _typeTests = () => {
  const configured = Stack(
    "Configured",
    { providers, state },
    Effect.succeed({ value: "ok" as const }),
  );

  type _ConfiguredHasName = Expect<HasStackName<typeof configured>>;
  type _ConfiguredHasProviders = Expect<HasKey<typeof configured, "providers">>;
  type _ConfiguredHasState = Expect<HasKey<typeof configured, "state">>;

  configured satisfies Test.MakeOptions<never>;

  const classRef = Stack<{ value: string }, { value: string }>()("NamedStack");

  type _ClassRefHasName = Expect<HasStackName<typeof classRef>>;
  const _asNamed: { readonly stackName: string } = classRef;

  const fromMake = classRef.make(options, Effect.succeed({ value: "ok" }));

  type _MakeHasName = Expect<HasStackName<typeof fromMake>>;
  type _MakeHasProviders = Expect<HasKey<typeof fromMake, "providers">>;
  type _MakeHasState = Expect<HasKey<typeof fromMake, "state">>;

  fromMake satisfies Test.MakeOptions<never>;

  class NamedStack extends Stack<
    NamedStack,
    {
      value: string;
    }
  >()("NamedStack") {}

  type _SubclassHasName = Expect<HasStackName<typeof NamedStack>>;
  const _subclassAsNamed: { readonly stackName: string } = NamedStack;

  class InlineStack extends Stack<InlineStack>()(
    "InlineStack",
    { providers, state },
    Effect.succeed({ value: 1 }),
  ) {}

  type _InlineHasName = Expect<HasStackName<typeof InlineStack>>;
  // @ts-expect-error Inline class references do not retain providers.
  InlineStack.providers;
  // @ts-expect-error Inline class references do not retain state.
  InlineStack.state;
  // @ts-expect-error Inline class references are not test harness configuration.
  InlineStack satisfies Test.MakeOptions<never>;

  class StagedStack extends Stack<StagedStack, { value: string }, "prod" | `pr-${number}`>()(
    "StagedStack",
  ) {}

  type _StageReturnsSelf = Expect<Equal<typeof StagedStack.stage.prod, Effect.Effect<StagedStack>>>;
  StagedStack.stage.prod;
  StagedStack.stage["pr-42"];
  // @ts-expect-error
  StagedStack.stage.prdo;
  // @ts-expect-error
  StagedStack.stage["pr-abc"];
  // @ts-expect-error
  StagedStack.stage[anyStage];

  type _DefaultStageReturnsSelf = Expect<
    Equal<(typeof NamedStack.stage)[string], Effect.Effect<NamedStack>>
  >;
  type _InlineStageReturnsSelf = Expect<
    Equal<(typeof InlineStack.stage)[string], Effect.Effect<InlineStack>>
  >;
  NamedStack.stage[anyStage];
  InlineStack.stage[anyStage];

  const withState = Stack(
    "WithState",
    { providers, state },
    Effect.gen(function* () {
      const stateEffect = yield* State;
      const stdio = yield* Stdio.Stdio;
      const terminal = yield* Terminal.Terminal;
      const webSocket = yield* WebSocketConstructor;
      return { stateEffect, stdio, terminal, webSocket };
    }),
  );

  type _WithStateHasName = Expect<HasStackName<typeof withState>>;
  type _WithStateHasProviders = Expect<HasKey<typeof withState, "providers">>;
  type _WithStateHasState = Expect<HasKey<typeof withState, "state">>;
  // `Req` is not recoverable from `ConfiguredStack` for non-provider services
  // (see #4455), so assert that runtime services do not leak into `providers`.
  type _WithStateProviders = Expect<Equal<Layer.Success<typeof withState.providers>, never>>;
  type _WithStateError = Expect<Equal<ErrorOf<typeof withState>, Config.ConfigError>>;
  type _WithStateRequirements = Expect<
    Equal<RequirementsOf<typeof withState>, ConfiguredStackServices>
  >;
  withState satisfies Test.MakeOptions<never>;

  class StatefulInlineStack extends Stack<StatefulInlineStack>()(
    "StatefulInlineStack",
    { providers, state },
    Effect.gen(function* () {
      yield* State;
      yield* Stdio.Stdio;
      yield* Terminal.Terminal;
      return { value: "ok" };
    }),
  ) {}

  type _StatefulInlineHasName = Expect<HasStackName<typeof StatefulInlineStack>>;
  type _StatefulInlineError = Expect<
    Equal<ErrorOf<typeof StatefulInlineStack>, Config.ConfigError>
  >;
  type _StatefulInlineRequirements = Expect<
    Equal<RequirementsOf<typeof StatefulInlineStack>, ConfiguredStackServices>
  >;

  const stateClassRef = Stack<{ value: string }, { value: string }>()("StateClassRef");
  const stateFromMake = stateClassRef.make(
    { providers, state },
    Effect.gen(function* () {
      yield* State;
      yield* Stdio.Stdio;
      yield* Terminal.Terminal;
      return { value: "ok" };
    }),
  );

  type _StateFromMakeHasName = Expect<HasStackName<typeof stateFromMake>>;
  type _StateFromMakeHasProviders = Expect<HasKey<typeof stateFromMake, "providers">>;
  type _StateFromMakeHasState = Expect<HasKey<typeof stateFromMake, "state">>;
  type _StateFromMakeProviders = Expect<
    Equal<Layer.Success<typeof stateFromMake.providers>, never>
  >;
  type _StateFromMakeError = Expect<Equal<ErrorOf<typeof stateFromMake>, Config.ConfigError>>;
  type _StateFromMakeRequirements = Expect<
    Equal<RequirementsOf<typeof stateFromMake>, ConfiguredStackServices>
  >;
  stateFromMake satisfies Test.MakeOptions<never>;

  // `make`'s inferred R is `StackServices` plus the program's `Req`; requiring
  // every platform service makes it equal `ConfiguredStackServices`.
  const _fromExportedMake = () =>
    make({ name: "ExportedMake", providers, state })(
      Effect.gen(function* () {
        yield* State;
        yield* Stdio.Stdio;
        yield* Terminal.Terminal;
        yield* WebSocketConstructor;
        return { value: "ok" };
      }),
    );
  type FromExportedMake = ReturnType<typeof _fromExportedMake>;
  type _FromExportedMakeError = Expect<Equal<ErrorOf<FromExportedMake>, Config.ConfigError>>;
  type _FromExportedMakeRequirements = Expect<
    Equal<RequirementsOf<FromExportedMake>, ConfiguredStackServices>
  >;
  type _FromExportedMakeSuccess = Expect<
    Equal<Effect.Success<FromExportedMake>, CompiledStack<{ value: string }, StackServices>>
  >;

  const configErrorStack = Stack(
    "ConfigErrorStack",
    { providers, state },
    Effect.gen(function* () {
      const value = yield* Config.String("SOME_CONFIG");
      return { value };
    }),
  );

  type _ConfigErrorStackError = Expect<Equal<ErrorOf<typeof configErrorStack>, Config.ConfigError>>;
  type _ConfigErrorStackRequirements = Expect<
    Equal<RequirementsOf<typeof configErrorStack>, ConfiguredStackServices>
  >;

  class CustomService extends Context.Service<CustomService, string>()(
    "test/Stack/CustomService",
  ) {}
  class CustomStackError extends Data.TaggedError("CustomStackError")<{
    readonly message: string;
  }> {}

  Stack(
    "CustomServiceStack",
    { providers: providerServices, state },
    // @ts-expect-error custom services are not provided by the stack
    Effect.gen(function* () {
      return { custom: yield* CustomService };
    }),
  );

  make({ name: "CustomMake", providers: providerServices, state })(
    // @ts-expect-error custom services are not provided by the stack
    Effect.gen(function* () {
      return { custom: yield* CustomService };
    }),
  );

  Stack(
    "CustomErrorStack",
    { providers, state },
    // @ts-expect-error custom errors are not part of the stack error channel
    Effect.gen(function* () {
      yield* Effect.fail(new CustomStackError({ message: "boom" }));
      return { value: "ok" };
    }),
  );

  // #4488 failure mode: unknown requirements rejected
  Stack(
    "UnknownRequirements",
    { providers, state },
    // @ts-expect-error unknown requirements are not stack runtime or provider services
    unknownRequirements,
  );

  // #4488 failure mode: unknown error rejected
  Stack(
    "UnknownError",
    { providers, state },
    // @ts-expect-error unknown errors are not part of the stack error channel
    unknownError,
  );

  // #4488 failure mode: `any` poisoning is accepted by the constraint (documented).
  // `any` is assignable to every constraint; the Stack constraint cannot reject it.
  // The JSDoc on Stack/make warns that `yield*` non-Effects and unresolved
  // identifiers can poison Effect.gen inference to `any`/`unknown`.
  Stack("AnyRequirements", { providers: providerServices, state }, anyRequirements);
  Stack("AnyError", { providers: providerServices, state }, anyError);

  // #4488 failure mode: yield* non-Effect / any poisoning
  const poisoned = Effect.gen(function* () {
    yield* undefined as any;
    return { value: "ok" };
  });
  Stack("Poisoned", { providers: providerServices, state }, poisoned);

  // @ts-expect-error yielding a non-Effect poisons Effect.gen inference
  const stringPoisoned = Effect.gen(function* () {
    yield* "not an effect";
    return { value: "ok" };
  });
};
