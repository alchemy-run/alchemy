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
  validateCredentials,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/braintrust/Credentials";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Binding from "alchemy/Binding";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { ServiceToken } from "./ServiceToken.ts";

const output = <A>(value: A) => Output.asOutput(value) as Output.Output<A, never>;

export interface BraintrustAuth {
  /** Runs a distilled Braintrust operation with the bound credentials and HTTP client. */
  readonly authorize: <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, RuntimeContext>;
}

type RuntimeAuth =
  | {
      readonly serviceAccountId: string;
      readonly orgName?: string;
      readonly expiresInSeconds?: number;
      readonly apiKey?: never;
      readonly apiBaseUrl?: never;
    }
  | {
      readonly apiKey: Redacted.Redacted<string>;
      readonly apiBaseUrl?: string;
      readonly serviceAccountId?: never;
    };

class HostCredentials extends Context.Service<HostCredentials, RuntimeAuth>()(
  "Braintrust/HostCredentials",
) {}

/**
 * Supply one credential policy to all bindings on a host. A service account
 * must already have the required project permissions. Its token is created
 * and deleted with the host. A supplied key remains externally managed.
 */
export const runtimeCredentials = (config: RuntimeAuth) => Layer.succeed(HostCredentials, config);

/**
 * Never send the deploy credential to the host. Without an explicit policy,
 * require a separate BRAINTRUST_RUNTIME_API_KEY at deployment. Braintrust
 * scopes permissions on the service account, not the individual token.
 */
export const bindBraintrust = Effect.gen(function* () {
  let apiKey: Output.Output<Redacted.Redacted<string>, never> = output(Redacted.make(""));
  let apiBaseUrl = DEFAULT_API_BASE_URL;

  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const policy = yield* Effect.serviceOption(HostCredentials);
    const config: RuntimeAuth = Option.isSome(policy)
      ? policy.value
      : {
          apiKey: yield* Config.Redacted("BRAINTRUST_RUNTIME_API_KEY").pipe(
            orDieCredentialsUnavailable("Braintrust"),
          ),
        };
    const deployment = yield* Effect.serviceOption(Credentials);
    apiBaseUrl =
      config.apiBaseUrl ??
      (Option.isSome(deployment)
        ? (yield* deployment.value).apiBaseUrl
        : yield* Config.String("BRAINTRUST_API_URL").pipe(
            Config.withDefault(DEFAULT_API_BASE_URL),
            orDieCredentialsUnavailable("Braintrust"),
          ));
    if (config.apiKey !== undefined) {
      const validated = yield* validateCredentials({ apiKey: config.apiKey, apiBaseUrl }).pipe(
        orDieCredentialsUnavailable("Braintrust"),
      );
      apiKey = output(validated.apiKey);
      apiBaseUrl = validated.apiBaseUrl;
    } else {
      const host = yield* Binding.Host;
      if (!host || !config.serviceAccountId.trim()) {
        return yield* Effect.die(
          new Error("Braintrust managed credentials require a host and a service account ID"),
        );
      }
      const makeToken = yield* ServiceToken;
      const token = yield* Namespace.push(
        host.LogicalId,
        makeToken("BraintrustHostToken", {
          name: host.LogicalId,
          service_account_id: config.serviceAccountId,
          org_name: config.orgName,
          expires_in_seconds: config.expiresInSeconds,
        }),
      );
      apiKey = token.key as Output.Output<Redacted.Redacted<string>, never>;
    }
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
