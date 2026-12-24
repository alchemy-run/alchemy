import type { List } from "@alchemy.run/ai/Middleware";
import type { ModelClass } from "@alchemy.run/ai/Model";
import {
  OpenAICreateResponse,
  type OpenAIResponseAccount,
  type OpenAIResponseDeployment,
} from "@alchemy.run/azure/CognitiveServices/OpenAICreateResponse";
import type { Input } from "alchemy/Input";
import type { ConfigError } from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { IdentityEgress } from "./Egress.ts";
import { serveEgress } from "./internal/identityEgress.ts";
import { nativeModel, type NativeOptions } from "./Native.ts";

/**
 * Send a model's requests to the Responses API of an Azure OpenAI deployment
 * as the host's Entra ID identity: each one carries a token that
 * `Azure.CognitiveServices.OpenAICreateResponse` gets, and that binding also
 * assigns the host a role on the account. The account's key is never read.
 * An Azure host uses its managed identity; a Cloudflare Worker, a Lambda or
 * a Cloud Run service federates its platform's signed token to an Entra
 * application; a script calls as whoever runs it.
 *
 * `account` and `deployment` are an `Azure.CognitiveServices.Account` and
 * `Deployment`, or the ARM ID, custom subdomain and deployment name of ones
 * the stack does not manage. A request for an account without a custom
 * subdomain, or with an empty deployment name, fails: it is never sent
 * anywhere else. Provide `Azure.CognitiveServices.OpenAICreateResponseHttp`.
 *
 * ```ts
 * const egress = yield* NanocodeAzure.azure(account, deployment);
 * nativeModel(Gpt, { provider: "codex", model: "gpt-5.4-mini", egress });
 * ```
 */
export const azure = (
  account: Input<OpenAIResponseAccount>,
  deployment: Input<OpenAIResponseDeployment>,
): Effect.Effect<IdentityEgress, ConfigError, OpenAICreateResponse> =>
  Effect.map(OpenAICreateResponse(account, deployment), (responses) => ({
    type: "azure",
    responses,
  }));

type ModelSettings = Omit<Extract<NativeOptions, { egress: IdentityEgress }>, "egress"> & {
  readonly account: Input<OpenAIResponseAccount>;
  readonly deployment: Input<OpenAIResponseDeployment>;
};

/**
 * Back an `AI.Model` with an Azure OpenAI deployment, authorized by the
 * host's Entra ID identity (see {@link azure}). Provide
 * `Azure.CognitiveServices.OpenAICreateResponseHttp`.
 *
 * ### Choosing a model
 * **Example:** An Azure OpenAI deployment
 * ```ts
 * const GptLive = NanocodeAzure.azureModel(Gpt, {
 *   provider: "codex",
 *   model: "gpt-5.4-mini",
 *   account,
 *   deployment,
 * }).pipe(Layer.provide(Azure.CognitiveServices.OpenAICreateResponseHttp));
 * ```
 *
 * @layer
 * @provides AI.Model
 * @peer @alchemy.run/azure
 */
export const azureModel = <Self, Name extends string, Ms extends List>(
  tag: ModelClass<Self, Name, Ms>,
  { account, deployment, ...options }: ModelSettings,
) =>
  azure(account, deployment).pipe(
    Effect.map((egress) => nativeModel(tag, { ...options, egress })),
    Layer.unwrap,
  );

/**
 * The implementation of a private Worker that a Nanocode `Agent` uses as its
 * `service` egress: it sends the runner's model requests to the deployment
 * as its own Entra ID identity (see {@link azure}). On Cloudflare that is an
 * Entra application trusting this one Worker's OIDC tokens, so no key
 * reaches the runner. Export the Worker from its own module, and add
 * `Azure.providers()` to the stack: the application is created with it.
 *
 * ```ts
 * // egress.ts
 * export default Cloudflare.Worker(
 *   "ModelEgress",
 *   { main: import.meta.url, workersDev: false },
 *   NanocodeAzure.azureEgress(Account, Deployment).pipe(
 *     Effect.provide(Azure.CognitiveServices.OpenAICreateResponseHttp),
 *   ),
 * );
 *
 * // stack
 * yield* Agent("Assistant", { token, provider: "codex", model, egress: { type: "service", worker } });
 * ```
 */
export const azureEgress = (
  account: Input<OpenAIResponseAccount>,
  deployment: Input<OpenAIResponseDeployment>,
) =>
  Effect.map(OpenAICreateResponse(account, deployment), (responses) => ({
    fetch: serveEgress("azure", responses),
  }));
