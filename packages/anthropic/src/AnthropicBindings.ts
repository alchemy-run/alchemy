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
 * Bindings that create sessions at run time tag them with the host's
 * `alchemy::stack` / `alchemy::stage` / `alchemy::id`, computed at deploy
 * and bound into the host (`bindOwnerTags`). Destroying the stack does not
 * delete them.
 */
import {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_ANTHROPIC_VERSION,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/anthropic/Credentials";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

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

/** The deploying stack's credentials: the ambient profile-backed ones, else the env. */
const deployCredentials = Effect.gen(function* () {
  const ambient = yield* Effect.serviceOption(Credentials);
  if (Option.isSome(ambient)) return yield* ambient.value;
  const fromEnv = yield* Credentials.pipe(Effect.provide(CredentialsFromEnv));
  return yield* fromEnv;
});

/**
 * Binds the stack's API key and base URL onto the current host, and returns
 * a runner that provides them to distilled calls. Call it in a binding's
 * construction; every binding on a host shares the one key.
 */
export const bindAnthropic = Effect.gen(function* () {
  let apiKey: Output.Output<Redacted.Redacted<string>, never> = output(Redacted.make(""));
  let apiBaseUrl = DEFAULT_API_BASE_URL;
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const config = yield* deployCredentials.pipe(orDieCredentialsUnavailable("Anthropic"));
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
  const key = yield* Output.named(apiKey, "ALCHEMY_ANTHROPIC_API_KEY").asEffect();
  const baseUrl = yield* Output.named(output(apiBaseUrl), "ALCHEMY_ANTHROPIC_BASE_URL").asEffect();

  const credentials = Effect.gen(function* () {
    return {
      apiKey: yield* key,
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
  token: Redacted.Redacted<string> | Config.Config<Redacted.Redacted<string>> | undefined,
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
