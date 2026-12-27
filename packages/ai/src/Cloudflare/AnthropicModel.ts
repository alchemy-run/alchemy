/**
 * `AI.Model` Layers on Claude through a Cloudflare AI Gateway.
 *
 * @module
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { AnthropicParameters } from "../internal/anthropic.ts";
import { loadAnthropic } from "../internal/loadAnthropic.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";

/** An Anthropic API key, or the `Config` that reads one. */
export type AnthropicApiKey = Config.Config<Redacted.Redacted<string>> | Redacted.Redacted<string>;

/** Which Claude answers, through which gateway, and with what parameters. */
export interface AnthropicModelOptions<
  E = never,
  R = never,
  Key extends AnthropicApiKey | undefined = AnthropicApiKey | undefined,
> extends HarnessOptions {
  /** The model's id at Anthropic, e.g. `"claude-opus-5-5"`. */
  readonly model: string;
  /**
   * The AI Gateway each request goes through, which logs, caches and
   * rate-limits it on its way to Anthropic.
   */
  readonly gateway: Effect.Effect<Cloudflare.AI.Gateway, E, R>;
  /**
   * An Anthropic API key to send with each request, ahead of any the gateway
   * has. A `Config` is read where the Layer is built, in the runtime's
   * Construction phase, so the deploy binds it as a secret.
   *
   * @default the gateway's stored key, or else Cloudflare's Unified Billing
   */
  readonly apiKey?: Key;
  /**
   * Request parameters every call is made with, the same as
   * `AIAnthropic.Model` takes: `max_tokens`, `output_config`, and the rest of
   * Anthropic's. `cache_control` also decides how long what the harness
   * caches lives, and `null` turns its caching off. What you set here wins
   * over what the harness asks for.
   */
  readonly parameters?: AnthropicParameters;
}

/** The key itself. Only one read from `Config` can fail. */
const readKey = <Key extends AnthropicApiKey | undefined>(key: AnthropicApiKey | undefined) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the error is there exactly when the key is a Config
  (key === undefined || Redacted.isRedacted(key) ? Effect.succeed(key) : key) as Effect.Effect<
    Redacted.Redacted<string> | undefined,
    Key extends Config.Config<unknown> ? Config.ConfigError : never
  >;

/**
 * Back a model with one of Anthropic's, through a Cloudflare AI Gateway. It
 * takes the parameters of Anthropic's own API: what works on
 * `AIAnthropic.Model` works here.
 *
 * Without `apiKey` the Worker holds no key. The gateway pays with the
 * Anthropic key stored on it (`Cloudflare.AI.ProviderKey`), or with the
 * account's Unified Billing credits when it has none.
 *
 * Pi and OpenCode cache their prompts at Anthropic by themselves, for five
 * minutes after each use. `cache_control` in `parameters` changes that.
 *
 * **Example:** Claude through a gateway
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 *
 * export const Gateway = Cloudflare.AI.Gateway("Gateway", { collectLogs: true });
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AICloudflare.AnthropicModel(Smart, {
 *   model: "claude-opus-5-5",
 *   gateway: Gateway,
 * });
 * ```
 *
 * **Example:** With a key the Worker holds, and an hour's caching
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Config from "effect/Config";
 *
 * export const Gateway = Cloudflare.AI.Gateway("Gateway", { collectLogs: true });
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AICloudflare.AnthropicModel(Smart, {
 *   model: "claude-opus-5-5",
 *   gateway: Gateway,
 *   apiKey: Config.Redacted("ANTHROPIC_API_KEY"),
 *   parameters: { cache_control: { type: "ephemeral", ttl: "1h" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/cloudflare
 * @peer @effect/ai-anthropic
 */
export const AnthropicModel = <
  Self,
  E = never,
  R = never,
  const Ms extends List = List,
  Key extends AnthropicApiKey | undefined = undefined,
>(
  model: ModelClass<Self, string, Ms>,
  { model: id, gateway, apiKey, parameters, ...harness }: AnthropicModelOptions<E, R, Key>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadAnthropic("AICloudflare.AnthropicModel");
      // Read here, while the runtime is constructed: that is what binds the secret.
      const key = yield* readKey<Key>(apiKey);
      const client = yield* Cloudflare.AI.QueryGateway(yield* gateway);
      const claude = Layer.unwrap(
        Effect.context<RuntimeContext>().pipe(
          Effect.map((runtime) =>
            hostedLanguageModel(id, parameters, ({ body, headers }) =>
              client
                .run({
                  provider: "anthropic",
                  endpoint: "v1/messages",
                  headers: {
                    "content-type": "application/json",
                    ...headers,
                    ...(key === undefined ? {} : { "x-api-key": Redacted.value(key) }),
                  },
                  query: JSON.parse(body) as unknown,
                })
                .pipe(Effect.provide(runtime)),
            ),
          ),
        ),
      );
      return model.layer(claude, harness);
    }),
  ).pipe(Layer.provide(Cloudflare.AI.QueryGatewayBinding));
