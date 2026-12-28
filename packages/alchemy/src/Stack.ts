import type { ConfigError } from "effect/Config";
import * as Context from "effect/Context";
import type { Digest } from "effect/crypto/Digest";
import type { SecureRandom } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { FileSystem } from "effect/FileSystem";
import type { HttpClient } from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Path } from "effect/Path";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";
import type { ActionLike } from "./Action.ts";
import type { AlchemyContext } from "./AlchemyContext.ts";
import type { ArtifactStore } from "./Artifacts.ts";
import type { CredentialsStore } from "./Auth/Credentials.ts";
import type { ProfileStore } from "./Auth/Profile.ts";
import { AuthProvidersLive, type AuthProviders } from "./Auth/Registry.ts";
// Type-only: with verbatimModuleSyntax a value import would survive emit and
// drag the terminal helpers (node:tty, Sigil's ansi helpers) into every unbundled
// child process that loads Stack.ts.
import type { Interaction } from "./Interaction.ts";
import * as Output from "./Output.ts";
import type { Provider, ProviderCollectionLike } from "./Provider.ts";
import type { ResourceBinding, ResourceLike } from "./Resource.ts";
import type { SecretsEntry, SecretsOption } from "./Secrets/Provider.ts";
import { StackContext } from "./StackContext.ts";
import { Stage } from "./Stage.ts";
import { State } from "./State/State.ts";
import { stackConfigLayer } from "./Util/ConfigProvider.ts";
import { effectClass, taggedFunction } from "./Util/effect.ts";
import type { PlatformServices } from "./Util/PlatformServices.ts";

/**
 * Services the `providers` and `state` layers are typed to require: the stack
 * (`Stack`, `Stage`), the runtime's file system, path, process, crypto, and
 * digest services, HTTP client, scope, auth and stores, and CLI
 * context/interaction. `State` is supplied by the stack's `state` layer, so it
 * is not part of this set.
 */
export type StackServices =
  | Stack
  | Stage
  | Scope.Scope
  | FileSystem
  | Digest
  | SecureRandom
  | Path
  | AlchemyContext
  | HttpClient
  | ChildProcessSpawner
  | AuthProviders
  | ProfileStore
  | ArtifactStore
  | CredentialsStore
  | Interaction;

/**
 * Services a provider layer may supply to a stack program. Provider packages
 * opt in structurally: `ProviderCollectionLike` (`kind: "ProviderCollection"`),
 * `Provider<any>`, `EnvironmentLike` (`kind: "Environment"`), `CredentialsLike`
 * (`kind: "Credentials"`), and `DockerLike` (`key: "@alchemy/Docker"`).
 *
 * This is not yet exhaustive: provider-layer services without a marker (e.g.
 * `GCP.Credentials`, `GCP.Region`, `Azure.Location`, `AWS.Assets`,
 * `Cloudflare.Access`, `Fly.Credentials`, `Neon.Credentials`) are not extracted
 * by `Extract<Req, ProviderServices>` and are rejected by the direct-call
 * constraint. Completing the markers or inferring provider services from the
 * providers layer is tracked separately (see #4455/#4456).
 */
export type ProviderServices =
  | ProviderCollectionLike
  | Provider<any>
  | EnvironmentLike
  | CredentialsLike
  | DockerLike;

// tagged type to allow types like AWSEnvironment/AWS Region to bubble through
export interface EnvironmentLike {
  readonly kind: "Environment";
}

// tagged type to allow types like AWS Credentials to bubble through
export interface CredentialsLike {
  readonly kind: "Credentials";
}

export interface DockerLike {
  readonly key: "@alchemy/Docker";
}

/**
 * Runtime services a stack program may require (besides `Stack` and `Stage`):
 * the platform services, HTTP client, scope, auth and stores, CLI context and
 * interaction, and the stack's state store (`State`, supplied by the stack's
 * `state` layer).
 */
export type StackEffectServices =
  | PlatformServices
  | HttpClient
  | Scope.Scope
  | AuthProviders
  | AlchemyContext
  | Interaction
  | ProfileStore
  | CredentialsStore
  | ArtifactStore
  | State;

/**
 * An effect that runs with the stack runtime's services: its context is the
 * runtime's {@link StackEffectServices} plus any `Req` the effect requires.
 */
export type StackEffect<A, Err = never, Req = never> = Effect.Effect<
  A,
  Err,
  StackEffectServices | Req
>;

/**
 * Services the stack runtime supplies to a stack program: the stack's own
 * services (`Stack`, `Stage`) and the runtime's {@link StackEffectServices}
 * (platform services, HTTP client, scope, auth and stores, CLI context and
 * interaction, and `State`). Provider services are supplied by the `providers`
 * layer.
 */
export type StackProgramServices = StackEffectServices | Stack | Stage;

export type Stack = Context.ServiceClass.Shape<"Stack", Omit<StackSpec, "output">>;

/**
 * Where a stack's configuration comes from: a ConfigProvider layer, or a
 * list of them applied in order, later ones overriding earlier ones.
 *
 * The process environment implicitly closes every list, so the shell
 * overrides every provider. List `Secrets.ProcessEnv()` yourself to rank it
 * elsewhere, or `Secrets.ProcessEnv({ disabled: true })` to leave it out.
 * Omitting `secrets` preserves the existing ConfigProvider and CLI dotenv behavior.
 *
 * ```ts
 * secrets: [
 *   Doppler.Secrets({ project: "app", config: "dev" }),
 *   Secrets.DotEnv(),
 *   Secrets.ProcessEnv(),
 * ]
 * ```
 */
export type SecretProviders = SecretsEntry | ReadonlyArray<SecretsEntry>;

/**
 * The `secrets` option: providers, or a callback that picks them from the
 * stage, so one stack can read `.env` locally and a secrets manager
 * elsewhere:
 *
 * ```ts
 * secrets: ({ stage }) =>
 *   stage === "dev"
 *     ? Secrets.DotEnv()
 *     : Doppler.Secrets({ project: "app", config: stage }),
 * ```
 */
export type StackSecrets = SecretsOption<SecretProviders>;

/**
 * Options for configuring a stack. `providers` must provide the provider
 * services in `Req` (`Extract<Req, ProviderServices>`); any stack or runtime
 * services in `Req` are dropped by `Extract` and supplied by the runtime.
 *
 * `Extract<Req, ProviderServices>` only extracts provider services that opt in
 * to the {@link ProviderServices} markers; unmarked provider-layer services
 * are not extracted (see {@link ProviderServices}).
 */
export interface StackProps<Req> {
  providers: Layer.Layer<Extract<Req, ProviderServices>, never, StackServices>;
  state: Layer.Layer<State, never, StackServices>;
  /** Opt in to secret providers. When omitted, existing configuration is preserved. */
  secrets?: StackSecrets;
}

/**
 * Runtime fields the Stack factory attaches to a configured stack effect.
 * Class-reference forms expose only `stackName` until `.make(...)`.
 */
export type ConfiguredStackMeta<Req = never> = {
  readonly stackName: string;
} & StackProps<Req>;

/**
 * Services a configured stack effect requires when run: the runtime services
 * `build`/`make` need (`StackEffectServices` minus `AuthProviders` and `State`,
 * which the stack build supplies) plus `Stage` (which the caller supplies).
 * `Alchemist.layer()` + `Effect.scoped` + `buildServices` supply these in the
 * CLI and tests.
 */
export type ConfiguredStackServices = Exclude<StackEffectServices, AuthProviders | State> | Stage;

/**
 * What `Alchemy.Stack(...)` returns, and what an `alchemy.run.ts`
 * default-exports: the stack program, not yet run, with its providers,
 * state store, and secrets attached.
 *
 * `Req` is metadata used to type `providers`; the configured stack effect
 * itself has error channel `ConfigError` and requires
 * {@link ConfiguredStackServices}, which the CLI/evaluator/test harness
 * supplies.
 */
export type ConfiguredStack<Output, Req> = Effect.Effect<
  CompiledStack<Output>,
  ConfigError,
  ConfiguredStackServices
> &
  ConfiguredStackMeta<Req>;

/**
 * Define a stack: a named collection of resources deployed together.
 *
 * `eff` is a stack program: every `yield*` operand must be an `Effect`, not a
 * plain value. Yielding a non-Effect (such as a `string`) or an unresolved
 * identifier can poison `Effect.gen` inference with `any`/`unknown` in its
 * error and requirements channels, which surfaces as `effecttsgo`
 * `any-unknown-in-error-context` (and, when the poisoned channels are
 * `unknown`, `missing-effect-context` and `missing-effect-error`)
 * diagnostics.
 *
 * The direct-call overload accepts stack programs requiring
 * {@link StackProgramServices} (including `State` and the runtime's platform
 * services) or services marked in {@link ProviderServices}; it rejects
 * `unknown` requirements, custom services, and errors outside `ConfigError`.
 * `any` is not rejected by the constraint (TypeScript assignability), so a
 * program poisoned to `any` still compiles.
 */
export const Stack: Context.ServiceClass<Stack, "Stack", Omit<StackSpec, "output">> & {
  <Self>(): {
    <A, Req>(
      stackName: string,
      options: StackProps<NoInfer<Req>>,
      eff: Effect.Effect<A, ConfigError, Req>,
    ): Effect.Effect<Self, ConfigError, ConfiguredStackServices> & {
      new (_: never): A extends object ? A : {};
      readonly stackName: string;
      stage: {
        [stage: string]: Effect.Effect<Self>;
      };
    };
  };
  <Self, Shape, Stages extends string = string>(): {
    (stackName: string): Effect.Effect<Self> & {
      new (_: never): Output.ToOutput<Shape>;
      readonly stackName: string;
      /** Configure this stack reference with providers, state, and its program. */
      make: <A, Req>(
        options: StackProps<NoInfer<Req>>,
        effect: Effect.Effect<A, ConfigError, Req>,
      ) => ConfiguredStack<A, NoInfer<Req>>;
      stage: {
        readonly [S in Stages]: Effect.Effect<Self>;
      };
    };
  };
  <A, Req extends StackProgramServices | ProviderServices = never>(
    stackName: string,
    options: StackProps<NoInfer<Req>>,
    eff: Effect.Effect<A, ConfigError, Req>,
  ): ConfiguredStack<A, NoInfer<Req>>;
} = Object.assign(
  taggedFunction(
    StackContext,
    <A, Req>(
      stackName?: string,
      options?: StackProps<NoInfer<Req>>,
      eff?: Effect.Effect<A, ConfigError, Req>,
    ) => {
      if (!stackName) {
        return (stackName: string) =>
          Object.assign(
            // by default, reference the stack at the "current" stage of the importer
            Output.stackRef<A>(stackName).pipe(effectClass),
            {
              stackName,
              stage: createStageProxy(stackName),
              state: options?.state,
              providers: options?.providers,
              secrets: options?.secrets,
              make: <Req = never>(
                options: StackProps<NoInfer<Req>>,
                eff: Effect.Effect<A, ConfigError, Req>,
              ) =>
                // @ts-expect-error generic Req is not assignable to the direct-call constraint
                Stack(stackName, options, eff),
            },
          );
      }
      // The overloads above type the result; `make` takes `Req` behind the @ts-expect-error.
      // `effecttsgo/missing-effect-context` also flags the `make` call's Effect relation
      // because generic `Req` is not provably assignable to `ROut | StackProgramServices`.
      /* oxlint-disable effecttsgo/missing-effect-context */
      return eff!.pipe(
        // @ts-expect-error
        make({
          name: stackName,
          ...options!,
        }),
        (eff) =>
          Object.assign(eff, {
            stackName,
            stage: createStageProxy(stackName),
            state: options?.state,
            providers: options?.providers,
            secrets: options?.secrets,
          }),
      );
      /* oxlint-enable effecttsgo/missing-effect-context */
    },
  ),
) as any; // Overloads above are the public contract; implementation is not their intersection.

const createStageProxy = (stackName: string) =>
  new Proxy(
    {},
    {
      get: (_, stage: string) => Output.stackRef(stackName, { stage }),
    },
  );

export interface StackSpec<Output = any> {
  name: string;
  stage: string;
  // @internal
  resources: {
    [logicalId: string]: ResourceLike;
  };
  bindings: {
    [logicalId: string]: ResourceBinding[];
  };
  /** Tasks registered on the stack, keyed by FQN. */
  actions: {
    [logicalId: string]: ActionLike;
  };
  output: Output;
}

export interface CompiledStack<Output = any, Services = any> extends StackSpec<Output> {
  services: Context.Context<Services>;
}

export const StackName = Stack.use((stack) => Effect.succeed(stack.name));

export interface MakeStackProps<ROut = never> {
  name: string;
  /** Required; {@link make} dies with setup guidance when it is missing. */
  providers?: Layer.Layer<ROut, never, StackServices>;
  /** Required; {@link make} dies with setup guidance when it is missing. */
  state?: Layer.Layer<State, never, StackServices>;
  /** Opt in to secret providers. When omitted, existing configuration is preserved. */
  secrets?: StackSecrets;
  /** @internal */
  stack?: StackSpec;
}

/**
 * The scope a stack's state store is built into when it must close sooner
 * than the rest of the stack. A store holds its stack's lease until its scope
 * closes, so `evalStack` (`EvalStack.ts`) gives it one per call even when the caller
 * keeps providers alive in a longer scope.
 */
export class StateScope extends Context.Service<StateScope, Scope.Scope>()(
  "alchemy/Stack/StateScope",
) {}

/**
 * Whether {@link build} starts the state store's init while the providers
 * build, so a deploy that plans next doesn't wait for one after the other.
 * Set by the operations that read state after building (deploy planning);
 * everything else keeps the store lazy, so building a stack never touches
 * state unless something asks for it.
 *
 * @internal
 */
export const StartStateEarly: Context.Reference<boolean> = Context.Reference(
  "alchemy/Stack/StartStateEarly",
  { defaultValue: () => false },
);

/**
 * Fork `state`'s init when its layer builds and hand `State`'s consumers that
 * run's result, instead of running the store's effect again. The fiber lives
 * in the state layer's scope, so a provider or program failure that ends the
 * build interrupts it, and its own failure only surfaces when the planner
 * joins it.
 *
 * Everything else the state layer builds passes through unchanged:
 * `AWS.state()` merges the AWS environment (credentials, region) into the
 * stack, and providers read it from there during plan.
 */
const startedEarly = (state: Layer.Layer<State, never, StackServices>) =>
  state.pipe(
    Layer.flatMap((context) =>
      Layer.effectContext(
        context.pipe(
          Context.get(State),
          Effect.forkScoped,
          Effect.map((fiber) => context.pipe(Context.add(State, Fiber.join(fiber)))),
        ),
      ),
    ),
  );

/**
 * Build a stack's providers, state store, secrets config and `Stack` spec,
 * without running its program. Destroy needs nothing more: it plans from state
 * alone, and every row records the provider mode that deletes it.
 */
export const build = <ROut = never>(options: MakeStackProps<ROut>) =>
  Effect.all([Effect.scope, Effect.serviceOption(StateScope), StartStateEarly]).pipe(
    Effect.flatMap(([scope, stateScope, startStateEarly]) => {
      if (options.state == null) {
        return Effect.die(
          new Error(
            `Stack "${options.name}" is missing a state store. ` +
              `Add a \`state\` layer to the stack options, e.g.:\n` +
              `  Alchemy.Stack("${options.name}", {\n` +
              `    providers: Cloudflare.providers(),\n` +
              `    state: Cloudflare.state(), // <-- required\n` +
              `  }, ...)\n` +
              `See https://alchemy.run/state-store for available state stores.`,
          ),
        );
      }
      if (options.providers == null) {
        return Effect.die(
          new Error(
            `Stack "${options.name}" is missing a providers layer. ` +
              `Add a \`providers\` layer to the stack options, e.g.:\n` +
              `  Alchemy.Stack("${options.name}", {\n` +
              `    providers: Cloudflare.providers(), // <-- required\n` +
              `    state: Cloudflare.state(),\n` +
              `  }, ...)`,
          ),
        );
      }
      const state = startStateEarly ? startedEarly(options.state) : options.state;
      return options.providers.pipe(
        Layer.provideMerge(
          Option.match(stateScope, {
            onNone: () => state,
            onSome: (stateScope) =>
              state.pipe(Layer.buildWithScope(stateScope), Layer.effectContext),
          }),
        ),
        Layer.provideMerge(stackConfigLayer(options.secrets)),
        Layer.provideMerge(
          Layer.effect(
            Stack,
            Stage.pipe(
              Effect.map(
                (stage) =>
                  options.stack ?? {
                    name: options.name,
                    stage,
                    resources: {},
                    bindings: {},
                    actions: {},
                  },
              ),
            ),
          ),
        ),
        Layer.provideMerge(AuthProvidersLive),
        Layer.buildWithScope(scope),
      );
    }),
  );

/**
 * Build a stack's services with {@link build}, then run its program under them.
 *
 * `effect` is a stack program: every `yield*` operand must be an `Effect`, not
 * a plain value. Yielding a non-Effect or an unresolved identifier can poison
 * `Effect.gen` inference with `any`/`unknown` in its error and requirements
 * channels.
 *
 * `effect` may require the provider services in `ROut` or
 * {@link StackProgramServices} (including `State` and the runtime's platform
 * services). `any` is not rejected by the constraint (TypeScript
 * assignability).
 */
export const make =
  <ROut = never>(options: MakeStackProps<ROut>) =>
  <A, Err = never, Req extends ROut | StackProgramServices = never>(
    effect: Effect.Effect<A, Err, Req>,
  ) =>
    build(options).pipe(
      Effect.flatMap((context) =>
        Effect.all([effect, Stack, Effect.context<ROut | StackServices>()]).pipe(
          Effect.map(([output, stack, services]): CompiledStack<A, ROut | StackServices> => ({
            ...stack,
            output,
            services: Context.merge(services, context),
          })),
          Effect.provideContext(context),
        ),
      ),
    );

/** What `Alchemy.Stack(...)` attaches to the stack it returns: everything but its program. */
export interface StackDefinition<ROut = never> {
  readonly stackName: string;
  readonly providers?: Layer.Layer<ROut, never, StackServices>;
  readonly state?: Layer.Layer<State, never, StackServices>;
  readonly secrets?: StackSecrets;
}

export const CurrentStack = Effect.serviceOption(Stack)

  .pipe(Effect.map(Option.getOrUndefined));
