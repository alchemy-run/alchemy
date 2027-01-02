import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Output from "@/Output.ts";
import { Stack, type StackServices, type StackProps } from "@/Stack.ts";
import type { State } from "@/State/State.ts";

// Pins https://github.com/alchemy-run/alchemy/issues/1384: the Stack factory
// attaches runtime metadata that the overloads previously omitted.

type Expect<T extends true> = T;
type HasStackName<T> = T extends { readonly stackName: string } ? true : false;
type HasKey<T, K extends string> = K extends keyof T ? true : false;

declare const providers: Layer.Layer<never, never, StackServices>;
declare const state: Layer.Layer<State, never, StackServices>;
declare const options: StackProps<never>;

const configured = Stack(
  "Configured",
  { providers, state },
  Effect.succeed({ value: "ok" as const }),
);

type _ConfiguredHasName = Expect<HasStackName<typeof configured>>;
type _ConfiguredHasProviders = Expect<HasKey<typeof configured, "providers">>;
type _ConfiguredHasState = Expect<HasKey<typeof configured, "state">>;

configured satisfies Test.MakeOptions<never>;
Test.make(configured);

const classRef = Stack<{ value: string }, { value: string }>()("NamedStack");

type _ClassRefHasName = Expect<HasStackName<typeof classRef>>;
const _asNamed: { readonly stackName: string } = classRef;

const fromMake = classRef.make(options, Effect.succeed({ value: "ok" }));

type _MakeHasName = Expect<HasStackName<typeof fromMake>>;
type _MakeHasProviders = Expect<HasKey<typeof fromMake, "providers">>;
type _MakeHasState = Expect<HasKey<typeof fromMake, "state">>;

fromMake satisfies Test.MakeOptions<never>;
Test.make(fromMake);

class NamedStack extends Stack<
  NamedStack,
  {
    value: string;
  }
>()("NamedStack") {}

type _SubclassHasName = Expect<HasStackName<typeof NamedStack>>;
const _subclassAsNamed: { readonly stackName: string } = NamedStack;

// The declared shape is what consumers see when they yield the handle.
// A compiled stack still holds the inputs, including deferred outputs.
const value = Output.literal("ok");
const made = NamedStack.make(options, Effect.succeed({ value }));
type _PreservesDeferredValue = Expect<
  Equal<Effect.Success<typeof made>["output"]["value"], typeof value>
>;
// @ts-expect-error The handle requires a value.
NamedStack.make(options, Effect.succeed({}));
// @ts-expect-error The handle declares a string.
NamedStack.make(options, Effect.succeed({ value: 42 }));
// @ts-expect-error Only the handle has a make method at runtime.
Stack.make;

const scalar = Stack<string, string>()("Scalar");
scalar.make(options, Effect.succeed(value));
// @ts-expect-error The scalar handle requires a string.
scalar.make(options, Effect.succeed(42));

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
// @ts-expect-error Configure a class reference with .make before reusing it.
Test.make(InlineStack);

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
declare const anyStage: string;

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
