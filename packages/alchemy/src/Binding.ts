import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { guardClient, recordAcquisition } from "./CapabilityGraph.ts";
import * as Gateway from "./Gateway.ts";
import type { Input } from "./Input.ts";
import * as Output from "./Output.ts";
import { describeDataPlane, type DataPlaneResolution } from "./Provider.ts";
import { isResource, type ResourceLike } from "./Resource.ts";
import { Self } from "./Self.ts";
import { wrapClientInvocations } from "./Util/ClientInvocations.ts";
import { taggedFunction } from "./Util/effect.ts";

export interface ServiceLike {
  kind: "Service";
}

export interface ServiceShape<
  Identifier extends string,
  Shape extends (...args: any[]) => Effect.Effect<any, any, any>,
>
  extends Context.ServiceClass.Shape<Identifier, Shape>, ServiceLike {}

type BindParameters<Parameters extends any[], Req = never> = Parameters extends []
  ? []
  : // Variadic lists (`number extends length`) — e.g. `(...parameters:
    // [Parameter, ...Parameter[]])` — must be checked FIRST: a plain array
    // also matches the optional-head pattern below with itself as the rest,
    // which recurses forever (TS2589).
    number extends Parameters["length"]
    ? Parameters extends [infer First, ...infer Rest]
      ? [
          Input<First> | Effect.Effect<First, never, Req>,
          ...Array<Input<Rest[number]> | Effect.Effect<Rest[number], never, Req>>,
        ]
      : Array<Input<Parameters[number]> | Effect.Effect<Parameters[number], never, Req>>
    : Parameters extends [infer First, ...infer Rest]
      ? [Input<First> | Effect.Effect<First, never, Req>, ...BindParameters<Rest, Req>]
      : // Optional head (e.g. `(bus?: EventBus)`) — `[infer F, ...R]` does
        // not match a tuple with an optional first element, which used to
        // collapse the whole parameter list to `[]` (`PutEvents(bus)` failed
        // with "Expected 0 arguments").
        Parameters extends [(infer First)?, ...infer Rest]
        ? [(Input<First> | Effect.Effect<First, never, Req>)?, ...BindParameters<Rest, Req>]
        : [];

/**
 * The combined tag + callable + type form of a binding (the `Resource.ts`-style
 * single-identifier pattern). `interface X extends Binding.Service<X, Id, Shape>`
 * declares the type; `const X = Binding.Service<X>(id)` produces a value that is at
 * once the Context tag (usable in `Layer.effect(X, …)` / `Effect.provide`), the
 * callable (`X(resource)`), and carries the type.
 */
export interface Service<
  Self,
  Identifier extends string,
  Shape extends (...args: any[]) => Effect.Effect<any, any, any>,
>
  extends Context.Service<Self, Shape>, ServiceLike {
  readonly key: Identifier;
  new (_: never): ServiceShape<Identifier, Shape>;
  <Req = never>(
    ...args: BindParameters<Parameters<Shape>, Req>
  ): Effect.Effect<
    Effect.Success<ReturnType<Shape>>,
    Effect.Error<ReturnType<Shape>>,
    Self | Effect.Services<ReturnType<Shape>> | Req
  >;
  /**
   * Invoke this capability at plan/deploy time as a **data source** — the
   * Terraform data-source / Pulumi invoke shape — and get an
   * {@link Output.Output} of the result.
   *
   * The returned Output is inert until the planner resolves it (with the
   * stack's services provided), so `execute` is safe to call from
   * composition code that is re-executed inside a deployed runtime bundle.
   * The capability's implementation layer must be registered on the stack
   * (cloud `providers()` layers include their plan-executable capabilities).
   *
   * Execution is hostless — {@link Host} resolves `undefined`, so
   * implementations skip their `host.bind` IAM/env wiring and only the read
   * runs. Failures die and fail the plan.
   *
   * Only capabilities whose runtime client is nullary (`() => Effect<A>`)
   * are executable; parameterized clients type as `never` here.
   */
  execute<Req = never>(
    ...args: BindParameters<Parameters<Shape>, Req>
  ): Effect.Success<ReturnType<Shape>> extends () => Effect.Effect<infer A, infer _E, infer R2>
    ? Output.ToOutput<A, Self | Effect.Services<ReturnType<Shape>> | R2 | Req>
    : never;
}

/** What a bind's arguments are bound to, as `Type(logicalId)`. A resource given in a list counts each. */
const acquisitionTargets = (
  args: ReadonlyArray<unknown>,
  resolved: ReadonlyArray<unknown>,
): ReadonlyArray<string> =>
  args.flatMap((arg, index) => {
    for (const candidate of [arg, resolved[index]]) {
      const found = (Array.isArray(candidate) ? candidate : [candidate])
        .filter(isResource)
        .map((resource) => `${resource.Type}(${resource.LogicalId})`);
      if (found.length > 0) return found;
    }
    return [];
  });

/**
 * The key under which the Effect a binding's call returns names its binding.
 * A binding's tag, a tool and a process are Effects too, so this is what
 * tells `S3.GetObject(bucket)` from them before it is yielded.
 */
export const BoundTypeId = "~alchemy/Binding/Bound" as const;

/** Whether `u` is what calling a binding returned: `S3.GetObject(bucket)`, not yet yielded. */
export const isBound = (
  u: unknown,
): u is Effect.Effect<unknown> & { readonly [BoundTypeId]: string } =>
  typeof u === "object" && u !== null && BoundTypeId in u;

/**
 * Build a combined tag+callable binding (see {@link Service}). The returned
 * value forwards the Effect/Tag protocol to its Context tag (via `taggedFunction`)
 * so `Layer.effect`/`provide` work, while being directly callable to bind a
 * resource at the call site.
 */
export const Service = <
  Self extends ServiceLike & {
    readonly key: string;
  },
>(
  id: Self["key"],
  options?: {
    /**
     * The binding configures the host it is provided on (a mount) and holds
     * no credential: under a sandbox gateway it is still built on the
     * sandbox, never on the gateway.
     */
    readonly local?: boolean;
  },
): Self => {
  // Tag key is the caller-supplied `id`, so it can't be a class declaration.
  // oxlint-disable-next-line effecttsgo/service-not-as-class
  const tag = Context.Service<Self, (...args: any[]) => Effect.Effect<any>>(id);
  const callable = (...args: any[]) =>
    // Marked, so what is handed one unyielded (an `AI.Process`'s prose) knows it for a bind.
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- binding services are generic over any capability; clients are typed per Self
    Object.assign(acquire(...args), { [BoundTypeId]: id });
  const acquire = (...args: any[]) =>
    tag.use((f: (...a: any[]) => Effect.Effect<any>) =>
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- binding services are generic over any capability; clients are typed per Self
      Effect.forEach(args, (arg) => (Effect.isEffect(arg) ? arg : Effect.succeed(arg)), {
        concurrency: "unbounded",
      }).pipe(
        Effect.flatMap((resolved) => {
          const local = options?.local === true;
          // A deployed runtime only holds the client to what the plan listed.
          // A sandbox with a gateway builds its bindings there (see `Gateway.ts`).
          if (globalThis.__ALCHEMY_RUNTIME__) {
            return Gateway.bind(id, resolved, f, local, (client) =>
              guardClient(id, () => acquisitionTargets(args, resolved), client),
            );
          }
          // The permission: this capability, over these targets, acquired by
          // whichever frame is current (see CapabilityGraph.ts).
          const targets = acquisitionTargets(args, resolved);
          return recordAcquisition({ binding: id, targets }).pipe(
            Effect.andThen(Gateway.bind(id, resolved, f, local)),
            // Deploy-time data-plane routing: the client's calls must target
            // whatever data plane the bound resource actually lives on. In an
            // `alchemy dev` run a local-mode resource exists only on the
            // emulator, so invoking its client against the ambient (live)
            // cloud environment would miss it — or worse, mutate the real
            // cloud. See {@link routeClientDataPlane}.
            Effect.flatMap((client) => routeClientDataPlane(resolved, client)),
            // A policy given by hand holds the client here too.
            Effect.flatMap((client) => guardClient(id, () => targets, client)),
          );
        }),
      ),
    );
  // Plan-time invoke (see the `execute` doc on `Service`): bind hostless —
  // `Binding.Host` is total and resolves `undefined`, so impls skip their
  // `host.bind` wiring — run the nullary client, and lift the result into an
  // Output the planner resolves with the stack's services.
  (callable as any).execute = (...args: any[]) =>
    Output.fromEffect(
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- binding services are generic over any capability; clients are typed per Self
      callable(...args).pipe(
        Effect.flatMap((client: any) => client()),
        Effect.orDie,
      ) as Effect.Effect<any, never, any>,
    );
  return taggedFunction(tag as any, callable) as unknown as Self;
};

/**
 * Route a binding client's invocations to the data plane its bound
 * resource(s) actually live on.
 *
 * A dual-provider resource in an `alchemy dev` run resolves to its LOCAL
 * provider (unless pinned live via `Alchemy.remote()`), so the physical
 * resource exists only on the local emulator. A client invoked at deploy
 * time — inside an {@link ../Action.ts Action} body or a plan-time
 * {@link Service.execute} — would otherwise resolve the ambient (live)
 * cloud environment and miss it, or mutate the real cloud. The bound
 * resource's provider registers the emulator context as
 * {@link ProviderService.localDataPlane} (e.g. AWS's `flociServices()`);
 * this wrapper provides it *closest* around every invocation, so it wins
 * over the ambient environment exactly like the local provider's lifecycle
 * override does.
 *
 * Resolution happens once per bind, in the same context the bind step ran
 * in (the Provider registry and `AlchemyContext` are ambient during stack
 * evaluation and apply). At runtime inside a deployed Function/Worker there
 * is no registry and no engine — the wrapper is skipped entirely.
 */
const routeClientDataPlane = (
  resolvedArgs: readonly unknown[],
  client: unknown,
): Effect.Effect<any> =>
  Effect.suspend(() => {
    if (globalThis.__ALCHEMY_RUNTIME__) return Effect.succeed(client);
    // Bind arguments are the capability's target resources by convention —
    // scan the top level plus one array level (multi-resource bindings like
    // ExecuteTransaction take tuples of resources).
    const resources = resolvedArgs.flatMap((arg): ResourceLike[] =>
      Array.isArray(arg) ? arg.filter(isResource) : isResource(arg) ? [arg] : [],
    );
    // Account-scoped clients (no resource among the args) need no routing:
    // the ambient environment is already mode-aware — a dev run's ambient IS
    // the emulator (see AWS/Providers.ts), a deploy's is the live chain.
    if (resources.length === 0) return Effect.succeed(client);
    return Effect.gen(function* () {
      const planes: DataPlaneResolution[] = [];
      for (const resource of resources) {
        planes.push(yield* describeDataPlane(resource));
      }
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- data-plane layers are provider-registered Layer<any, any, never>
      const local = [...new Set(planes.flatMap((p) => (p.kind === "local" ? [p.layer] : [])))];
      if (local.length > 0) {
        if (local.length > 1 || planes.some((p) => p.kind !== "local")) {
          // Say exactly where each resource lands: a dual provider that never
          // registered a data plane is the usual culprit, and it would
          // otherwise read as "live" — the report that sent a user chasing a
          // `remote()` they never wrote.
          const where = resources
            .map((r, i) => `${r.FQN} → ${describeResolution(planes[i]!)}`)
            .join("; ");
          return yield* Effect.die(
            `Binding client spans mixed data planes: ${where}. A single API ` +
              "call cannot span the local emulator and the real cloud. If a " +
              "resource above is meant to be emulated, its provider must " +
              "declare `dataPlane` on its ProviderLayer.dual registration; " +
              "otherwise make the bound resources' modes agree (e.g. pipe them " +
              "all through Alchemy.remote(), or none).",
          );
        }
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- data-plane layers are provider-registered Layer<any, any, never>
        return wrapClientInvocations(client, local[0]!);
      }
      // Live-mode / `Alchemy.remote()`: ambient in a `dev` run is the
      // emulator, so provide the registration-captured live environment
      // closest (the inverse of the local wrap above).
      const live = [
        ...new Set(
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- data-plane layers are provider-registered Layer<any, any, never>
          planes.flatMap((p) => (p.kind === "live" && p.layer !== undefined ? [p.layer] : [])),
        ),
      ];
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- data-plane layers are provider-registered Layer<any, any, never>
      if (live.length === 1) return wrapClientInvocations(client, live[0]!);
      return client;
    });
  });

const describeResolution = (plane: DataPlaneResolution): string => {
  switch (plane.kind) {
    case "local":
      return "local emulator";
    case "live":
      return "real cloud (live mode)";
    case "undeclared":
      return `real cloud (its provider ${plane.providerType} is dual-mode but registers no local data plane)`;
    case "agnostic":
      return "real cloud (mode-agnostic provider)";
    case "unregistered":
      return "real cloud (no provider registered)";
  }
};

/**
 * Resolves the host resource a binding is attaching to (the Worker / Lambda
 * Function), i.e. `Self`. It is typed WITHOUT a Context requirement because it
 * is only ever read at DEPLOY time, inside the `if (!globalThis.__ALCHEMY_RUNTIME__)`
 * guard of a binding's impl layer — at runtime the host is absent and the guard
 * skips it, so leaking a `Self` requirement onto the runtime client would be
 * wrong.
 *
 * Total: resolves to `undefined` when no host is ambient — a plan-time
 * {@link Service.execute} invoke, or a binding client provided directly in a
 * script/test outside any Function. Providers narrow it before calling
 * `host.bind` (e.g. Cloudflare's `isWorker`, or `AWSBindings.runsAsRole`);
 * both reject `undefined`.
 */
export const Host: Effect.Effect<ResourceLike | undefined> = Effect.suspend(() =>
  Effect.flatMap(BoundHost, (bound) =>
    bound !== undefined
      ? Effect.succeed(bound)
      : Effect.flatMap(Gateway.installed, (gateway) =>
          // A sandbox's bindings attach to its gateway, not to the sandbox, and
          // are built there under the same host.
          gateway?.in === "deploy" || gateway?.in === "gateway"
            ? Effect.succeed(gateway.self as ResourceLike)
            : Effect.serviceOption(
                Self as unknown as Context.Service<ResourceLike, ResourceLike>,
              ).pipe(Effect.map(Option.getOrUndefined)),
        ),
  ),
);

/** The host {@link withHost} names for the bindings made inside it. */
const BoundHost: Context.Reference<ResourceLike | undefined> = Context.Reference(
  "alchemy/Binding/BoundHost",
  { defaultValue: (): ResourceLike | undefined => undefined },
);

/**
 * Make the bindings acquired in `effect` attach to `host` instead of the
 * resource the program deploys to: {@link Host} resolves to it.
 *
 * Use it for a binding that configures another resource than the one
 * running the code. A Lambda that runs its agents' sandboxes on an AgentCore
 * Runtime mounts their file system on that Runtime, not on itself:
 *
 * ```typescript
 * const mounted = yield* AWS.EFS.Mount(accessPoint, { path: "/mnt/workspaces" }).pipe(
 *   Binding.withHost(runtime),
 * );
 * ```
 */
export const withHost =
  (host: ResourceLike) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, BoundHost, host);
