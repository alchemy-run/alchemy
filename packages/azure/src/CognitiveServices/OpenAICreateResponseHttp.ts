import { Credentials } from "@distilled.cloud/azure";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import { messageOf } from "alchemy/Util/error";
import { reveal } from "alchemy/Util/Redaction";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as AzureBindings from "../AzureBindings.ts";
import { GrantOpenAIRoles, OpenAIRole } from "./OpenAIBindingHttp.ts";
import {
  OpenAICreateResponse,
  OpenAICreateResponseError,
  type OpenAICreateResponseRequest,
  type OpenAIResponseAccount,
  type OpenAIResponseDeployment,
} from "./OpenAICreateResponse.ts";

const TAG = "Azure.CognitiveServices.OpenAICreateResponse";

/** The Entra ID scope of the Azure AI data planes. */
const SCOPE = "https://cognitiveservices.azure.com/.default";

/** Headers the binding sets itself, or that would let a caller's credential reach Azure. */
const dropped = (name: string) =>
  ["authorization", "api-key", "x-api-key", "host", "content-length", "connection"].includes(name);

/** A `Config` in what the binding was given is read while the host is built, which binds it. */
const configured = <A>(value: A): Effect.Effect<A, Config.ConfigError> =>
  Config.isConfig(value) ? (value as Config.Config<A>) : Effect.succeed(value);

/** A name as the binding was given it: a resource attribute read at runtime, or a plain value. */
const named = <A>(given: A) => Effect.flatMap(configured(given), accessor);
const accessor = <A>(value: A): Effect.Effect<Effect.Effect<A>> => {
  if (!Output.isOutput(value)) return Effect.succeed(Effect.succeed(value));
  if (Output.isAnonymousBinding(value))
    return Effect.die(
      new Error(
        "Azure OpenAI: name a computed subdomain or deployment with Output.named, so the host can tell it from others",
      ),
    );
  // Bound onto the host at deploy and read from its environment at runtime.
  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- `isOutput` narrows to an Output of any requirements; the host's RuntimeContext satisfies them
  return value.asEffect() as Effect.Effect<Effect.Effect<A>>;
};

const failed =
  (reason: OpenAICreateResponseError["reason"]) =>
  (cause: unknown): OpenAICreateResponseError =>
    new OpenAICreateResponseError({
      reason,
      message: messageOf(cause),
      cause,
    });

/**
 * Implementation of {@link OpenAICreateResponse} over the account's
 * `/openai/v1/responses` endpoint. It has no SDK operation: a raw
 * passthrough has to return error statuses and their bodies as they are,
 * and an SDK operation decodes them into errors. Assigns the custom
 * `AzureOpenAIResponseRole` on the account.
 *
 * @layer
 * @provides Azure.CognitiveServices.OpenAICreateResponse
 */
export const OpenAICreateResponseHttp = Layer.effect(
  OpenAICreateResponse,
  Effect.gen(function* () {
    const grant = yield* GrantOpenAIRoles;
    const services = yield* AzureBindings.withCredentials(
      Effect.context<Credentials | HttpClient.HttpClient>(),
    );
    return Effect.fn(function* (
      account: OpenAIResponseAccount,
      deployment: OpenAIResponseDeployment,
    ) {
      // Without a host there is nothing to grant: the caller's own identity is used.
      if (!globalThis.__ALCHEMY_RUNTIME__ && (yield* Binding.Host) !== undefined) {
        // By its ID alone: the logical IDs of two accounts can differ in punctuation only,
        // which the name of a role assignment drops.
        const accountId = yield* configured(account.accountId);
        yield* grant(TAG, { accountId }, [OpenAIRole.Response]);
      }
      const Subdomain = yield* named(account.customSubDomainName);
      const Deployment = yield* named(deployment.deploymentName);
      return Effect.fn(TAG)(function* (request: OpenAICreateResponseRequest) {
        // Read per call, and refuse rather than fall back: a request for a
        // deployment must never reach another host or model.
        const subdomain = yield* Subdomain;
        const model = yield* Deployment;
        if (!subdomain || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(subdomain))
          return yield* new OpenAICreateResponseError({
            reason: "configuration",
            message: "Azure OpenAI requires an account with a custom subdomain",
          });
        if (typeof model !== "string" || !model.trim())
          return yield* new OpenAICreateResponseError({
            reason: "configuration",
            message: "Azure OpenAI requires a deployment name",
          });

        const body = yield* Effect.try({
          try: () => {
            const payload: unknown = JSON.parse(
              typeof request.body === "string"
                ? request.body
                : new TextDecoder().decode(request.body),
            );
            if (typeof payload !== "object" || payload === null || Array.isArray(payload))
              throw new Error("The Responses request body must be a JSON object");
            return new TextEncoder().encode(JSON.stringify({ ...payload, model }));
          },
          catch: failed("request"),
        });

        const { token, client } = yield* Effect.gen(function* () {
          const credentials = yield* yield* Credentials;
          const token = yield* credentials.token(SCOPE);
          const client = yield* HttpClient.HttpClient;
          return { token, client };
        }).pipe(Effect.provideContext(services), Effect.mapError(failed("credentials")));

        const headers: Record<string, string> = { "content-type": "application/json" };
        for (const [name, value] of Object.entries(request.headers ?? {})) {
          const lower = name.toLowerCase();
          if (!dropped(lower)) headers[lower] = value;
        }
        headers.authorization = `Bearer ${reveal(token)}`;

        return yield* client
          .execute(
            HttpClientRequest.post(
              `https://${subdomain.toLowerCase()}.openai.azure.com/openai/v1/${request.path ?? "responses"}`,
            ).pipe(
              HttpClientRequest.bodyUint8Array(body, headers["content-type"]),
              HttpClientRequest.setHeaders(headers),
            ),
          )
          .pipe(Effect.mapError(failed("transport")));
      });
    });
  }),
);
