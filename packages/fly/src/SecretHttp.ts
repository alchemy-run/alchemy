import {
  Credentials,
  CredentialsFromEnv,
  credentials,
  GatewayTimeout,
  MachineIdentity,
} from "@distilled.cloud/fly-io";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { App } from "./App.ts";
import { bindFlyApiToken } from "./Credentials.ts";
import type { Secret } from "./Secret.ts";

/**
 * Shared scaffolding for the HTTP-backed Fly Secret bindings.
 *
 * Fly has no native Worker-style binding. This layer captures the ambient
 * org token during stack-eval (so Actions work in-process) and `yield*`s
 * it plus `appName` / secret `name` so RuntimeContext.set runs. Platform
 * copies those Outputs into host env; runtime `yield*` gets them back.
 * {@link CredentialsFromEnv} still reads `FLY_API_TOKEN` after that copy.
 *
 * NOT exported from `index.ts`.
 */
export const makeHttpSecretBinding = <Target extends Secret, Client>(options: {
  makeClient: (
    auth: SecretAuth,
    appName: Effect.Effect<string>,
    secretName: Effect.Effect<string>,
  ) => Client;
}) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<Credentials | HttpClient.HttpClient>();
    const auth = makeSecretAuth(context);

    return Effect.fn(function* (resource: Target) {
      yield* bindFlyApiToken().pipe(Effect.provideContext(context));
      const appName = yield* resource.appName;
      const secretName = yield* resource.name;
      return options.makeClient(auth, appName, secretName);
    });
  });

/**
 * Same scaffolding as {@link makeHttpSecretBinding}, but the target is
 * an {@link App} (no secret name). Used by ListSecrets.
 */
export const makeHttpAppBinding = <Client>(options: {
  makeClient: (auth: SecretAuth, appName: Effect.Effect<string>) => Client;
}) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<Credentials | HttpClient.HttpClient>();

    return Effect.fn(function* (app: App) {
      yield* bindFlyApiToken().pipe(Effect.provideContext(context));
      const appName = yield* app.appName;
      return options.makeClient(makeSecretAuth(context), appName);
    });
  });

/**
 * Injectable auth for the Secret HTTP client builders. Supplies an
 * `authorize` that provides `Credentials` + `HttpClient` to a raw SDK op.
 */
export interface SecretAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | GatewayTimeout, RuntimeContext>;
}

const requestTimeout = <A, E, R>(
  eff: Effect.Effect<A, E, R>,
  label: string,
  duration: Duration.Input = "8 seconds",
): Effect.Effect<A, E | GatewayTimeout, R> =>
  eff.pipe(
    Effect.timeoutOrElse({
      duration,
      orElse: () =>
        Effect.fail(
          new GatewayTimeout({
            message: `${label} timed out after ${Duration.format(Duration.fromInputUnsafe(duration))}`,
          }),
        ),
    }),
  );

/** Build auth that uses ambient stack creds, or env creds inside a host. */
export const makeSecretAuth = (
  ambient: Context.Context<Credentials | HttpClient.HttpClient>,
  label = "Fly Secrets request",
  duration: Duration.Input = "8 seconds",
): SecretAuth => ({
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ): Effect.Effect<A, E | GatewayTimeout, RuntimeContext> => {
    if (globalThis.__ALCHEMY_RUNTIME__) {
      // Without `FLY_API_TOKEN` the env layer fails when it is built; `authorize`
      // adds no config error, so that dies (matching SpriteHttp.ts).
      return requestTimeout(
        eff.pipe(
          Effect.provide(Layer.mergeAll(Layer.orDie(CredentialsFromEnv), FetchHttpClient.layer)),
        ),
        label,
        duration,
      );
    }
    return eff.pipe(Effect.provideContext(ambient));
  },
});

const FLY_MACHINE_API_SOCKET = "/.fly/api";

/** Distilled machines client over `/.fly/api`. URL host is unused. */
const flyMachineApiHttp: Layer.Layer<HttpClient.HttpClient> =
  NodeHttpClient.layerNodeHttpNoAgent.pipe(
    Layer.provide(
      NodeHttpClient.layerAgentOptions({
        socketPath: FLY_MACHINE_API_SOCKET,
        keepAlive: false,
      }),
    ),
  );

/**
 * PetSem encrypt/sign/decrypt/verify from a Machine. Org API tokens are
 * Forbidden; the machine identity is the unix socket at `/.fly/api`.
 * {@link MachineIdentity} is the protocol signal (no Authorization,
 * Connection: close). GetSecret in the same process keeps Bearer.
 */
export const makeKmsAuth = (ambient: Context.Context<HttpClient.HttpClient>): SecretAuth => ({
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ): Effect.Effect<A, E | GatewayTimeout, RuntimeContext> => {
    if (globalThis.__ALCHEMY_RUNTIME__) {
      return requestTimeout(
        Effect.scoped(
          eff.pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(MachineIdentity, true),
                flyMachineApiHttp,
                credentials({
                  apiKey: Redacted.make("unused"),
                  apiBaseUrl: "http://localhost/v1",
                }).pipe(Layer.orDie),
              ),
            ),
          ),
        ),
        "Fly KMS request",
      );
    }
    const creds = Context.getOption(ambient, Credentials);
    if (Option.isSome(creds)) {
      return eff.pipe(Effect.provideContext(Context.add(ambient, Credentials, creds.value)));
    }
    return eff.pipe(
      Effect.provide(
        Layer.mergeAll(Layer.orDie(CredentialsFromEnv), Layer.succeedContext(ambient)),
      ),
    );
  },
});
