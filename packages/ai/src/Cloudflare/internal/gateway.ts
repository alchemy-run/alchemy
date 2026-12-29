/**
 * A provider's own API through a Cloudflare AI Gateway.
 *
 * @internal
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { LanguageModel } from "effect/ai";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { SendRequest } from "../../internal/hosted.ts";

/** A provider's API key, or the `Config` that reads one. */
export type ApiKey = Config.Config<Redacted.Redacted<string>> | Redacted.Redacted<string>;

/** The key itself. Only one read from `Config` can fail. */
const readKey = <Key extends ApiKey | undefined>(key: ApiKey | undefined) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the error is there exactly when the key is a Config
  (key === undefined || Redacted.isRedacted(key) ? Effect.succeed(key) : key) as Effect.Effect<
    Redacted.Redacted<string> | undefined,
    Key extends Config.Config<unknown> ? Config.ConfigError : never
  >;

/**
 * The model `make` gives, whose requests go through `gateway` to `endpoint` of
 * `provider`, with `authorize`'s headers when there is a key to send.
 */
export const throughGateway = <Key extends ApiKey | undefined, E, R>(options: {
  readonly gateway: Effect.Effect<Cloudflare.AI.Gateway, E, R>;
  readonly apiKey: Key | undefined;
  readonly provider: "anthropic" | "openai";
  readonly endpoint: string;
  readonly authorize: (key: string) => Record<string, string>;
  readonly make: (send: SendRequest) => Layer.Layer<LanguageModel.LanguageModel>;
}) =>
  Effect.gen(function* () {
    // Read here, while the runtime is constructed: that is what binds the secret.
    const key = yield* readKey<Key>(options.apiKey);
    const client = yield* Cloudflare.AI.QueryGateway(yield* options.gateway);
    return Layer.unwrap(
      Effect.context<RuntimeContext>().pipe(
        Effect.map((runtime) =>
          options.make(({ body, headers }) =>
            client
              .run({
                provider: options.provider,
                endpoint: options.endpoint,
                headers: {
                  "content-type": "application/json",
                  ...headers,
                  ...(key === undefined ? {} : options.authorize(Redacted.value(key))),
                },
                query: JSON.parse(body) as unknown,
              })
              .pipe(Effect.provide(runtime)),
          ),
        ),
      ),
    );
  });
