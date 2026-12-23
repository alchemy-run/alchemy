import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as Region from "@distilled.cloud/aws/Region";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import { messageOf } from "alchemy/Util/error";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as AWSBindings from "../AWSBindings.ts";
import { AWSEnvironment } from "../Environment.ts";
import { dnsSuffixOf } from "../Partition.ts";
import {
  AnthropicMessages,
  AnthropicMessagesError,
  type AnthropicMessagesRequest,
} from "./AnthropicMessages.ts";
import { bedrockModelArns } from "./ModelArns.ts";

/** Headers the binding sets itself, or that would let a caller's credential reach Bedrock. */
const dropped = (name: string) =>
  ["authorization", "x-api-key", "host", "content-length", "connection"].includes(name) ||
  name.startsWith("x-amz-");

const failed =
  (reason: AnthropicMessagesError["reason"]) =>
  (cause: unknown): AnthropicMessagesError =>
    new AnthropicMessagesError({
      reason,
      message: messageOf(cause),
      cause,
    });

/**
 * Implementation of {@link AnthropicMessages} over Bedrock's
 * `/anthropic/v1/messages` endpoint, which has no SDK operation: a raw
 * passthrough has to return error statuses and their bodies as they are,
 * and an SDK operation decodes them into errors. Each request is signed
 * with SigV4 (service `bedrock`) using the host's credentials.
 *
 * @layer
 * @provides AWS.Bedrock.AnthropicMessages
 */
export const AnthropicMessagesHttp = Layer.effect(
  AnthropicMessages,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const services = yield* AWSBindings.withCredentials(
      Effect.context<Credentials.Credentials | Region.Region | HttpClient.HttpClient>(),
    );

    return Effect.fn(function* (model: string, ...additionalModels: string[]) {
      // Without a host there is nothing to grant: the caller's own
      // credentials sign, and no AWS environment is needed to name ARNs.
      if (!globalThis.__ALCHEMY_RUNTIME__ && (yield* Binding.Host) !== undefined) {
        const { accountId, region } = yield* AWSEnvironment.current as unknown as Effect.Effect<{
          accountId: string;
          region: string;
        }>;
        // A model can be another resource's attribute, unknown until deploy:
        // the label names it by its expression, apart from a literal with that
        // text. Sorted, so the order of the arguments does not change the
        // binding's identity.
        const models = [model, ...additionalModels];
        if (models.some(Output.isAnonymous))
          return yield* Effect.die(
            new Error(
              "AWS.Bedrock.AnthropicMessages: name a computed model with Output.named, so its grant can be told from others",
            ),
          );
        const labels = [
          ...new Set(
            models.map((id) =>
              typeof id === "string" ? id : `Output(${JSON.stringify(Output.ownerOf(id))})`,
            ),
          ),
        ].sort();
        yield* bind`AWS.Bedrock.AnthropicMessages(${labels.join(",")})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
              Resource: Output.map(Output.all(...models.map((id) => Output.asOutput(id))), (ids) =>
                [...new Set(ids.flatMap((id) => bedrockModelArns(region, accountId, id)))].sort(),
              ),
            },
          ],
        });
      }

      return Effect.fn("AWS.Bedrock.AnthropicMessages")(function* (
        request: AnthropicMessagesRequest,
      ) {
        // Resolve credentials fresh per request (STS sessions rotate).
        const { credentials, region, client } = yield* Effect.gen(function* () {
          const credentials = yield* yield* Credentials.Credentials;
          const region = yield* yield* Region.Region;
          const client = yield* HttpClient.HttpClient;
          return { credentials, region, client };
        }).pipe(Effect.provideContext(services), Effect.mapError(failed("credentials")));

        const headers: Record<string, string> = {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
        };
        for (const [name, value] of Object.entries(request.headers ?? {})) {
          const lower = name.toLowerCase();
          if (!dropped(lower)) headers[lower] = value;
        }
        const body =
          typeof request.body === "string" ? new TextEncoder().encode(request.body) : request.body;
        const signed = yield* SigV4.sign({
          method: "POST",
          url: `https://bedrock-runtime.${region}.${dnsSuffixOf(region)}/anthropic/v1/${request.path ?? "messages"}`,
          headers,
          body,
          accessKeyId: reveal(credentials.accessKeyId),
          secretAccessKey: credentials.secretAccessKey,
          sessionToken: credentials.sessionToken,
          service: "bedrock",
          region,
        }).pipe(Effect.mapError(failed("signing")));

        return yield* client
          .execute(
            HttpClientRequest.post(signed.url).pipe(
              HttpClientRequest.bodyUint8Array(body, headers["content-type"]),
              // The signed headers (content-type included) win over the body's.
              HttpClientRequest.setHeaders(signed.headers),
            ),
          )
          .pipe(Effect.mapError(failed("transport")));
      });
    });
  }),
);
