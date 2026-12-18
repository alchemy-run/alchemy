import {
  Credentials,
  type Config as PolarCredentialsConfig,
} from "@distilled.cloud/polar/Credentials";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

/**
 * How a Polar binding reaches the API from any host.
 *
 * Polar authorizes with organization access tokens, and an organization
 * access token can't create another one (the token API needs a signed-in
 * user), so no binding can mint a narrower token per host. Instead the
 * deployer's token is bound into the host as a secret at deploy, read back
 * at runtime through `RuntimeContext`, and never written to the bundle.
 * Polar has no workload identity to federate with, so a token is the only
 * credential a host can hold.
 *
 * Deploy runtimes with a dedicated organization access token carrying only
 * the scopes your bindings need: create it in the dashboard and put it in
 * the profile (or `POLAR_ACCESS_TOKEN`) the deploy uses.
 */
export interface PolarAccess {
  /**
   * Run Polar operations with the host's credentials. Provides
   * `Credentials` and an `HttpClient`; the result requires only
   * `RuntimeContext`.
   */
  readonly authorize: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;
}

/** The deployer's credentials, resolved at deploy with the stack's services. */
const deployerCredentials = Effect.flatten(Credentials).pipe(Effect.orDie);

const accessToken = Output.fromEffect(
  Effect.map(deployerCredentials, (credentials) => credentials.apiKey),
);
const apiBaseUrl = Output.fromEffect(
  Effect.map(deployerCredentials, (credentials) => credentials.apiBaseUrl),
);

/**
 * Bind an Output into the host under `key`: at deploy it records the value
 * for the host's environment, at runtime it reads it back.
 *
 * SAFETY: `Output.bind` asks for `RuntimeContext`, which every host provides
 * to its Construction phase, the only place a binding's outer Effect runs;
 * yielding an Output directly (`yield* output`) is typed the same way.
 */
const bindToHost = <A>(output: Output.Output<A, unknown>, key: string) =>
  output.bind(key) as unknown as Effect.Effect<Effect.Effect<A>>;

const withCredentials = <A, E, R>(
  config: PolarCredentialsConfig,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient>> =>
  effect.pipe(
    Effect.provide(
      Layer.mergeAll(Layer.succeed(Credentials, Effect.succeed(config)), FetchHttpClient.layer),
    ),
  );

/**
 * Resolve once, when a binding's layer is built: returns a function that,
 * on a host, binds the token into the host at deploy and reads it back at
 * runtime; with no host (a script, plan-time code), it uses the ambient
 * Polar credentials.
 */
export const makeAccess = Effect.gen(function* () {
  const ambientCredentials = yield* Effect.serviceOption(Credentials);
  const ambientHttp = yield* Effect.serviceOption(HttpClient.HttpClient);

  return Effect.fn(function* () {
    const host = yield* Binding.Host;
    if (host === undefined) {
      const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
        if (Option.isNone(ambientCredentials) || Option.isNone(ambientHttp)) {
          return Effect.die(
            "A Polar binding ran without a host and without Polar credentials; provide Polar.providers().",
          );
        }
        return effect.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(Credentials, ambientCredentials.value),
              Layer.succeed(HttpClient.HttpClient, ambientHttp.value),
            ),
          ),
        );
      };
      return { authorize } as PolarAccess;
    }

    const token = yield* bindToHost(accessToken, "POLAR_ACCESS_TOKEN");
    const baseUrl = yield* bindToHost(apiBaseUrl, "POLAR_API_BASE_URL");
    const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        // A secret env value can come back unwrapped on some hosts.
        const apiKey: Redacted.Redacted<string> | string = yield* token;
        return yield* withCredentials(
          {
            apiKey: typeof apiKey === "string" ? Redacted.make(apiKey) : apiKey,
            apiBaseUrl: yield* baseUrl,
          },
          effect,
        );
      });
    return { authorize } as PolarAccess;
  });
});

/** A distilled Polar operation: one request in, one response out. */
export type PolarOperation<I, A, E> = (
  input: I,
) => Effect.Effect<A, E, Credentials | HttpClient.HttpClient>;

/** The runtime client a binding returns for operation `Op`. */
export type BoundOperation<Op> = Op extends (
  input: infer I,
) => Effect.Effect<infer A, infer E, infer _R>
  ? (input: I) => Effect.Effect<A, E, RuntimeContext>
  : never;

/**
 * Build a binding's implementation over one distilled operation: the
 * returned client sends each request with the host's credentials.
 */
export const makeOperationBinding = <I, A, E>(tag: string, operation: PolarOperation<I, A, E>) =>
  Effect.gen(function* () {
    const access = yield* makeAccess;
    return Effect.fn(function* () {
      const { authorize } = yield* access();
      return Effect.fn(tag)(function* (input: I) {
        return yield* authorize(operation(input));
      }) as (input: I) => Effect.Effect<A, E, RuntimeContext>;
    });
  });
