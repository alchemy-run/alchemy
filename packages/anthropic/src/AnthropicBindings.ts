/**
 * How Anthropic bindings reach the Claude API from any host.
 *
 * The Claude API authenticates a request with an API key that belongs to
 * one workspace. A key has no scopes, and the API has no call that creates
 * one, so a binding cannot mint a narrower key for its host the way most
 * providers do. Instead, the deploying stack's own key is bound into the
 * host as a secret, and every binding on that host shares it. Inside the
 * deployed host it is read back from the host's environment, still
 * `Redacted`, so nothing reads `process.env`.
 *
 * Give the stack a key from the workspace the host should act in: that key
 * is what the host can do.
 *
 * The platform also has a keyless path, workload identity federation: a
 * host exchanges a token its own platform signs for a short-lived Claude
 * token. It is opt-in, by providing `Anthropic.federated(...)` beside the
 * bindings, because the trust it rests on (an issuer, a service account and
 * a rule) can be archived but never deleted and takes an OAuth access token
 * with the `org:admin` scope to declare, which a stack deploying with an API
 * key does not hold. So a binding never creates that trust on its own.
 *
 * Bindings that create sessions at run time tag them with the host's
 * `alchemy::stack` / `alchemy::stage` / `alchemy::id`, computed at deploy
 * and bound into the host (`bindOwnerTags`). Destroying the stack does not
 * delete them.
 */
import {
  Credentials,
  DEFAULT_ANTHROPIC_VERSION,
  DEFAULT_API_BASE_URL,
  makeFederationCredentials,
  type Config,
} from "@distilled.cloud/anthropic/Credentials";
import * as EffectConfig from "@distilled.cloud/core/config";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import { CurrentRuntimeContext, OidcTokenError, type RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import type * as ConfigValue from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { AdminCredentials } from "./Credentials.ts";
import {
  FEDERATION_AUDIENCE,
  FederatedIdentity,
  type FederatedIdentityConfig,
} from "./Federation.ts";

/** A plain value as an Output with no requirements (`asOutput` leaves them `any`). */
const output = <A>(value: A) => Output.asOutput(value) as Output.Output<A, never>;

/** The `alchemy::*` metadata on objects a host creates at run time. */
export type OwnerTags = Readonly<Record<string, string>>;

export interface AnthropicAuth {
  /** Runs a distilled call with the bound key and an HTTP client. */
  readonly authorize: <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, RuntimeContext>;
  /** Runs a distilled paginated stream with the bound key and an HTTP client. */
  readonly authorizeStream: <A, E>(
    stream: Stream.Stream<A, E, Credentials | HttpClient.HttpClient>,
  ) => Stream.Stream<A, E, RuntimeContext>;
}

/** Which of the stack's keys a binding sends, and where each comes from. */
interface BoundKey {
  /** The ambient credentials the providers layer resolved from the profile. */
  readonly ambient: Effect.Effect<Option.Option<Effect.Effect<Config>>>;
  /** The environment variable read when the providers layer is not there. */
  readonly variable: string;
  /** The name the key is bound into the host under. */
  readonly binding: string;
}

/** The deploying stack's key: the ambient profile-backed one, else the env. */
const deployCredentials = Effect.fn(function* (key: BoundKey) {
  const ambient = yield* key.ambient;
  if (Option.isSome(ambient)) return yield* ambient.value;
  const apiKey = yield* EffectConfig.Redacted(key.variable);
  const apiBaseUrl = yield* EffectConfig.String("ANTHROPIC_BASE_URL").pipe(
    EffectConfig.withDefault(DEFAULT_API_BASE_URL),
  );
  return { apiKey, apiBaseUrl, version: DEFAULT_ANTHROPIC_VERSION } satisfies Config;
});

const bindKey = Effect.fn(function* (key: BoundKey) {
  let apiKey: Output.Output<Redacted.Redacted<string>, never> = output(Redacted.make(""));
  let apiBaseUrl = DEFAULT_API_BASE_URL;
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const config = yield* deployCredentials(key).pipe(orDieCredentialsUnavailable("Anthropic"));
    apiBaseUrl = config.apiBaseUrl;
    const host = yield* Binding.Host;
    // Without a host (a script, a plan-time read) the key stays where it is.
    apiKey = output(host === undefined ? Redacted.make("") : config.apiKey);
    if (host === undefined) {
      const services = Layer.mergeAll(
        Layer.succeed(Credentials, Effect.succeed(config)),
        FetchHttpClient.layer,
      );
      return {
        authorize: (effect) => effect.pipe(Effect.provide(services)),
        authorizeStream: (stream) => stream.pipe(Stream.provide(services)),
      } satisfies AnthropicAuth;
    }
  }
  const bound = yield* Output.named(apiKey, key.binding).asEffect();
  const baseUrl = yield* Output.named(output(apiBaseUrl), "ALCHEMY_ANTHROPIC_BASE_URL").asEffect();

  const credentials = Effect.gen(function* () {
    return {
      apiKey: yield* bound,
      apiBaseUrl: (yield* baseUrl) || DEFAULT_API_BASE_URL,
      version: DEFAULT_ANTHROPIC_VERSION,
    };
  });
  const services = Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer);

  return {
    authorize: (effect) => effect.pipe(Effect.provide(services)),
    authorizeStream: (stream) => stream.pipe(Stream.provide(services)),
  } satisfies AnthropicAuth;
});

const bindStackKey = bindKey({
  ambient: Effect.serviceOption(Credentials),
  variable: "ANTHROPIC_API_KEY",
  binding: "ALCHEMY_ANTHROPIC_API_KEY",
});

/**
 * The keyless path: the host is told to issue identity tokens for one
 * audience, the rule's ids are bound into it (none of them a secret), and at
 * run time each call exchanges a token for a short-lived Claude token.
 * `undefined` when the host's platform issues no tokens in this run.
 */
const bindFederated = Effect.fn(function* (identity: FederatedIdentityConfig) {
  const audience = identity.audience ?? FEDERATION_AUDIENCE;
  const runtime = yield* CurrentRuntimeContext;
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const issued =
      runtime?.oidcAudience === undefined
        ? undefined
        : yield* runtime.oidcAudience({ name: "Anthropic", audience });
    if (issued === undefined) return undefined;
  } else if (runtime?.oidcToken === undefined) {
    return undefined;
  }
  const rule = yield* Output.named(
    Output.asOutput(identity.rule) as Output.Output<string, never>,
    "ALCHEMY_ANTHROPIC_FEDERATION_RULE",
  ).asEffect();
  const workspace = yield* Output.named(
    Output.asOutput(identity.workspace ?? "") as Output.Output<string, never>,
    "ALCHEMY_ANTHROPIC_FEDERATION_WORKSPACE",
  ).asEffect();
  const organization = yield* Output.named(
    Output.asOutput(identity.organizationId) as Output.Output<string, never>,
    "ALCHEMY_ANTHROPIC_FEDERATION_ORGANIZATION",
  ).asEffect();
  const mint = runtime?.oidcToken;

  // One token cache per host instance, built on the first call.
  let exchange:
    | Effect.Effect<Config, { readonly _tag: string; readonly message: string }>
    | undefined;
  const credentials = Effect.gen(function* () {
    if (exchange === undefined) {
      const workspaceId = yield* workspace;
      exchange = yield* makeFederationCredentials({
        identityToken:
          mint === undefined
            ? Effect.fail(
                new OidcTokenError({ message: "This host cannot issue identity tokens." }),
              )
            : mint(audience),
        federationRuleId: yield* rule,
        organizationId: yield* organization,
        ...(workspaceId === "" ? {} : { workspaceId }),
      }).pipe(Effect.provide(FetchHttpClient.layer));
    }
    return yield* exchange;
  }).pipe(
    // A host whose identity Anthropic does not accept can call nothing: the
    // refusal is a deploy's mistake, kept whole as the defect's cause.
    Effect.orDie,
  );
  const services = Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer);
  return {
    authorize: (effect) => effect.pipe(Effect.provide(services)),
    authorizeStream: (stream) => stream.pipe(Stream.provide(services)),
  } satisfies AnthropicAuth;
});

/**
 * Gives the current host what its bindings call the Claude API with, and
 * returns a runner that provides it to distilled calls. Call it in a
 * binding's construction.
 *
 * With `Anthropic.federated(...)` provided and a host whose platform issues
 * identity tokens, that is no key at all: see {@link bindFederated}.
 * Otherwise it is the stack's API key and base URL, bound as a secret, which
 * every binding on the host shares.
 */
export const bindAnthropic = Effect.gen(function* () {
  const identity = yield* Effect.serviceOption(FederatedIdentity);
  if (Option.isSome(identity)) {
    const federatedAuth = yield* bindFederated(identity.value);
    if (federatedAuth !== undefined) return federatedAuth;
  }
  return yield* bindStackKey;
});

/**
 * Binds the organization's Admin API key onto the current host, for the
 * bindings that call the Admin API. An admin key can manage every workspace
 * and member of the organization, and the API has no narrower one: bind it
 * only into a host you trust with that.
 */
export const bindAnthropicAdmin = bindKey({
  ambient: Effect.serviceOption(AdminCredentials),
  variable: "ANTHROPIC_ADMIN_API_KEY",
  binding: "ALCHEMY_ANTHROPIC_ADMIN_API_KEY",
});

const parseOwnerTags = (json: string): OwnerTags => {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return {};
  }
};

/**
 * Binds the host's `alchemy::stack` / `alchemy::stage` / `alchemy::id` into
 * it, and returns them at run time for `create` to put on what it makes.
 * Without a host (a script) there are none.
 */
export const bindOwnerTags = Effect.gen(function* () {
  let tags = "{}";
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const host = yield* Binding.Host;
    // The values `createInternalTags(host.LogicalId)` gives, read without
    // adding `Stack` / `Stage` to the binding's requirements.
    const stack = yield* Effect.serviceOption(Stack);
    const stage = yield* Effect.serviceOption(Stage);
    if (host !== undefined && Option.isSome(stack) && Option.isSome(stage)) {
      tags = JSON.stringify({
        "alchemy::stack": stack.value.name,
        "alchemy::stage": stage.value,
        "alchemy::id": host.LogicalId,
      } satisfies OwnerTags);
    }
  }
  const bound = yield* Output.named(output(tags), "ALCHEMY_ANTHROPIC_OWNER_TAGS").asEffect();
  return Effect.map(bound, parseOwnerTags);
});

/**
 * Binds a bearer token (a self-hosted environment's key) into the host
 * under `name`, and returns a runner that sends it in place of the API key.
 * `token` is read at deploy only, so it can be a `Config` the running host
 * has no value for. Without one the runner changes nothing.
 */
export const bindAuthToken = Effect.fn(function* (
  name: string,
  token: Redacted.Redacted<string> | ConfigValue.Config<Redacted.Redacted<string>> | undefined,
) {
  let value: Output.Output<Redacted.Redacted<string>, never> = output(Redacted.make(""));
  if (!globalThis.__ALCHEMY_RUNTIME__ && token !== undefined) {
    // A key the deploy was told to read and cannot is a deploy that must stop.
    const read = Effect.gen(function* () {
      if (Redacted.isRedacted(token)) return token;
      return yield* token;
    });
    value = output(yield* Effect.orDie(read));
  }
  const bound = yield* Output.named(value, name).asEffect();
  /** The ambient credentials with the token added, or `undefined` without one. */
  const withToken = Effect.gen(function* () {
    const authToken = yield* bound;
    if (Redacted.value(authToken) === "") return undefined;
    const base = yield* Effect.flatten(Credentials);
    return Effect.succeed({ ...base, authToken });
  });
  return {
    effect: <A, E>(
      effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
    ): Effect.Effect<A, E, Credentials | HttpClient.HttpClient> =>
      Effect.flatMap(withToken, (credentials) =>
        credentials === undefined
          ? effect
          : effect.pipe(Effect.provideService(Credentials, credentials)),
      ),
    stream: <A, E>(
      stream: Stream.Stream<A, E, Credentials | HttpClient.HttpClient>,
    ): Stream.Stream<A, E, Credentials | HttpClient.HttpClient> =>
      Stream.unwrap(
        Effect.map(withToken, (credentials) =>
          credentials === undefined
            ? stream
            : stream.pipe(Stream.provideService(Credentials, credentials)),
        ),
      ),
  };
});
