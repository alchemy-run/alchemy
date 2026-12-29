/**
 * `AI.Model` Layers on OpenAI's models through a Cloudflare AI Gateway.
 *
 * @module
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { loadOpenAI } from "../internal/loadProvider.ts";
import type { OpenAIParameters } from "../internal/openai.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessOptions } from "../Model.ts";
import { type ApiKey, throughGateway } from "./internal/gateway.ts";

/** An OpenAI API key, or the `Config` that reads one. */
export type OpenAIApiKey = ApiKey;

/** Which of OpenAI's models answers, through which gateway, and with what parameters. */
export interface OpenAIModelOptions<
  E = never,
  R = never,
  Key extends OpenAIApiKey | undefined = OpenAIApiKey | undefined,
> extends HarnessOptions {
  /** The model's id at OpenAI, e.g. `"gpt-6-luna"`. */
  readonly model: string;
  /**
   * The AI Gateway each request goes through, which logs, caches and
   * rate-limits it on its way to OpenAI.
   */
  readonly gateway: Effect.Effect<Cloudflare.AI.Gateway, E, R>;
  /**
   * An OpenAI API key to send with each request, ahead of any the gateway
   * has. A `Config` is read where the Layer is built, in the runtime's
   * Construction phase, so the deploy binds it as a secret.
   *
   * @default the gateway's stored key, or else Cloudflare's Unified Billing
   */
  readonly apiKey?: Key;
  /**
   * Request parameters every call is made with, the same as `AIOpenAI.Model`
   * takes: `reasoning`, `max_output_tokens`, and the rest of OpenAI's. What
   * you set here wins over what the harness asks for.
   */
  readonly parameters?: OpenAIParameters;
}

/**
 * Back a model with one of OpenAI's, through a Cloudflare AI Gateway. It
 * takes the parameters of OpenAI's own API: what works on
 * `AIOpenAI.Model` works here.
 *
 * Without `apiKey` the Worker holds no key. The gateway pays with the
 * OpenAI key stored on it (`Cloudflare.AI.ProviderKey`), or with the
 * account's Unified Billing credits when it has none.
 *
 * **Example:** An OpenAI model through a gateway
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 *
 * export const Gateway = Cloudflare.AI.Gateway("Gateway", { collectLogs: true });
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AICloudflare.OpenAIModel(Fast, {
 *   model: "gpt-6-luna",
 *   gateway: Gateway,
 * });
 * ```
 *
 * **Example:** With a key the Worker holds, and parameters
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Config from "effect/Config";
 *
 * export const Gateway = Cloudflare.AI.Gateway("Gateway", { collectLogs: true });
 *
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = AICloudflare.OpenAIModel(Fast, {
 *   model: "gpt-6-luna",
 *   gateway: Gateway,
 *   apiKey: Config.Redacted("OPENAI_API_KEY"),
 *   parameters: { reasoning: { effort: "low" } },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/cloudflare
 * @peer @effect/ai-openai
 */
export const OpenAIModel = <
  Self,
  E = never,
  R = never,
  const Ms extends List = List,
  Key extends OpenAIApiKey | undefined = undefined,
>(
  model: ModelClass<Self, string, Ms>,
  { model: id, gateway, apiKey, parameters, ...harness }: OpenAIModelOptions<E, R, Key>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { hostedLanguageModel } = yield* loadOpenAI("AICloudflare.OpenAIModel");
      const gpt = yield* throughGateway<Key, E, R>({
        gateway,
        apiKey,
        provider: "openai",
        endpoint: "responses",
        authorize: (key) => ({ authorization: `Bearer ${key}` }),
        make: (send) => hostedLanguageModel(id, parameters, send),
      });
      return model.layer(gpt, harness);
    }),
  ).pipe(Layer.provide(Cloudflare.AI.QueryGatewayBinding));
