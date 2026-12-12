/**
 * How Braintrust bindings reach the Braintrust API from any host.
 *
 * Braintrust authenticates with a bearer credential and has no workload identity
 * federation, so `bindBraintrust`
 * captures the resolved API key (still `Redacted`) and API base URL as named
 * runtime outputs on the host (`BRAINTRUST_API_KEY`, `BRAINTRUST_API_URL`).
 * Inside the deployed host they are read back from `RuntimeContext` and wired
 * into `@distilled.cloud/braintrust/Credentials`, so nothing reads
 * `process.env` at runtime.
 */
import {
  Credentials,
  CredentialsFromEnv,
  validateCredentials,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/braintrust/Credentials";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

const output = <A>(value: A) => Output.asOutput(value) as Output.Output<A, never>;

export interface BraintrustAuth {
  /** Runs a distilled Braintrust operation with the bound credentials and HTTP client. */
  readonly authorize: <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, RuntimeContext>;
}

const deployCredentials = Effect.gen(function* () {
  const ambient = yield* Effect.serviceOption(Credentials);
  const resolve = Option.isSome(ambient)
    ? ambient.value
    : yield* Credentials.pipe(Effect.provide(CredentialsFromEnv));
  return yield* resolve.pipe(Effect.flatMap(validateCredentials));
});

/**
 * Binds Braintrust credentials (`BRAINTRUST_API_KEY` and `BRAINTRUST_API_URL`)
 * onto the current host at deploy time and returns an `authorize` helper that
 * provides `@distilled.cloud/braintrust/Credentials` + `FetchHttpClient` at
 * runtime. By default the host receives the deploy key's full privileges.
 * A binding limits the client API only. Provide a separate scoped service
 * account key via `fromApiKey` around host initialization for least privilege.
 * The deployment key may lack permission to mint tokens, and a new token
 * for the same account would inherit that account's permissions.
 */
export const bindBraintrust = Effect.gen(function* () {
  let apiKey: Output.Output<Redacted.Redacted<string>, never> = output(Redacted.make(""));
  let apiBaseUrl = DEFAULT_API_BASE_URL;

  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const config = yield* deployCredentials.pipe(orDieCredentialsUnavailable("Braintrust"));
    apiKey = output(config.apiKey);
    apiBaseUrl = config.apiBaseUrl;
  }

  const boundKey = yield* Output.named(apiKey, "BRAINTRUST_API_KEY").asEffect();
  const boundBaseUrl = yield* Output.named(output(apiBaseUrl), "BRAINTRUST_API_URL").asEffect();

  const credentials = Effect.gen(function* () {
    const resolvedBaseUrl = yield* boundBaseUrl;
    const rawKey = yield* boundKey;
    return yield* validateCredentials({
      apiKey: Redacted.isRedacted(rawKey) ? rawKey : Redacted.make(rawKey ?? ""),
      apiBaseUrl: resolvedBaseUrl || DEFAULT_API_BASE_URL,
    }).pipe(Effect.orDie);
  });

  const services = Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer);

  return {
    authorize: (effect) => effect.pipe(Effect.provide(services)),
  } satisfies BraintrustAuth;
});
