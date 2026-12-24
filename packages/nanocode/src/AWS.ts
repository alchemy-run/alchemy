import type { List } from "@alchemy.run/ai/Middleware";
import type { ModelClass } from "@alchemy.run/ai/Model";
import { AnthropicMessages } from "@alchemy.run/aws/Bedrock/AnthropicMessages";
import type { Input } from "alchemy/Input";
import type { ConfigError } from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { IdentityEgress } from "./Egress.ts";
import { serveEgress } from "./internal/identityEgress.ts";
import { nativeModel, type NativeOptions } from "./Native.ts";

/**
 * Send a Claude model's requests to Amazon Bedrock as the host's AWS
 * identity: each one is signed with SigV4 by `AWS.Bedrock.AnthropicMessages`,
 * which also grants the host the bound models. No Bedrock API key exists. A
 * Lambda or ECS task signs as its role; a Cloudflare Worker, a Cloud Run
 * service or a Fly Machine assumes a role that trusts its platform's signed
 * token; a script signs as whoever runs it.
 *
 * Requests go to the region of the stack's AWS environment. Provide
 * `AWS.Bedrock.AnthropicMessagesHttp`.
 *
 * ```ts
 * const egress = yield* NanocodeAWS.bedrock("us.anthropic.claude-sonnet-5-5");
 * nativeModel(Claude, { provider: "claude", model: "us.anthropic.claude-sonnet-5-5", egress });
 * ```
 */
export const bedrock = (
  model: Input<string>,
  ...additionalModels: Input<string>[]
): Effect.Effect<IdentityEgress, ConfigError, AnthropicMessages> =>
  Effect.map(AnthropicMessages(model, ...additionalModels), (messages) => ({
    type: "bedrock",
    messages,
  }));

type ModelSettings = Omit<
  Extract<NativeOptions, { egress: IdentityEgress }>,
  "egress" | "provider"
>;

/**
 * Back an `AI.Model` with a Claude model on Bedrock, authorized by the
 * host's AWS identity (see {@link bedrock}). Provide
 * `AWS.Bedrock.AnthropicMessagesHttp`.
 *
 * ### Choosing a model
 * **Example:** Claude on Bedrock
 * ```ts
 * const ClaudeLive = NanocodeAWS.bedrockModel(Claude, {
 *   model: "us.anthropic.claude-sonnet-5-5",
 * }).pipe(Layer.provide(AWS.Bedrock.AnthropicMessagesHttp));
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/aws
 */
export const bedrockModel = <Self, Name extends string, Ms extends List>(
  tag: ModelClass<Self, Name, Ms>,
  options: ModelSettings,
) =>
  bedrock(options.model).pipe(
    Effect.map((egress) => nativeModel(tag, { ...options, provider: "claude", egress })),
    Layer.unwrap,
  );

/**
 * The implementation of a private Worker that a Nanocode `Agent` uses as its
 * `service` egress: it sends the runner's model requests to Bedrock as its
 * own AWS identity (see {@link bedrock}). On Cloudflare that is a role
 * trusting this one Worker's OIDC tokens, so no key reaches the runner.
 * Export the Worker from its own module, and add `AWS.providers()` to the
 * stack: the role is created with it.
 *
 * ```ts
 * // egress.ts
 * export default Cloudflare.Worker(
 *   "ModelEgress",
 *   { main: import.meta.url, workersDev: false },
 *   NanocodeAWS.bedrockEgress("us.anthropic.claude-sonnet-5-5").pipe(
 *     Effect.provide(AWS.Bedrock.AnthropicMessagesHttp),
 *   ),
 * );
 *
 * // stack
 * yield* Agent("Assistant", { token, provider: "claude", model, egress: { type: "service", worker } });
 * ```
 */
export const bedrockEgress = (model: Input<string>, ...additionalModels: Input<string>[]) =>
  Effect.map(AnthropicMessages(model, ...additionalModels), (messages) => ({
    fetch: serveEgress("bedrock", messages),
  }));
